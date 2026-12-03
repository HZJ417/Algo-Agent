import type { Locator, Page, Request, Response, Route } from "playwright";
import type { Language, RemoteOptions, Submission } from "./types.ts";
import { RemoteError } from "./types.ts";
import { object } from "./parsers.ts";
import { recordUrl } from "./service.ts";

export async function fillLuoguSubmission(page: Page, source: string, language: Language): Promise<Locator> {
  // Use the site's file input, so Vue receives the snapshot without relying on
  // editor internals. The site's ordinary frontend handles CAPTCHA challenges.
  await page.getByText(/^(?:提交文件|Submit File)$/).click();
  const file = page.locator('input[type="file"]');
  if (await file.count() !== 1) throw new RemoteError("rejected", "洛谷提交页面结构已变化，未找到唯一源码文件框");
  await file.setInputFiles({ name: "main.cpp", mimeType: "text/plain", buffer: Buffer.from(source, "utf8") });
  const selector = page.locator(".lang-select:visible");
  await selector.waitFor();
  if (await selector.evaluate(element => element.tagName === "SELECT")) {
    await selector.selectOption(language.id);
  } else {
    await selector.click();
    const option = page.getByText(language.name, { exact: true }).and(page.locator('li:visible,[role="option"]:visible'));
    await option.waitFor();
    if (await option.count() !== 1) throw new RemoteError("rejected", "洛谷页面没有唯一匹配的语言选项，未提交");
    await option.click();
    if ((await selector.locator(".text").innerText()).trim() !== language.name) throw new RemoteError("rejected", "未能确认洛谷页面语言，未提交");
  }
  const button = page.getByRole("button", { name: /^(?:提交评测|Submit to Judge)$/ });
  await button.waitFor();
  return button;
}

interface FormOptions extends RemoteOptions {
  responseTimeoutMs?: number;
  verificationTimeoutMs?: number;
}
type Receipt = { submissionId: string; recordUrl: string };
type Outcome = "challenge" | "stopped";

