import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import type { Page, Route } from "playwright";
import os from "node:os";
import path from "node:path";
import { SubmissionService, recordUrl } from "../src/competitive/remote/service.ts";
import { RemoteError } from "../src/competitive/remote/types.ts";
import type { Account, JudgeResult, RemoteGateway, Submission } from "../src/competitive/remote/types.ts";
import { parseAtCoderRecord, parseCodeforcesResult, parseLuoguRecord, htmlIdentity, selectLanguage } from "../src/competitive/remote/parsers.ts";
import { WindowsCredentialVault, dpapi } from "../src/competitive/remote/credential-store.ts";
import type { Credential, CredentialVault } from "../src/competitive/remote/credential-store.ts";
import { BrowserGateway, launchAgentBrowser } from "../src/competitive/remote/browser-gateway.ts";
import { parseRemoteArgs, requestsSubmission, splitCommand } from "../src/competitive/remote/cli.ts";
import { parseProblemRef } from "../src/competitive/problem-ref.ts";
import { createInteractiveSession } from "../src/competitive/chat.ts";
import { loadConfig } from "../src/config.ts";

const account: Account = { schemaVersion: 1, oj: "luogu", alias: "personal", uid: "123", handle: "tester", boundAt: "2026-12-02T00:00:00Z", checkedAt: "2026-12-02T00:00:00Z" };
const source = '#include <iostream>\nint main(){std::cout << 3 << "\\n";}\n';
const ac: JudgeResult = { state: "judged", rawVerdict: "AC", verdict: "AC", terminal: true };
class MockGateway implements RemoteGateway {
  sends = 0; checks = 0; queries = 0; closed = 0;
  currentAccount = account;
  result = ac;
  onSend?: () => Promise<void>;
  queryError?: Error;
  preparedSource?: string;
  async login() { return this.currentAccount; }
  async check() { this.checks++; return this.currentAccount; }
  async logout() {}
  async prepare(_saved: Submission, snapshot: string) {
    this.preparedSource = snapshot;
    return { language: { id: "12", name: "C++17" }, close: async () => { this.closed++; }, send: async () => {
      this.sends++; await this.onSend?.(); return { submissionId: "987", recordUrl: "https://www.luogu.com.cn/record/987" };
    } };
  }
  async query() { this.queries++; if (this.queryError) throw this.queryError; return this.result; }
}
async function setup() {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "remote-agent-")), file = path.join(workspace, "answer.cpp");
  await writeFile(file, source);
  const gateway = new MockGateway(), service = new SubmissionService(workspace, gateway);
  return { workspace, file, gateway, service, cleanup: () => rm(workspace, { recursive: true, force: true }) };
}
const pending = (saved: Submission): Submission => ({ ...saved, submissionId: "987", recordUrl: recordUrl({ problem: saved.problem, submissionId: "987" }) });

test("remote submission uses an immutable source snapshot and persists its intent before sending", async () => {
  const s = await setup();
  try {
    const prepared = await s.service.prepare({ ref: "P1001", file: s.file });
    assert.equal(s.gateway.sends, 0);
    await writeFile(s.file, "changed original file");
    s.gateway.onSend = async () => {
      const persisted = await s.service.load(prepared.localId);
      assert.equal(persisted.state, "submitting"); assert.ok(persisted.intentId); assert.ok(persisted.submittedAt);
    };
    const sent = await s.service.submit(prepared.localId);
    assert.equal(sent.state, "submitted"); assert.equal(s.gateway.preparedSource, source); assert.equal(s.gateway.closed, 1);
    assert.equal(sent.submissionId, "987");
    await assert.rejects(s.service.submit(prepared.localId), /不会再次发送/); assert.equal(s.gateway.sends, 1);
    const result = await s.service.watch(prepared.localId, { timeoutMs: 100 });
    assert.equal(result.result?.verdict, "AC");
    const receipt = JSON.parse(await readFile(path.join(s.service.directory(sent.localId), "receipt.json"), "utf8"));
    assert.equal(receipt.sourceHash, sent.sourceHash);
    assert.ok((await readdir(path.join(s.service.directory(sent.localId), "events"))).length >= 3);
  } finally { await s.cleanup(); }
});

