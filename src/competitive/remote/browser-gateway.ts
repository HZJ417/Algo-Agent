import { existsSync } from "node:fs";
import { readFile, mkdir, open, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "cheerio";
import type { Browser, BrowserContext, Page } from "playwright";
import type { CredentialVault } from "./credential-store.ts";
import { WindowsCredentialVault } from "./credential-store.ts";
import type { Account, Identity, JudgeResult, Language, PreparedRemote, RemoteGateway, RemoteOJ, RemoteOptions, Submission } from "./types.ts";
import { RemoteError, validateAlias } from "./types.ts";
import { htmlIdentity, lentille, luoguIdentity, object, parseAtCoderRecord, parseCodeforcesResult, parseLuoguRecord, selectLanguage, verifySource } from "./parsers.ts";
import { recordUrl } from "./service.ts";
import { fillLuoguSubmission, sendLuoguSubmission } from "./luogu-submit.ts";

const origins: Record<RemoteOJ, string> = { luogu: "https://www.luogu.com.cn", atcoder: "https://atcoder.jp", codeforces: "https://codeforces.com" };
const home: Record<RemoteOJ, string> = { luogu: "/problem/P1001", atcoder: "/?lang=en", codeforces: "/?locale=en" };
const loginPages: Record<RemoteOJ, string> = { luogu: "/auth/login", atcoder: "/login?lang=en", codeforces: "/enter?locale=en" };

export async function launchAgentBrowser(headless: boolean): Promise<Browser> {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.resolve(".tools/browsers");
  const { chromium } = await import("playwright");
  const configured = process.env.AGENT_BROWSER_CHANNEL;
  if (configured && !["chrome", "msedge", "chromium"].includes(configured)) throw new Error("AGENT_BROWSER_CHANNEL 只能为 chrome、msedge 或 chromium");
  const channels = configured ? [configured] : ["chromium", "chrome", "msedge"];
  for (const channel of channels) {
    if (channel === "chromium" && !existsSync(chromium.executablePath())) continue;
    try { return await chromium.launch({ headless, ...(channel === "chromium" ? {} : { channel }), timeout: 20000 }); }
    catch { /* Try the next supported local browser. Never expose Playwright diagnostics/cookies. */ }
  }
  throw new RemoteError("rejected", "无法启动浏览器。请运行 install.cmd -Browser 安装项目内 Chromium，或安装 Chrome/Edge 后重试");
}

interface Session { browser: Browser; context: BrowserContext; page: Page; close(): Promise<void> }
export class BrowserGateway implements RemoteGateway {
  readonly vault: CredentialVault;
  readonly root: string;
  readonly browserOptions: { launch?: typeof launchAgentBrowser; configureContext?: (context: BrowserContext) => Promise<void>; verificationTimeoutMs?: number; responseTimeoutMs?: number };
  constructor(workspace: string, vault: CredentialVault = new WindowsCredentialVault(workspace), browserOptions: BrowserGateway["browserOptions"] = {}) {
    this.root = path.resolve(workspace); this.vault = vault; this.browserOptions = browserOptions;
  }
  private async session(oj: RemoteOJ, alias: string, options: RemoteOptions, headless: boolean, optional = false): Promise<Session> {
    options.signal?.throwIfAborted();
    const saved = await this.vault.load(oj, validateAlias(alias));
    if (!saved && !optional) throw new RemoteError("needs_login", `请先执行 account login ${oj} --account ${alias}`);
    const browser = await (this.browserOptions.launch ?? launchAgentBrowser)(headless);
    const abort = () => { void browser.close().catch(() => {}); };
    options.signal?.addEventListener("abort", abort, { once: true });
    let context: BrowserContext;
    try { context = await browser.newContext({ storageState: saved?.state, userAgent: saved?.userAgent, locale: "en-US", serviceWorkers: "block" }); await this.browserOptions.configureContext?.(context); }
    catch { options.signal?.removeEventListener("abort", abort); await browser.close(); throw new RemoteError("needs_login", "浏览器会话无法恢复，请重新登录"); }
    context.setDefaultTimeout(20000); context.setDefaultNavigationTimeout(30000);
    const page = await context.newPage();
    return { browser, context, page, async close() { options.signal?.removeEventListener("abort", abort); await browser.close(); } };
  }
  private async navigate(page: Page, oj: RemoteOJ, target: string, options: RemoteOptions) {
    options.signal?.throwIfAborted();
    const url = new URL(target, origins[oj]);
    if (url.origin !== origins[oj] || url.username || url.password) throw new RemoteError("rejected", "拒绝向非官方站点发送账号会话");
    let response;
    try { response = await page.goto(url.href, { waitUntil: "domcontentloaded" }); }
    catch { options.signal?.throwIfAborted(); throw new RemoteError("needs_verification", "页面未能加载，请检查网络或在 account login 窗口完成站点验证"); }
    if (response?.status() === 429) throw new RemoteError("rejected", "原站限流，请稍后查询；未自动重试");
    if (response?.status() === 401) throw new RemoteError("needs_login", "原站登录态已失效，请重新登录");
    if ((response?.status() ?? 200) >= 400) throw new RemoteError("needs_verification", `原站返回 HTTP ${response?.status()}，请在登录窗口检查权限或站点验证`);
  }
  private async identity(page: Page, oj: RemoteOJ): Promise<Identity | undefined> {
    if (new URL(page.url()).origin !== origins[oj]) return undefined;
    const html = await page.content();
    if (oj === "luogu") {
      try { return luoguIdentity(html); } catch (error) { if (error instanceof RemoteError) return undefined; throw error; }
    }
    return htmlIdentity(oj, html);
  }
  private async persist(session: Session, account: Account) {
    const state = await session.context.storageState({ indexedDB: true });
    // Keep only this OJ's state. Extension/third-party login state is not exported.
    const hostname = new URL(origins[account.oj]).hostname.replace(/^www\./, "");
    state.cookies = state.cookies.filter(c => { const domain = c.domain.replace(/^\./, ""); return domain === hostname || domain.endsWith(`.${hostname}`); });
    state.origins = state.origins.filter(o => { const host = new URL(o.origin).hostname; return host === hostname || host.endsWith(`.${hostname}`); });
    const userAgent = await session.page.evaluate(() => navigator.userAgent);
    await this.vault.save({ account, state, userAgent });
  }
  async login(oj: RemoteOJ, alias: string, options: RemoteOptions = {}): Promise<Account> {
    const session = await this.session(oj, alias, options, false, true);
    try {
      options.onProgress?.(`请在浏览器中登录 ${oj} 并完成验证；成功后自动保存并关闭窗口。最多等待 5 分钟。`);
      await session.page.goto(origins[oj] + loginPages[oj], { waitUntil: "domcontentloaded" }).catch(() => {});
      const deadline = Date.now() + 300000;
      while (Date.now() < deadline && session.browser.isConnected()) {
        options.signal?.throwIfAborted();
        for (const page of session.context.pages()) {
          let identity: Identity | undefined;
          try {
            identity = await this.identity(page, oj);
            if (!identity && oj === "luogu" && new URL(page.url()).origin === origins.luogu && !/\/auth\/|\/do-auth\//.test(new URL(page.url()).pathname)) {
              await this.navigate(page, oj, home[oj], options); identity = await this.identity(page, oj);
            }
          } catch { /* The page may be navigating while the user signs in. */ }
          if (!identity) continue;
          const now = new Date().toISOString();
          const account: Account = { schemaVersion: 1, oj, alias, ...identity, boundAt: now, checkedAt: now };
          await this.persist(session, account);
          return account;
        }
        await delay(1000, undefined, { signal: options.signal });
      }
      throw new RemoteError("needs_login", "未完成登录，或窗口已关闭；未创建新绑定");
    } finally { await session.close(); }
  }
  async check(oj: RemoteOJ, alias: string, options: RemoteOptions = {}): Promise<Account> {
    const saved = await this.vault.load(oj, validateAlias(alias));
    if (!saved) throw new RemoteError("needs_login", `尚未绑定账号，请执行 account login ${oj} --account ${alias}`);
    const session = await this.session(oj, alias, options, true);
    try {
      await this.navigate(session.page, oj, home[oj], options);
      const identity = await this.identity(session.page, oj);
      if (!identity) throw new RemoteError("needs_login", "无法确认当前登录身份，请重新 account login");
      if (identity.uid !== saved.account.uid) throw new RemoteError("needs_login", "登录身份与已绑定账号不一致，请重新绑定");
      const account = { ...saved.account, ...identity, checkedAt: new Date().toISOString() };
      await this.persist(session, account);
      return account;
    } finally { await session.close(); }
  }
  async logout(oj: RemoteOJ, alias: string) { await this.vault.remove(oj, alias); }
  private async assertIdentity(page: Page, saved: Submission) {
    const identity = await this.identity(page, saved.problem.oj);
    if (!identity || identity.uid !== saved.account.uid) throw new RemoteError("needs_login", "提交窗口实际账号与预定账号不一致，请重新登录");
  }
  private async luoguConfig(page: Page): Promise<Record<string, unknown>> {
    const response = await page.evaluate(async () => {
      const r = await fetch("/_lfe/config", { credentials: "same-origin", signal: AbortSignal.timeout(20000) });
      return r.ok ? await r.json() as unknown : null;
    });
    const config = object(response);
    if (!config.CodeLanguage || !config.RecordStatus || !config.route) throw new RemoteError("rejected", "洛谷配置结构已变化，未尝试提交");
    return config;
  }
  async prepare(saved: Submission, source: string, options: RemoteOptions = {}): Promise<PreparedRemote> {
    const oj = saved.problem.oj;
    const session = await this.session(oj, saved.account.alias, options, false);
    try {
      const target = oj === "luogu" ? `/problem/${saved.problem.problemId}#submit` : oj === "atcoder" ? `/contests/${saved.problem.contestId}/submit?lang=en` : `/contest/${saved.problem.contestId}/submit?locale=en`;
      await this.navigate(session.page, oj, target, options);
      await this.assertIdentity(session.page, saved);
      if (oj === "luogu") {
        const config = await this.luoguConfig(session.page);
        const languages = Object.values(object(config.CodeLanguage)).map(object).filter(l => !l.disabled).map(l => ({ id: String(l.id), name: String(l.name) }));
        const language = selectLanguage(languages, saved.languageRequested);
        const route = object(config.route)["api.problem.submit"];
        if (typeof route !== "string" || !/^\/fe\/api\/problem\/submit\/\{pid\}$/.test(route)) throw new RemoteError("rejected", "洛谷提交路由已变化，未尝试提交");
        const endpoint = route.replace("{pid}", saved.problem.problemId);
        const button = await fillLuoguSubmission(session.page, source, language);
        return { language, close: session.close, send: async () => {
          options.signal?.throwIfAborted(); await this.assertIdentity(session.page, saved);
          options.onProgress?.(`使用 ${saved.account.handle} 提交 ${saved.problem.key}，语言 ${language.name}`);
          const receipt = await sendLuoguSubmission(session.page, button, saved, source, language, endpoint, {
            ...options, verificationTimeoutMs: this.browserOptions.verificationTimeoutMs, responseTimeoutMs: this.browserOptions.responseTimeoutMs,
          });
          await this.persist(session, saved.account).catch(() => {});
          return receipt;
        } };
      }
      return await this.prepareForm(session, saved, source, options);
    } catch (error) { await session.close(); throw error; }
  }
  private async prepareForm(session: Session, saved: Submission, source: string, options: RemoteOptions): Promise<PreparedRemote> {
    const { page } = session, atcoder = saved.problem.oj === "atcoder";
    const form = page.locator(atcoder ? "form#submit-form" : "form.submit-form");
    if (await form.count() !== 1) throw new RemoteError("needs_verification", "未找到唯一提交表单，请检查登录状态、报名权限或页面验证");
    const taskSelector = atcoder ? '[name="data.TaskScreenName"]' : '[name="submittedProblemIndex"]';
    await form.locator(taskSelector).selectOption(saved.problem.problemId);
    const languageSelector = atcoder ? '[name="data.LanguageId"]' : '[name="programTypeId"]';
    const select = form.locator(`${languageSelector}:visible`);
    const languages = await select.locator("option").evaluateAll(options => options.map(o => ({ id: (o as HTMLOptionElement).value, name: o.textContent?.trim() ?? "" })).filter(o => o.id));
    const language = selectLanguage(languages, saved.languageRequested);
    await select.selectOption(language.id);
    const sourceSelector = atcoder ? '[name="sourceCode"]' : '[name="source"]';
    await form.locator(sourceSelector).evaluate((element, value) => {
      (element as HTMLTextAreaElement).value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      const ace = (window as unknown as { ace?: { edit(id: string): { setValue(source: string, cursor: number): void } } }).ace;
      if (ace) for (const editor of document.querySelectorAll<HTMLElement>(".ace_editor[id]")) ace.edit(editor.id).setValue(value, -1);
      for (const editor of document.querySelectorAll(".CodeMirror")) {
        (editor as unknown as { CodeMirror?: { setValue(source: string): void } }).CodeMirror?.setValue(value);
      }
    }, source);
    if (await form.locator(sourceSelector).inputValue() !== source) throw new RemoteError("rejected", "源码未能完整填入表单，未提交");
    const formAction = new URL(await form.getAttribute("action") ?? page.url(), page.url());
    if (formAction.origin !== origins[saved.problem.oj] || !/\/(?:submit|submit\.action)$/.test(formAction.pathname)) throw new RemoteError("rejected", "提交表单目标不符合预期");
    const listUrl = atcoder ? `/contests/${saved.problem.contestId}/submissions/me?lang=en` : "/problemset/status?my=on&locale=en";
    const list = await session.context.newPage();
    await this.navigate(list, saved.problem.oj, listUrl, options);
    const before = new Set(this.submissionIds(saved, await list.content()));
    await list.close();
    return { language, close: session.close, send: async () => {
      options.signal?.throwIfAborted(); await this.assertIdentity(page, saved);
      const navigated = page.waitForURL(url => atcoder ? /\/submissions(?:\/me|\/\d+)$/.test(url.pathname) : /\/status$/.test(url.pathname), { timeout: 120000 });
      // Install the navigation wait first; exactly one click sends the form.
      const outcome = navigated.catch(() => {});
      await form.locator('input[type="submit"],button[type="submit"]').last().click({ timeout: 20000 });
      await outcome;
      options.signal?.throwIfAborted();
      const final = new URL(page.url());
      const direct = atcoder ? final.pathname.match(/\/submissions\/(\d+)$/)?.[1] : undefined;
      if (direct) {
        if (before.has(direct)) throw new RemoteError("unknown", "跳转到了已有提交，不能将其当作本次回执");
        parseAtCoderRecord(await page.content(), { ...saved, language, submissionId: direct, recordUrl: undefined });
        return { submissionId: direct, recordUrl: recordUrl({ problem: saved.problem, submissionId: direct }) };
      }
      await this.navigate(page, saved.problem.oj, listUrl, options);
      const ids = this.submissionIds(saved, await page.content()).filter(id => !before.has(id)).slice(0,10);
      const matches: string[] = [];
      const candidatePage = await session.context.newPage();
      try {
        for (const id of ids) {
          await this.navigate(candidatePage, saved.problem.oj, recordUrl({ problem: saved.problem, submissionId: id }) + (atcoder ? "?lang=en" : "?locale=en"), options);
          try {
            if (atcoder) parseAtCoderRecord(await candidatePage.content(), { ...saved, language, submissionId: id, recordUrl: undefined });
            else await this.codeforcesQuery({ ...session, page: candidatePage }, { ...saved, language, submissionId: id, recordUrl: undefined }, options);
            matches.push(id);
          } catch (error) { if (!(error instanceof RemoteError)) throw error; }
        }
      } finally { await candidatePage.close(); }
      if (matches.length !== 1) throw new RemoteError("unknown", "提交后无法唯一关联账号、题号和源码，请核查原站并手动关联");
      await this.persist(session, saved.account).catch(() => {});
      return { submissionId: matches[0]!, recordUrl: recordUrl({ problem: saved.problem, submissionId: matches[0]! }) };
    } };
  }
  private submissionIds(saved: Submission, html: string): string[] {
    const $ = load(html);
    return [...new Set(saved.problem.oj === "atcoder"
      ? $("a[href]").map((_i, e) => $(e).attr("href")?.match(new RegExp(`^/contests/${saved.problem.contestId}/submissions/(\\d+)$`))?.[1]).get().filter(Boolean)
      : $("tr[data-submission-id]").map((_i,e) => $(e).attr("data-submission-id")).get().filter(Boolean))];
  }
  private async codeforcesQuery(session: Session, saved: Submission, options: RemoteOptions): Promise<JudgeResult> {
    // One shared limiter for every account and process in this workspace.
    const root = path.join(this.root, "remote-rate-limit"); await mkdir(root, { recursive: true });
    const file = path.join(root, "codeforces.lock"); let lock;
    for (let i = 0; i < 100; i++) {
      options.signal?.throwIfAborted();
      try { lock = await open(file, "wx"); break; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; await delay(100, undefined, { signal: options.signal }); }
    }
    if (!lock) throw new RemoteError("rejected", "Codeforces 查询限流锁繁忙；若进程曾崩溃请检查 remote-rate-limit/codeforces.lock");
    let data: unknown;
    try {
      let last = 0; try { last = Number(await readFile(path.join(root, "codeforces.timestamp"), "utf8")); } catch { /* First request. */ }
      await delay(Math.max(0, 2100 - (Date.now() - last)), undefined, { signal: options.signal });
      await writeFile(path.join(root, "codeforces.timestamp"), String(Date.now()));
      data = await session.page.evaluate(async handle => {
        const r = await fetch(`/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=100`, { signal: AbortSignal.timeout(20000) });
        return r.ok ? await r.json() as unknown : null;
      }, saved.account.handle);
    } finally { await lock.close(); await rm(file, { force: true }); }
    const api = object(data);
    if (api.status !== "OK" || !Array.isArray(api.result)) throw new RemoteError("needs_verification", "Codeforces API 未返回正常状态，请稍后重试或检查网络验证");
    const record = api.result.find(r => String(object(r).id) === saved.submissionId);
    if (!record) throw new RemoteError("rejected", "最近 100 条 Codeforces 提交中未找到该记录，未将其他记录当成结果");
    if (!saved.recordUrl) {
      const $ = load(await session.page.content()); verifySource($(".program-source-text").text(), saved.sourceHash);
      if (saved.language && object(record).programmingLanguage !== saved.language.name) throw new RemoteError("rejected", "记录语言不匹配");
    }
    return parseCodeforcesResult(record, saved);
  }
  async query(saved: Submission, options: RemoteOptions = {}): Promise<JudgeResult> {
    const session = await this.session(saved.problem.oj, saved.account.alias, options, true);
    try {
      const url = recordUrl(saved) + (saved.problem.oj === "atcoder" ? "?lang=en" : "");
      await this.navigate(session.page, saved.problem.oj, url, options);
      await this.assertIdentity(session.page, saved);
      if (saved.problem.oj === "luogu") return parseLuoguRecord(await session.page.content(), await this.luoguConfig(session.page), saved);
      if (saved.problem.oj === "atcoder") return parseAtCoderRecord(await session.page.content(), saved);
      return await this.codeforcesQuery(session, saved, options);
    } finally { await session.close(); }
  }
}
