import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseProblemRef } from "../problem-ref.ts";
import { writeJson } from "../artifact-store.ts";
import type { Account, RemoteGateway, RemoteOptions, Submission } from "./types.ts";
import { RemoteError, remoteOJ, validateAlias } from "./types.ts";

const hash = (source: string) => createHash("sha256").update(source).digest("hex");
const localPattern = /^[a-z0-9_-]{1,100}$/i;
export class SubmissionService {
  readonly root: string;
  readonly gateway: RemoteGateway;
  constructor(workspace: string, gateway: RemoteGateway) { this.root = path.resolve(workspace); this.gateway = gateway; }
  directory(id: string) { if (!localPattern.test(id)) throw new Error("提交 ID 格式无效"); return path.join(this.root, "submissions", id); }
  async load(id: string): Promise<Submission> {
    const saved = JSON.parse(await readFile(path.join(this.directory(id), "request.json"), "utf8")) as Submission;
    if (saved.schemaVersion !== 1 || saved.localId !== id || !/^[a-f0-9]{64}$/.test(saved.sourceHash)) throw new Error("提交记录不完整");
    const ref = parseProblemRef(saved.problem?.url);
    if (["oj", "contestId", "problemId", "key", "url"].some(key => saved.problem[key as keyof typeof ref] !== ref[key as keyof typeof ref])) throw new Error("提交题号元数据不匹配");
    if (remoteOJ(saved.account?.oj) !== ref.oj || !saved.account.uid || typeof saved.account.handle !== "string") throw new Error("提交账号元数据不完整");
    validateAlias(saved.account.alias);
    if (typeof saved.languageRequested !== "string" || saved.languageRequested.length > 100 || !["prepared", "submitting", "submitted", "judging", "judged", "unknown", "rejected", "needs_login", "needs_verification"].includes(saved.state)) throw new Error("提交状态或语言无效");
    if (saved.submissionId && !/^\d+$/.test(saved.submissionId)) throw new Error("原站记录编号无效");
    if (saved.recordUrl && (!saved.submissionId || saved.recordUrl !== recordUrl(saved))) throw new Error("原站记录链接与编号不匹配");
    return saved;
  }
  private async save(saved: Submission) {
    saved.updatedAt = new Date().toISOString();
    await writeJson(path.join(this.directory(saved.localId), "request.json"), saved);
    if (saved.submissionId) await writeJson(path.join(this.directory(saved.localId), "receipt.json"), { submissionId: saved.submissionId, recordUrl: saved.recordUrl, submittedAt: saved.submittedAt, account: saved.account, sourceHash: saved.sourceHash });
    if (saved.result) await writeJson(path.join(this.directory(saved.localId), "result.json"), saved.result);
    // Unique files avoid a partially appended JSON line after a crash.
    await writeJson(path.join(this.directory(saved.localId), "events", `${Date.now()}-${randomUUID()}.json`), { at: saved.updatedAt, state: saved.state, reason: saved.reason, queryError: saved.queryError, result: saved.result });
  }
  async prepare(input: { ref?: string; file?: string; runId?: string; alias?: string; language?: string }, options: RemoteOptions = {}): Promise<Submission> {
    options.signal?.throwIfAborted();
    let sourceFile = input.file, ref = input.ref;
    if (Boolean(input.runId) === Boolean(sourceFile)) throw new Error("请提供 --file 或 --run，二者只能选择一个");
    if (input.runId) {
      if (!localPattern.test(input.runId)) throw new Error("run-id 格式无效");
      const dir = path.join(this.root, "runs", input.runId);
      sourceFile = path.join(dir, "main.cpp");
      const problem = JSON.parse(await readFile(path.join(dir, "problem.json"), "utf8")) as { source: { oj: string; url: string } };
      if (problem.source.oj === "local" && !ref) throw new Error("本地导入题没有 OJ 目标，请显式指定官方题号");
      ref ??= problem.source.url;
    }
    if (!ref) throw new Error("请指定官方题号，例如 luogu:P1001");
    const problem = parseProblemRef(ref);
    const resolved = await realpath(sourceFile!);
    if (path.extname(resolved).toLowerCase() !== ".cpp") throw new Error("只支持提交本地 .cpp 文件");
    const info = await stat(resolved);
    if (!info.isFile() || info.size > 200_000) throw new Error("源码必须为不超过 200KB 的文件");
    const source = (await readFile(resolved, "utf8")).replaceAll("\r\n", "\n");
    if (Buffer.byteLength(source) > 200_000 || source.includes("\0") || source.trim().length < 20) throw new Error("源码长度或格式无效");
    const languageRequested = input.language ?? "cpp17";
    if (languageRequested.length > 100 || !languageRequested.trim()) throw new Error("语言选项无效");
    const account = await this.gateway.check(problem.oj, input.alias ?? "personal", options);
    const now = new Date().toISOString(), localId = `remote-${randomUUID()}`;
    const saved: Submission = { schemaVersion: 1, localId, intentId: randomUUID(), account, problem,
      sourceHash: hash(source), sourceBytes: Buffer.byteLength(source), sourcePath: resolved, runId: input.runId,
      languageRequested, state: "prepared", preparedAt: now, updatedAt: now };
    await mkdir(this.directory(localId), { recursive: true });
    await writeFile(path.join(this.directory(localId), "main.cpp"), source, { flag: "wx" });
    await this.save(saved);
    return saved;
  }
  private async lock<T>(account: Account, action: () => Promise<T>): Promise<T> {
    const key = hash(`${account.oj}:${account.uid}`);
    const locks = path.join(this.root, "submission-locks");
    await mkdir(locks, { recursive: true });
    const file = path.join(locks, `${key}.lock`);
    let handle;
    try { handle = await open(file, "wx"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("该账号有提交/查询操作正在进行；若上次进程意外退出，请核查原站记录后使用 account unlock 清除锁"); throw error; }
    try { await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); return await action(); }
    finally { await handle.close(); await rm(file, { force: true }); }
  }
  async unlock(account: Account) {
    const file = path.join(this.root, "submission-locks", `${hash(`${account.oj}:${account.uid}`)}.lock`);
    let pid: number;
    try { pid = (JSON.parse(await readFile(file, "utf8")) as { pid: number }).pid; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw new Error("锁文件损坏，请人工核查，未自动删除"); }
    try { process.kill(pid, 0); throw new Error("锁所属进程仍存在，不能清除"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    await rm(file, { force: true });
  }
  async submit(id: string, options: RemoteOptions = {}): Promise<Submission> {
    const initial = await this.load(id);
    return this.lock(initial.account, async () => {
      const saved = await this.load(id);
      if (saved.state !== "prepared") throw new Error(`该提交状态为 ${saved.state}，不会再次发送；请先查询原站或关联真实记录`);
      const source = await readFile(path.join(this.directory(id), "main.cpp"), "utf8");
      if (hash(source) !== saved.sourceHash) throw new Error("源码快照已变化，拒绝提交；请重新 prepare");
      let prepared: Awaited<ReturnType<RemoteGateway["prepare"]>> | undefined;
      let sending = false;
      try {
        options.signal?.throwIfAborted();
        const account = await this.gateway.check(saved.problem.oj, saved.account.alias, options);
        if (account.uid !== saved.account.uid) throw new RemoteError("needs_login", "实际账号与准备时不同，请重新准备提交");
        prepared = await this.gateway.prepare(saved, source, options);
        saved.language = prepared.language;
        saved.state = "submitting";
        saved.submittedAt = new Date().toISOString();
        await this.save(saved); // Must persist BEFORE any submission side effect.
        options.signal?.throwIfAborted();
        sending = true;
        const receipt = await prepared.send();
        if (!/^\d+$/.test(receipt.submissionId)) throw new Error("原站没有返回有效提交编号");
        saved.submissionId = receipt.submissionId;
        saved.recordUrl = receipt.recordUrl;
        saved.state = "submitted";
        saved.reason = undefined;
      } catch (error) {
        saved.state = sending ? error instanceof RemoteError && error.definitive ? error.state : "unknown" : error instanceof RemoteError ? error.state : "rejected";
        saved.reason = error instanceof RemoteError ? error.message : sending ? "提交已尝试，但未可靠取得原站回执；不会自动重交。请核查原站并关联记录。" : "提交准备失败；请检查浏览器、语言及账号状态。";
        if (options.signal?.aborted) saved.reason = sending ? saved.reason : "提交前已取消，未发送源码";
      } finally { await prepared?.close().catch(() => {}); }
      await this.save(saved);
      return saved;
    });
  }
  async status(id: string, options: RemoteOptions = {}): Promise<Submission> {
    const initial = await this.load(id);
    return this.lock(initial.account, async () => {
      const saved = await this.load(id);
      if (!saved.submissionId) {
        if (saved.state === "submitting") { saved.state = "unknown"; saved.reason = "上次提交进程未写入回执，请核查原站记录；不会重交"; await this.save(saved); }
        return saved;
      }
      try {
        const result = await this.gateway.query(saved, options);
        saved.result = result; saved.state = result.state; saved.queryError = undefined;
      } catch (error) {
        options.signal?.throwIfAborted();
        saved.queryError = error instanceof RemoteError ? error.message : "查询失败，已保留先前评测结果；请稍后重试";
      }
      await this.save(saved);
      return saved;
    });
  }
  async attach(id: string, submissionId: string, options: RemoteOptions = {}): Promise<Submission> {
    if (!/^\d+$/.test(submissionId)) throw new Error("原站记录编号必须为数字");
    const initial = await this.load(id);
    return this.lock(initial.account, async () => {
      const saved = await this.load(id);
      if (!["prepared", "unknown", "submitting", "needs_verification", "rejected", "needs_login"].includes(saved.state) || saved.submissionId) throw new Error("仅可为尚无回执的源码快照关联原站记录");
      // query must verify owner, problem, language and exact source before attachment.
      const candidate = { ...saved, submissionId, recordUrl: undefined as string | undefined };
      candidate.result = await this.gateway.query(candidate, options);
      candidate.state = candidate.result.state;
      candidate.recordUrl = recordUrl(candidate);
      candidate.reason = undefined;
      await this.save(candidate);
      return candidate;
    });
  }
  async watch(id: string, options: RemoteOptions & { timeoutMs?: number; intervalMs?: number } = {}): Promise<Submission> {
    const timeout = options.timeoutMs ?? 180000;
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 3600000) throw new Error("等待时间必须在 1～3600000 毫秒之间");
    const started = Date.now(); let interval = options.intervalMs ?? 3000;
    let saved: Submission;
    do {
      options.signal?.throwIfAborted();
      try {
        const remaining = Math.max(1, timeout - (Date.now() - started));
        const deadline = AbortSignal.timeout(remaining);
        saved = await this.status(id, { ...options, signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline });
      } catch (error) {
        options.signal?.throwIfAborted();
        if (Date.now() - started >= timeout) return await this.load(id);
        throw error;
      }
      options.onProgress?.(`${saved.localId}: ${saved.result?.rawVerdict ?? saved.state}${saved.queryError ? `（${saved.queryError}）` : ""}`);
      if (!saved.submissionId || (saved.result?.terminal && !saved.queryError)) return saved;
      const remaining = timeout - (Date.now() - started);
      if (remaining <= 0) return saved;
      await delay(Math.min(interval, remaining), undefined, { signal: options.signal });
      interval = Math.min(interval * 1.4, 10000);
    } while (Date.now() - started < timeout);
    return saved!;
  }
}

export function recordUrl(saved: Pick<Submission, "problem" | "submissionId">): string {
  if (!saved.submissionId || !/^\d+$/.test(saved.submissionId)) throw new Error("记录编号无效");
  if (saved.problem.oj === "luogu") return `https://www.luogu.com.cn/record/${saved.submissionId}`;
  if (saved.problem.oj === "atcoder") return `https://atcoder.jp/contests/${saved.problem.contestId}/submissions/${saved.submissionId}`;
  return `https://codeforces.com/contest/${saved.problem.contestId}/submission/${saved.submissionId}`;
}