test("snapshot tampering and changed login identity cannot send source", async () => {
  const s = await setup();
  try {
    const first = await s.service.prepare({ ref: "P1001", file: s.file });
    await writeFile(path.join(s.service.directory(first.localId), "main.cpp"), source + "// modified");
    await assert.rejects(s.service.submit(first.localId), /快照已变化/);
    const second = await s.service.prepare({ ref: "P1001", file: s.file });
    s.gateway.currentAccount = { ...account, uid: "456" };
    assert.equal((await s.service.submit(second.localId)).state, "needs_login"); assert.equal(s.gateway.sends, 0);
  } finally { await s.cleanup(); }
});

test("Windows CRLF sources are snapshotted as LF for comparison with HTML source displays", async () => {
  const s = await setup();
  try {
    await writeFile(s.file, source.replaceAll("\n", "\r\n"));
    const saved = await s.service.prepare({ ref: "P1001", file: s.file });
    assert.equal(await readFile(path.join(s.service.directory(saved.localId), "main.cpp"), "utf8"), source);
    assert.equal(saved.sourceHash, createHash("sha256").update(source).digest("hex"));
  } finally { await s.cleanup(); }
});

test("ambiguous network failure is unknown, cannot be automatically retried and can be reconciled", async () => {
  const s = await setup();
  try {
    const first = await s.service.prepare({ ref: "P1001", file: s.file });
    s.gateway.onSend = async () => { throw new Error("sensitive raw browser diagnostic must not persist"); };
    const result = await s.service.submit(first.localId);
    assert.equal(result.state, "unknown");
    await assert.rejects(s.service.submit(first.localId), /不会再次发送/);
    assert.equal(s.gateway.sends, 1); assert.equal(s.gateway.closed, 1);
    assert.doesNotMatch(await readFile(path.join(s.service.directory(first.localId), "request.json"), "utf8"), /sensitive/);
    s.gateway.queryError = new RemoteError("rejected", "wrong source");
    await assert.rejects(s.service.attach(first.localId, "987"), /wrong source/);
    assert.equal((await s.service.load(first.localId)).submissionId, undefined);
    s.gateway.queryError = undefined;
    const attached = await s.service.attach(first.localId, "987");
    assert.equal(attached.result?.verdict, "AC"); assert.equal(attached.recordUrl, "https://www.luogu.com.cn/record/987");
    assert.equal(s.gateway.sends, 1);
  } finally { await s.cleanup(); }
});

test("explicit rejection stays separate from uncertain transport; cancellation before send does not submit", async () => {
  const s = await setup();
  try {
    const first = await s.service.prepare({ ref: "P1001", file: s.file });
    s.gateway.onSend = async () => { throw new RemoteError("needs_verification", "captcha required", true); };
    assert.equal((await s.service.submit(first.localId)).state, "needs_verification");
    const second = await s.service.prepare({ ref: "P1001", file: s.file });
    const controller = new AbortController(); controller.abort();
    assert.equal((await s.service.submit(second.localId, { signal: controller.signal })).state, "rejected");
    assert.equal(s.gateway.sends, 1);
  } finally { await s.cleanup(); }
});

test("per-account locks prevent concurrent sends and block live-process unlock", async () => {
  const s = await setup();
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  try {
    const first = await s.service.prepare({ ref: "P1001", file: s.file });
    const second = await s.service.prepare({ ref: "P1001", file: s.file });
    s.gateway.onSend = async () => { entered(); await held; };
    const running = s.service.submit(first.localId); await ready;
    await assert.rejects(s.service.submit(second.localId), /正在进行/);
    await assert.rejects(s.service.unlock(account), /进程仍存在/);
    release(); await running; assert.equal(s.gateway.sends, 1);
  } finally { release?.(); await s.cleanup(); }
});

test("query failure preserves the last confirmed verdict; crashed in-flight intent becomes unknown", async () => {
  const s = await setup();
  try {
    const prepared = await s.service.prepare({ ref: "P1001", file: s.file });
    await s.service.submit(prepared.localId); await s.service.status(prepared.localId);
    s.gateway.queryError = new Error("raw diagnostic");
    const latest = await s.service.status(prepared.localId);
    assert.equal(latest.state, "judged"); assert.equal(latest.result?.verdict, "AC"); assert.ok(latest.queryError);
    const crashed = await s.service.prepare({ ref: "P1001", file: s.file });
    await writeFile(path.join(s.service.directory(crashed.localId), "request.json"), JSON.stringify({ ...crashed, state: "submitting" }));
    assert.equal((await s.service.status(crashed.localId)).state, "unknown"); assert.equal(s.gateway.sends, 1);
  } finally { await s.cleanup(); }
});