export async function sendLuoguSubmission(page: Page, button: Locator, saved: Submission, source: string, language: Language, endpoint: string, options: FormOptions = {}): Promise<Receipt> {
  options.signal?.throwIfAborted();
  const origin = "https://www.luogu.com.cn", context = page.context();
  const responseTimeoutMs = options.responseTimeoutMs ?? 30000;
  const verificationTimeoutMs = options.verificationTimeoutMs ?? 300000;
  let stopped = false, inFlight = false, sawChallenge = false, sent = false;
  let verificationDeadline: number | undefined, attempts = 0;
  let last: { request: Request; outcome: Promise<Outcome>; resolve(outcome: Outcome): void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveReceipt!: (receipt: Receipt) => void, rejectReceipt!: (error: RemoteError) => void;
  const receipt = new Promise<Receipt>((resolve, reject) => { resolveReceipt = resolve; rejectReceipt = reject; });
  // Attach a rejection handler before clicking: cancellation can happen at any time.
  void receipt.catch(() => {});
  const finish = (result: Receipt | RemoteError) => {
    if (stopped) return;
    stopped = true; if (timer) clearTimeout(timer);
    last?.resolve("stopped");
    if (result instanceof RemoteError) rejectReceipt(result); else resolveReceipt(result);
  };
  const interrupted = (description: string) => {
    if (sawChallenge && !inFlight) finish(new RemoteError("needs_verification", `${description}；本次仍未通过洛谷验证，没有成功回执，请重新运行 /submit 完成验证`, true));
    else if (!sent) finish(new RemoteError("rejected", `${description}；尚未发送源码`, true));
    else finish(new RemoteError("unknown", `${description}；提交结果不明，请核查原站记录，程序不会自动重交`));
  };
  const armTimeout = (milliseconds: number, message: string) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => interrupted(message), milliseconds);
  };
  const abort = () => interrupted("当前操作已取消");
  const closed = () => interrupted("提交浏览器已关闭");
  const failed = (request: Request) => {
    if (request === last?.request) finish(new RemoteError("unknown", "洛谷提交连接中断，结果不明；请核查原站记录，不会自动重交"));
  };
  const inspect = async (response: Response) => {
    const tracked = last;
    if (!tracked || response.request() !== tracked.request || stopped) return;
    let value: unknown;
    try { value = await response.json(); }
    catch { finish(new RemoteError("unknown", "洛谷没有返回可确认的提交回执，请核查原站记录；不会自动重交")); return; }
    if (stopped) return;
    const data = object(value), nested = object(data.data), id = nested.rid ?? data.rid;
    inFlight = false;
    if (response.ok() && /^\d+$/.test(String(id))) {
      finish({ submissionId: String(id), recordUrl: recordUrl({ problem: saved.problem, submissionId: String(id) }) }); return;
    }
    const errorType = String(data.errorType ?? nested.errorType ?? "");
    // Only an explicit application rejection may authorize the native frontend's
    // verified continuation. Never re-send after a timeout or ambiguous response.
    if (response.status() >= 400 && response.status() < 500 && /(?:CaptchaNotMatchException|InvalidCaptchaException)$/.test(errorType)) {
      sawChallenge = true; tracked.resolve("challenge");
      verificationDeadline ??= Date.now() + verificationTimeoutMs;
      options.onProgress?.("洛谷要求本次提交验证。请在已打开的浏览器中手动完成验证码；完成后网站会继续提交，程序自动获取回执。不要另开页面重复提交。最多等待 5 分钟。");
      await page.bringToFront().catch(() => {});
      if (!stopped && !inFlight) armTimeout(Math.max(1, verificationDeadline - Date.now()), "等待人工验证超时");
      return;
    }
    if (response.status() === 401) finish(new RemoteError("needs_login", "洛谷拒绝认证，请重新登录", true));
    else if (response.status() >= 400 && response.status() < 500 && errorType) finish(new RemoteError("rejected", `洛谷拒绝提交（HTTP ${response.status()}），请查看浏览器提示，未自动重试`, true));
    else finish(new RemoteError("unknown", "洛谷未返回有效回执，请核查原站记录；不会自动重交"));
  };
  const respond = (response: Response) => { void inspect(response).catch(() => finish(new RemoteError("unknown", "读取洛谷回执失败，请核查原站；不会自动重交"))); };
  const guard = async (route: Route) => {
    const request = route.request();
    if (request.method() !== "POST") { await route.fallback(); return; }
    if (stopped) { await route.abort(); return; }
    const url = new URL(request.url());
    let payload: Record<string, unknown>;
    try { payload = object(request.postDataJSON()); } catch { payload = {}; }
    if (url.origin !== origin || url.pathname !== endpoint || url.search || request.frame().page() !== page || payload.code !== source || String(payload.lang) !== language.id) {
      await route.abort();
      finish(inFlight ? new RemoteError("unknown", "已阻止不匹配的额外提交，但此前请求结果未明；请核查原站记录")
        : new RemoteError("rejected", "浏览器实际提交的题号、源码或语言与快照不同，已阻止发送", true)); return;
    }
    // The site can issue a second request only after an explicit CAPTCHA rejection,
    // and only with the verification result entered by the user in the native UI.
    if (last) {
      const previous = last;
      const outcome = await previous.outcome;
      if (stopped || last !== previous || outcome !== "challenge" || typeof payload.captcha !== "string" || !payload.captcha.trim()) {
        await route.abort(); return;
      }
      if (attempts >= 4 || Date.now() >= (verificationDeadline ?? Infinity)) {
        await route.abort(); finish(new RemoteError("needs_verification", "本次人工验证次数或等待时间已用尽，已停止发送；请重新运行 /submit", true)); return;
      }
    }
    let resolve!: (outcome: Outcome) => void;
    const outcome = new Promise<Outcome>(done => { resolve = done; });
    last = { request, outcome, resolve }; inFlight = true; sent = true; attempts++;
    armTimeout(Math.max(1, Math.min(responseTimeoutMs, (verificationDeadline ?? Infinity) - Date.now())), "等待洛谷提交响应超时");
    try { await route.fallback(); }
    catch { finish(new RemoteError("unknown", "提交请求传输异常，请核查原站记录；不会自动重交")); }
  };
  // Keep the settled guard until this isolated browser closes, preventing a second
  // click from sending more code after a receipt has already been obtained.
  await context.route(`${origin}/fe/api/problem/submit/**`, guard);
  page.on("response", respond); page.on("requestfailed", failed); page.on("close", closed);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    armTimeout(responseTimeoutMs, "洛谷提交页面未发出可确认的请求");
    await button.click({ timeout: 20000 }).catch(() => interrupted("无法完成提交点击"));
    return await receipt;
  } finally {
    if (!stopped) interrupted("提交过程已中断");
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    page.off("response", respond); page.off("requestfailed", failed); page.off("close", closed);
  }
}