test("watch timeout/cancellation never resubmits or turns queued work into a verdict", async () => {
  const s = await setup();
  try {
    const prepared = await s.service.prepare({ ref: "P1001", file: s.file });
    await s.service.submit(prepared.localId);
    s.gateway.result = { state: "judging", rawVerdict: "Judging", terminal: false };
    const result = await s.service.watch(prepared.localId, { timeoutMs: 20, intervalMs: 5 });
    assert.equal(result.state, "judging"); assert.equal(result.result?.terminal, false); assert.equal(s.gateway.sends, 1);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(s.service.watch(prepared.localId, { signal: controller.signal }), { name: "AbortError" });
  } finally { await s.cleanup(); }
});

test("language choice requires an actual unique option; command parser preserves quoted Windows paths", () => {
  assert.equal(selectLanguage([{ id: "12", name: "C++17" }], "cpp17").id, "12");
  assert.throws(() => selectLanguage([{ id: "12", name: "C++17" }, { id: "13", name: "GNU C++17 (64)" }], "cpp17"), /无法唯一匹配/);
  assert.equal(selectLanguage([{ id: "13", name: "GNU C++17 (64)" }], "13").id, "13");
  assert.throws(() => selectLanguage([{ id: "20", name: "C++20 (Clang 17)" }], "cpp17"), /无法唯一匹配/);
  const shortSubmit = parseRemoteArgs(splitCommand('submit P1001 "D:\\my code\\main.cpp"'));
  assert.deepEqual(shortSubmit.positional, ["P1001"]);
  assert.equal(shortSubmit.values["--file"], "D:\\my code\\main.cpp");
  assert.equal(shortSubmit.watch, true);
  assert.equal(parseRemoteArgs(["submit", "cf:4A", "main.cpp"]).values["--file"], "main.cpp");
  assert.throws(() => parseRemoteArgs(["submit", "P1001", "main.cpp", "--file", "other.cpp"]), /不能同时指定/);
  assert.throws(() => parseRemoteArgs(["submit", "P1001"]), /submit <题号> <文件名>/);
  assert.equal(parseRemoteArgs(["submit", "--prepared", "remote-test", "--watch"]).watch, true);
  assert.throws(() => parseRemoteArgs(["submit", "P1001", "--prepared", "remote-test"]), /只能与/);
  assert.throws(() => parseRemoteArgs(["account", "login", "luogu", "--file", "x.cpp"]), /不支持/);
  assert.throws(() => parseRemoteArgs(["submit", "P1001", "--file", "x.cpp", "--timeout", "0"]), /1～3600/);
  assert.throws(() => parseRemoteArgs(["account", "login", "luogu", "--account", "../escape"]), /账号别名/);
  assert.equal(requestsSubmission("把刚才的代码提交到洛谷 P1001"), true);
  assert.equal(requestsSubmission("生成代码，不要提交"), false);
  assert.equal(requestsSubmission("准备把代码提交到洛谷"), false);
  assert.equal(requestsSubmission("如何提交代码"), false);
  assert.equal(requestsSubmission("讲解题面里的提交说明"), false);
  assert.equal(requestsSubmission("帮我把 main.cpp 提交到 P1001"), true);
});

for (const authorized of [true, false]) {
  test(`chat submission respects human intent and sends at most once per turn (authorized=${authorized})`, async () => {
    const s = await setup();
    try {
      let turns = 0, id = "";
      const session = await createInteractiveSession({ workspace: s.workspace, remoteGateway: s.gateway,
        providerConfig: { ...loadConfig({ DEEPSEEK_API_KEY: "mock" }).provider, logDir: null },
        providerFactory: () => ({ async complete(messages, tools) {
          assert.ok(tools.some(t => t.function.name === "submit_to_oj"));
          turns++;
          if (turns > 1) {
            const last = messages.at(-1); assert.equal(last?.role, "tool");
            const payload = JSON.parse(last!.content!) as { ok: boolean; result?: { localId: string; state: string }; error?: string };
            if (turns === 2) { assert.equal(payload.ok, true); id = payload.result!.localId; assert.equal(payload.result?.state, "prepared"); }
            if (turns === 3) { assert.equal(payload.ok, authorized); if (authorized) assert.equal(payload.result?.state, "submitted"); }
            if (turns === 4) { assert.equal(payload.ok, false); assert.match(payload.error!, /本轮已执行一次提交|没有要求实际提交/); return { message: { role: "assistant", content: "done" } }; }
          }
          const name = turns === 1 ? "prepare_submission" : "submit_to_oj";
          const args = turns === 1 ? { ref: "P1001", file: "answer.cpp" } : { localId: id, watch: false };
          return { message: { role: "assistant", content: null, tool_calls: [{ id: `call-${turns}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } };
        } }),
      });
      await session.agent.prompt(authorized ? "把 answer.cpp 提交到洛谷 P1001，不用等待" : "只准备 answer.cpp 的提交快照，不要提交");
      assert.equal(s.gateway.sends, authorized ? 1 : 0);
    } finally { await s.cleanup(); }
  });
}

test("identity detection only trusts account navigation, not arbitrary public profile links", () => {
  assert.equal(htmlIdentity("atcoder", '<a href="/users/someone">someone</a>'), undefined);
  assert.equal(htmlIdentity("codeforces", '<a href="/profile/someone">someone</a>'), undefined);
  assert.equal(htmlIdentity("atcoder", '<nav class="navbar"><ul class="navbar-right"><a href="/users/Tester">me</a><form action="/logout"></form></ul></nav>')?.uid, "tester");
  assert.equal(htmlIdentity("codeforces", '<div id="header"><div class="lang-chooser"><a href="/profile/Tester">me</a><a href="/logout?csrf=private">exit</a></div></div>')?.uid, "tester");
});

const config = { CodeLanguage: { "12": { id: 12, name: "C++17", canO2: true, disabled: false } },
  route: { "api.problem.submit": "/fe/api/problem/submit/{pid}" },
  RecordStatus: { "0": { type: "Waiting", shortName: "Waiting" }, "6": { type: "WrongAnswer", shortName: "WA" }, "12": { type: "Accepted", shortName: "AC" } } };
function luoguHtml(record?: Record<string, unknown>) {
  return `<meta charset="utf-8"><meta name="csrf-token" content="private-csrf-token"><script id="lentille-context" type="application/json">${JSON.stringify({ user: { uid: 123, name: "tester" }, data: record ? { record } : {} })}</script>`;
}
function luoguSubmitHtml() {
  return luoguHtml() + `<button type="button">提交文件</button><input type="file"><select class="lang-select"><option value="28">C++14</option><option value="12">C++17</option></select><button id="send" type="button">提交评测</button><div id="challenge" hidden><p>请完成原站验证</p><input id="verification"><button id="continue" type="button">完成验证</button></div><script>
  let currentSource = '';
  async function submit(captcha) {
    const picker = document.querySelector('input[type=file]');
    currentSource = await picker.files[0].text();
    const payload = { code: currentSource, lang: Number(document.querySelector('select').value), enableO2: 1 };
    if (captcha) payload.captcha = captcha;
    const response = await fetch('/fe/api/problem/submit/P1001', { method: 'POST', headers: {'Content-Type': 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name=csrf-token]').content}, body: JSON.stringify(payload) });
    const data = await response.json();
    if (data.errorType && /Captcha/.test(data.errorType)) document.querySelector('#challenge').hidden = false;
  }
  document.querySelector('#send').onclick = () => { void submit(); };
  document.querySelector('#continue').onclick = () => { void submit(document.querySelector('#verification').value); };
  </script>`;
}
test("OJ result parsers verify identity, reject unknown terminal states and retain partial scores", async () => {
  const s = await setup();
  try {
    const prepared = pending(await s.service.prepare({ ref: "P1001", file: s.file }));
    const record = { id: 987, user: { uid: 123 }, problem: { pid: "P1001", fullScore: 100 }, status: 6, score: 30, time: 7, memory: 512 };
    const partial = parseLuoguRecord(luoguHtml(record), config, prepared);
    assert.equal(partial.verdict, "PARTIAL"); assert.equal(partial.memoryBytes, 512 * 1024);
    assert.equal(parseLuoguRecord(luoguHtml({ ...record, status: 999 }), config, prepared).terminal, false);
    assert.equal(parseLuoguRecord(luoguHtml({ ...record, status: 0 }), config, prepared).state, "judging");
    assert.throws(() => parseLuoguRecord(luoguHtml({ ...record, user: { uid: 456 } }), config, prepared), /不匹配/);
    assert.throws(() => parseLuoguRecord(luoguHtml({ ...record, sourceCode: source + "changed" }), config, { ...prepared, recordUrl: undefined }), /源码/);
    const cf = { ...prepared, problem: parseProblemRef("cf:4A"), account: { ...account, oj: "codeforces" as const, uid: "tester" } };
    const value = { id: 987, problem: { contestId: 4, index: "A" }, author: { members: [{ handle: "Tester" }] }, verdict: "OK", testset: "PRETESTS" };
    assert.equal(parseCodeforcesResult(value, cf).terminal, false);
    assert.equal(parseCodeforcesResult({ ...value, testset: "TESTS" }, cf).verdict, "AC");
    assert.equal(parseCodeforcesResult({ ...value, verdict: "NEW_UNKNOWN_STATUS", testset: "TESTS" }, cf).terminal, false);
    assert.throws(() => parseCodeforcesResult({ ...value, id: 123 }, cf), /不匹配/);
    const atc = { ...prepared, problem: parseProblemRef("atcoder:abc100_a"), account: { ...account, oj: "atcoder" as const, uid: "tester" } };
    const html = '<table><tr><th>Task</th><td><a href="/contests/abc100/tasks/abc100_a">A</a></td></tr><tr><th>User</th><td><a href="/users/tester">tester</a></td></tr><tr><th>Status</th><td>AC</td></tr><tr><th>Exec Time</th><td>12 ms</td></tr><tr><th>Memory</th><td>256 KiB</td></tr></table>';
    assert.equal(parseAtCoderRecord(html, atc).verdict, "AC");
    assert.equal(parseAtCoderRecord(html, atc).timeMs, 12);
    assert.throws(() => parseAtCoderRecord(html.replace('/users/tester', '/users/other'), atc), /不匹配/);
  } finally { await s.cleanup(); }
});

test("Windows DPAPI encrypts complete browser state outside the Agent workspace", { skip: process.platform !== "win32" }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "remote-vault-")), vault = new WindowsCredentialVault(workspace);
  try {
    const credential: Credential = { account, state: { cookies: [{ name: "session", value: "test-cookie-never-log", domain: ".luogu.com.cn", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }], origins: [] } };
    await vault.save(credential);
    assert.deepEqual(await vault.load("luogu", "personal"), credential);
    const files = await readdir(vault.root);
    assert.doesNotMatch(await readFile(path.join(vault.root, files[0]!), "utf8"), /test-cookie-never-log|tester/);
    assert.deepEqual(await vault.list(), [account]);
    assert.equal(await dpapi(await dpapi("hello DPAPI"), true), "hello DPAPI");
    await vault.remove("luogu", "personal"); assert.equal(await vault.load("luogu", "personal"), undefined);
  } finally {
    const parent = path.resolve(process.env.LOCALAPPDATA!, "MiniPiAgent/accounts");
    assert.equal(path.dirname(path.resolve(vault.root)), parent);
    await rm(vault.root, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true });
  }
});

class MemoryVault implements CredentialVault {
  credential: Credential = { account, state: { cookies: [], origins: [] } };
  async load() { return structuredClone(this.credential); }
  async save(value: Credential) { this.credential = structuredClone(value); }
  async remove() {}
  async list() { return [this.credential.account]; }
}
const hasChrome = existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe");
async function setupLuoguFormTest(options: {
  respond: (route: Route, attempt: number) => Promise<void>;
  verificationTimeoutMs?: number;
  responseTimeoutMs?: number;
}) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "remote-verification-"));
  let page: Page | undefined, posts = 0, notify!: () => void;
  const verification = new Promise<void>(resolve => { notify = resolve; });
  const progress: string[] = [];
  const gateway = new BrowserGateway(workspace, new MemoryVault(), {
    verificationTimeoutMs: options.verificationTimeoutMs ?? 3000,
    responseTimeoutMs: options.responseTimeoutMs ?? 3000,
    launch: async () => { const { chromium } = await import("playwright"); return chromium.launch({ channel: "chrome", headless: true }); },
    configureContext: async context => {
      context.on("page", opened => { page = opened; });
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== "https://www.luogu.com.cn") { await route.abort(); return; }
        if (url.pathname === "/_lfe/config") { await route.fulfill({ json: config }); return; }
        if (route.request().method() === "POST") { await options.respond(route, ++posts); return; }
        await route.fulfill({ contentType: "text/html; charset=utf-8", body: url.pathname.startsWith("/record/")
          ? luoguHtml({ id: 987, user: { uid: 123 }, problem: { pid: "P1001", fullScore: 100 }, status: 12, score: 100 }) : luoguSubmitHtml() });
      });
    },
  });
  const file = path.join(workspace, "main.cpp"); await writeFile(file, source);
  const service = new SubmissionService(workspace, gateway);
  const saved = await service.prepare({ ref: "P1001", file });
  return { service, saved, workspace, verification, progress,
    get page() { assert.ok(page); return page; },
    get posts() { return posts; },
    onProgress(text: string) { progress.push(text); if (text.includes("洛谷要求本次提交验证")) notify(); },
    async cleanup() {
      await page?.context().browser()?.close().catch(() => {});
      await rm(workspace, { recursive: true, force: true });
    },
  };
}
const captchaRejection = (route: Route) => route.fulfill({ status: 400, json: { errorType: "Luogu\\Captcha\\InvalidCaptchaException", errorData: { interactive: { type: "IMAGE", state: "private-challenge-state" } } } });

test("Luogu CAPTCHA waits in the native page, continues only after user verification, and saves the receipt without secrets", { skip: !hasChrome, timeout: 30000 }, async () => {
  const s = await setupLuoguFormTest({ respond: async (route, attempt) => {
    const data = route.request().postDataJSON() as Record<string, unknown>;
    assert.equal(data.code, source); assert.equal(data.lang, 12);
    if (attempt === 1) { assert.equal(data.captcha, undefined); await captchaRejection(route); }
    else { assert.equal(attempt, 2); assert.equal(data.captcha, "mock-user-verification-result"); await route.fulfill({ json: { rid: 987 } }); }
  } });
  try {
    let completed = false;
    const submitting = s.service.submit(s.saved.localId, { onProgress: s.onProgress }).then(result => { completed = true; return result; });
    await s.verification;
    assert.equal(completed, false); assert.equal(s.posts, 1); assert.equal(s.page.isClosed(), false);
    await s.page.locator("#challenge").waitFor();
    // Simulate a human completing the mock's own verification UI; no real challenge is solved by this test.
    await s.page.locator("#verification").fill("mock-user-verification-result");
    await s.page.getByRole("button", { name: "完成验证", exact: true }).click();
    const sent = await submitting;
    assert.equal(sent.state, "submitted", sent.reason); assert.equal(sent.submissionId, "987"); assert.equal(s.posts, 2);
    assert.equal((await s.service.status(s.saved.localId)).result?.verdict, "AC");
    const directory = s.service.directory(sent.localId);
    for (const file of ["request.json", "receipt.json", ...((await readdir(path.join(directory, "events"))).map(name => `events/${name}`))]) {
      assert.doesNotMatch(await readFile(path.join(directory, file), "utf8"), /mock-user-verification-result|private-challenge-state|private-csrf-token/);
    }
  } finally { await s.cleanup(); }
});

for (const action of ["timeout", "close", "cancel"] as const) {
  test(`Luogu CAPTCHA ${action} preserves an unsubmitted verification state without replaying source`, { skip: !hasChrome, timeout: 30000 }, async () => {
    const s = await setupLuoguFormTest({ respond: async route => captchaRejection(route), verificationTimeoutMs: action === "timeout" ? 80 : 3000 });
    try {
      const controller = new AbortController();
      const submitting = s.service.submit(s.saved.localId, { signal: controller.signal, onProgress: s.onProgress });
      await s.verification;
      if (action === "close") await s.page.close();
      if (action === "cancel") controller.abort();
      const result = await submitting;
      assert.equal(result.state, "needs_verification", result.reason); assert.equal(result.submissionId, undefined); assert.equal(s.posts, 1);
      await assert.rejects(s.service.submit(s.saved.localId), /不会再次发送/);
    } finally { await s.cleanup(); }
  });
}

for (const edited of ["language", "source"] as const) {
test(`Luogu CAPTCHA continuation cannot send an edited ${edited}`, { skip: !hasChrome, timeout: 30000 }, async () => {
  const s = await setupLuoguFormTest({ respond: async route => captchaRejection(route) });
  try {
    const submitting = s.service.submit(s.saved.localId, { onProgress: s.onProgress });
    await s.verification;
    if (edited === "language") await s.page.locator(".lang-select").selectOption("28");
    else await s.page.locator('input[type="file"]').setInputFiles({ name: "main.cpp", mimeType: "text/plain", buffer: Buffer.from(source + "// changed") });
    await s.page.locator("#verification").fill("mock-user-verification-result");
    await s.page.getByRole("button", { name: "完成验证", exact: true }).click();
    const result = await submitting;
    assert.equal(result.state, "rejected"); assert.match(result.reason!, /语言与快照不同/); assert.equal(s.posts, 1);
  } finally { await s.cleanup(); }
});
}

test("Luogu ambiguous submission response never opens a verification replay or resubmits", { skip: !hasChrome, timeout: 30000 }, async () => {
  const s = await setupLuoguFormTest({ respond: async route => { await route.fulfill({ contentType: "text/html", body: "<html>unexpected response</html>" }); } });
  try {
    const result = await s.service.submit(s.saved.localId, { onProgress: s.onProgress });
    assert.equal(result.state, "unknown"); assert.equal(s.posts, 1); assert.equal(result.submissionId, undefined);
    assert.equal(s.progress.some(text => text.includes("洛谷要求本次提交验证")), false);
  } finally { await s.cleanup(); }
});

test("Luogu a second click while the first request is pending cannot create a duplicate submission", { skip: !hasChrome, timeout: 30000 }, async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const s = await setupLuoguFormTest({ respond: async route => { entered(); await held; await route.fulfill({ json: { rid: 987 } }); } });
  try {
    const submitting = s.service.submit(s.saved.localId, { onProgress: s.onProgress });
    await ready;
    await s.page.getByRole("button", { name: "提交评测", exact: true }).click();
    release();
    const result = await submitting;
    assert.equal(result.state, "submitted", result.reason); assert.equal(s.posts, 1);
  } finally { release(); await s.cleanup(); }
});

test("Luogu two verification confirmations can continue a rejected request only once", { skip: !hasChrome, timeout: 30000 }, async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const s = await setupLuoguFormTest({ respond: async (route, attempt) => {
    if (attempt === 1) { await captchaRejection(route); return; }
    entered(); await held; await route.fulfill({ json: { rid: 987 } });
  } });
  try {
    const submitting = s.service.submit(s.saved.localId, { onProgress: s.onProgress });
    await s.verification;
    await s.page.locator("#verification").fill("mock-user-verification-result");
    await s.page.locator("#continue").evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await ready; release();
    const result = await submitting;
    assert.equal(result.state, "submitted", result.reason); assert.equal(s.posts, 2);
  } finally { release(); await s.cleanup(); }
});
test("real browser with mocked OJ: fresh CSRF, current language config, one POST, real receipt and no secrets in artifacts", { skip: !hasChrome, timeout: 60000 }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "remote-browser-"));
  let posts = 0;
  try {
    const gateway = new BrowserGateway(workspace, new MemoryVault(), {
      launch: async () => {
        const previous = process.env.AGENT_BROWSER_CHANNEL;
        process.env.AGENT_BROWSER_CHANNEL = "chrome";
        try { return await launchAgentBrowser(true); } finally { if (previous === undefined) delete process.env.AGENT_BROWSER_CHANNEL; else process.env.AGENT_BROWSER_CHANNEL = previous; }
      },
      configureContext: async context => {
        await context.route("https://www.luogu.com.cn/**", async route => {
          const url = new URL(route.request().url());
          if (url.pathname === "/_lfe/config") { await route.fulfill({ json: config }); return; }
          if (url.pathname === "/fe/api/problem/submit/P1001") {
            posts++; assert.equal(route.request().method(), "POST");
            assert.equal(route.request().headers()["x-csrf-token"], "private-csrf-token");
            assert.deepEqual(route.request().postDataJSON(), { code: source, lang: 12, enableO2: 1 });
            await route.fulfill({ json: { rid: 987 } }); return;
          }
          await route.fulfill({ contentType: "text/html", body: url.pathname.startsWith("/record/") ? luoguHtml({ id: 987, user: { uid: 123 }, problem: { pid: "P1001", fullScore: 100 }, status: 12, score: 100 }) : luoguSubmitHtml() });
        });
      },
    });
    const file = path.join(workspace, "source.cpp"); await writeFile(file, source);
    const service = new SubmissionService(workspace, gateway), prepared = await service.prepare({ ref: "P1001", file });
    const sent = await service.submit(prepared.localId);
    assert.equal(sent.state, "submitted"); assert.equal(sent.submissionId, "987"); assert.equal(posts, 1);
    assert.equal((await service.status(prepared.localId)).result?.verdict, "AC");
    const artifacts = await readFile(path.join(service.directory(sent.localId), "request.json"), "utf8");
    assert.doesNotMatch(artifacts, /private-csrf-token|cookies|storageState/);
    assert.equal(sent.sourceHash, createHash("sha256").update(source).digest("hex"));
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

for (const oj of ["atcoder", "codeforces"] as const) {
  test(`real browser mocked ${oj}: native form submission and verified record association`, { skip: !hasChrome, timeout: 60000 }, async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), `remote-${oj}-`));
    let posts = 0;
    try {
      const vault = new MemoryVault(); vault.credential.account = { ...account, oj, uid: "tester" };
      const atcoder = oj === "atcoder", language = atcoder ? "C++17 (GCC 12.2)" : "GNU G++17 (64)";
      const navigation = atcoder ? '<nav class="navbar"><div class="navbar-right"><a href="/users/tester">tester</a><form action="/logout"></form></div></nav>' : '<div id="header"><div class="lang-chooser"><a href="/profile/tester">tester</a><a href="/logout">logout</a></div></div>';
      const submitPath = atcoder ? "/contests/abc100/submit" : "/contest/4/submit";
      const statusPath = atcoder ? "/contests/abc100/submissions/me" : "/problemset/status";
      const recordPath = atcoder ? "/contests/abc100/submissions/987" : "/contest/4/submission/987";
      const sourceName = atcoder ? "sourceCode" : "source";
      const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const form = `<form ${atcoder ? 'id="submit-form"' : 'class="submit-form"'} method="post" action="${submitPath}"><input name="csrf_token" value="form-private-token"><select name="${atcoder ? "data.TaskScreenName" : "submittedProblemIndex"}"><option value="${atcoder ? "abc100_a" : "A"}">A</option></select><select name="${atcoder ? "data.LanguageId" : "programTypeId"}"><option value="17">${language}</option></select><textarea name="${sourceName}"></textarea><button type="submit">Submit</button></form>`;
      const details = atcoder ? `<table><tr><th>Task</th><td><a href="/contests/abc100/tasks/abc100_a">A</a></td></tr><tr><th>User</th><td><a href="/users/tester">tester</a></td></tr><tr><th>Language</th><td>${language}</td></tr><tr><th>Status</th><td>AC</td></tr></table><pre id="submission-code">${escapeHtml(source)}</pre>` : `<pre class="program-source-text">${escapeHtml(source)}</pre>`;
      const gateway = new BrowserGateway(workspace, vault, {
        launch: async () => { const { chromium } = await import("playwright"); return chromium.launch({ channel: "chrome", headless: true }); },
        configureContext: async context => {
          await context.route("**/*", async route => {
            const request = route.request(), url = new URL(request.url());
            if (url.pathname === submitPath && request.method() === "POST") {
              posts++; const formData = new URLSearchParams(request.postData()!);
              assert.equal(formData.get("csrf_token"), "form-private-token");
              assert.equal(formData.get(sourceName)?.replaceAll("\r\n", "\n"), source);
              // Playwright routes only the first request of a server redirect;
              // use client navigation so this fixture never reaches the real OJ.
              await route.fulfill({ contentType: "text/html", body: `<script>location.assign(${JSON.stringify(statusPath)})</script>` }); return;
            }
            if (url.pathname === "/api/user.status") { await route.fulfill({ json: { status: "OK", result: [{ id: 987, problem: { contestId: 4, index: "A" }, author: { members: [{ handle: "tester" }] }, programmingLanguage: language, verdict: "OK", testset: "TESTS" }] } }); return; }
            const body = navigation + (url.pathname === submitPath ? form : url.pathname === statusPath ? posts ? atcoder ? `<a href="${recordPath}">987</a>` : '<table><tr data-submission-id="987"><td>987</td></tr></table>' : "" : url.pathname === recordPath ? details : "");
            await route.fulfill({ contentType: "text/html", body });
          });
        },
      });
      const file = path.join(workspace, "main.cpp"); await writeFile(file, source);
      const service = new SubmissionService(workspace, gateway);
      const prepared = await service.prepare({ ref: atcoder ? "atcoder:abc100_a" : "cf:4A", file });
      const sent = await service.submit(prepared.localId);
      assert.equal(sent.state, "submitted", sent.reason); assert.equal(sent.submissionId, "987"); assert.equal(posts, 1);
      assert.equal((await service.status(prepared.localId)).result?.verdict, "AC");
    } finally { await rm(workspace, { recursive: true, force: true }); }
  });
}
