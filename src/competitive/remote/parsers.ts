import { createHash } from "node:crypto";
import { load } from "cheerio";
import type { Identity, JudgeResult, Language, Submission } from "./types.ts";
import { RemoteError } from "./types.ts";

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function lentille(html: string): Record<string, unknown> {
  const text = load(html)("#lentille-context").text();
  try { return object(JSON.parse(text)); } catch { throw new RemoteError("needs_verification", "洛谷未返回预期页面数据，请在登录窗口检查登录态或网站验证"); }
}
export function luoguIdentity(html: string): Identity | undefined {
  const user = object(lentille(html).user);
  if (!/^\d+$/.test(String(user.uid)) || typeof user.name !== "string" || Number(user.uid) <= 0) return undefined;
  return { uid: String(user.uid), handle: user.name };
}
export function htmlIdentity(oj: "atcoder" | "codeforces", html: string): Identity | undefined {
  const $ = load(html);
  if (oj === "atcoder") {
    // A page's ordinary user links do not prove the logged-in identity.
    if (!$("form[action*='/logout'], a[href='/logout']").length) return undefined;
    const handle = $("header .navbar-right a[href^='/users/'], .navbar .navbar-right a[href^='/users/']").first().attr("href")?.match(/^\/users\/([a-z0-9_]+)$/i)?.[1];
    return handle ? { uid: handle.toLowerCase(), handle } : undefined;
  }
  const root = $("#header .lang-chooser");
  if (!root.find("a[href*='logout']").length) return undefined;
  const handle = root.find("a[href^='/profile/']").first().attr("href")?.match(/^\/profile\/([a-z0-9_.-]+)$/i)?.[1];
  return handle ? { uid: handle.toLowerCase(), handle } : undefined;
}
export function selectLanguage(languages: Language[], requested: string): Language {
  const available = languages.filter(l => l.id && l.id !== "0");
  const match = requested === "cpp17"
    ? available.filter(l => /[cg]\+\+\s*17\b/i.test(l.name))
    : available.filter(l => l.id === requested || l.name === requested);
  if (match.length !== 1) throw new RemoteError("rejected", `语言 ${requested} 无法唯一匹配，请用 --language 指定页面中的完整语言名或 ID。可选：${available.map(l => `${l.id}=${l.name}`).join("；").slice(0,3000)}`);
  return match[0]!;
}
const verdicts: Record<string, JudgeResult["verdict"]> = {
  AC: "AC", OK: "AC", ACCEPTED: "AC", WA: "WA", WRONG_ANSWER: "WA", CE: "CE", COMPILATION_ERROR: "CE", COMPILE_ERROR: "CE",
  RE: "RE", RUNTIME_ERROR: "RE", TLE: "TLE", TIME_LIMIT_EXCEEDED: "TLE", MLE: "MLE", MEMORY_LIMIT_EXCEEDED: "MLE", PARTIAL: "PARTIAL",
};
export function normalizeVerdict(raw: string, terminal: boolean): JudgeResult {
  const normalized = raw.toUpperCase().trim().replaceAll(/\s+/g, "_");
  const pending = /^(?:WJ|WR|JUDGING|WAITING|RUNNING|TESTING|SUBMITTED|IN_QUEUE|PENDING|COMPILING)(?:\b|_)/.test(normalized);
  return { rawVerdict: raw, state: pending ? "judging" : terminal ? "judged" : "submitted", terminal: !pending && terminal,
    verdict: pending || !terminal ? undefined : verdicts[normalized] ?? "OTHER" };
}
export function verifySource(source: unknown, expectedHash: string): void {
  if (typeof source !== "string" || createHash("sha256").update(source.replaceAll("\r\n", "\n")).digest("hex") !== expectedHash) {
    throw new RemoteError("rejected", "原站源码不可访问或与本地快照不同，不能可靠关联该记录");
  }
}
export function parseLuoguRecord(html: string, config: Record<string, unknown>, saved: Submission): JudgeResult {
  const data = object(lentille(html).data), record = object(data.record);
  if (String(record.id) !== saved.submissionId || String(object(record.user).uid) !== saved.account.uid || object(record.problem).pid !== saved.problem.problemId) {
    throw new RemoteError("rejected", "原站记录的编号、账号或题号与本次提交不匹配");
  }
  if (!saved.recordUrl) {
    verifySource(record.sourceCode, saved.sourceHash);
    if (saved.language && String(record.language) !== saved.language.id) throw new RemoteError("rejected", "原站记录语言不匹配");
  }
  const status = object(object(config.RecordStatus)[String(record.status)]);
  const raw = typeof status.shortName === "string" ? status.shortName : `UNKNOWN_STATUS_${String(record.status)}`;
  const knownTerminal = ["CompileError", "OutputLimitExceeded", "MemoryLimitExceeded", "TimeLimitExceeded", "WrongAnswer", "RuntimeError", "Accepted", "OverallUnaccepted", "Skipped"];
  const result = normalizeVerdict(raw, knownTerminal.includes(String(status.type)));
  if (typeof record.score === "number") result.score = record.score;
  const fullScore = object(record.problem).fullScore;
  if (typeof fullScore === "number") result.maxScore = fullScore;
  if (result.terminal && result.verdict !== "AC" && result.score !== undefined && result.maxScore !== undefined && result.score > 0 && result.score < result.maxScore) result.verdict = "PARTIAL";
  if (typeof record.time === "number") result.timeMs = record.time;
  if (typeof record.memory === "number") result.memoryBytes = record.memory * 1024;
  return result;
}
export function parseAtCoderRecord(html: string, saved: Submission): JudgeResult {
  const $ = load(html), fields = new Map<string, string>();
  $("table tr").each((_i, row) => { const th = $(row).find("th").first().text().trim(), td = $(row).find("td").first().text().trim(); if (th && td) fields.set(th, td); });
  const task = $(`a[href='/contests/${saved.problem.contestId}/tasks/${saved.problem.problemId}']`).length;
  const user = $("table a[href^='/users/']").filter((_i, e) => $(e).attr("href")?.toLowerCase() === `/users/${saved.account.uid}`).length;
  if (!task || !user) throw new RemoteError("rejected", "AtCoder 记录账号或题号不匹配，或页面仍需登录/验证");
  if (!saved.recordUrl) {
    verifySource($("#submission-code").text(), saved.sourceHash);
    if (saved.language && fields.get("Language") !== saved.language.name) throw new RemoteError("rejected", "AtCoder 记录语言不匹配");
  }
  const raw = fields.get("Status") ?? "UNKNOWN";
  const terminal = /^(AC|WA|CE|RE|TLE|MLE|OLE|IE|QLE)$/.test(raw);
  const result = normalizeVerdict(raw, terminal);
  const score = Number(fields.get("Score")); if (fields.has("Score") && Number.isFinite(score)) result.score = score;
  const time = fields.get("Exec Time")?.match(/^([\d.]+)\s*ms/); if (time) result.timeMs = Number(time[1]);
  const memory = fields.get("Memory")?.match(/^([\d.]+)\s*KiB/); if (memory) result.memoryBytes = Number(memory[1]) * 1024;
  return result;
}
export function parseCodeforcesResult(value: unknown, saved: Submission): JudgeResult {
  const r = object(value), problem = object(r.problem), members = object(r.author).members;
  if (String(r.id) !== saved.submissionId || String(problem.contestId) !== saved.problem.contestId || problem.index !== saved.problem.problemId || !Array.isArray(members) || !members.some(m => String(object(m).handle).toLowerCase() === saved.account.uid)) {
    throw new RemoteError("rejected", "Codeforces 记录账号、题号或提交编号不匹配");
  }
  const raw = typeof r.verdict === "string" ? r.verdict : "SUBMITTED";
  const known = ["OK", "FAILED", "PARTIAL", "COMPILATION_ERROR", "RUNTIME_ERROR", "WRONG_ANSWER", "PRESENTATION_ERROR", "TIME_LIMIT_EXCEEDED", "MEMORY_LIMIT_EXCEEDED", "IDLENESS_LIMIT_EXCEEDED", "SECURITY_VIOLATED", "CRASHED", "INPUT_PREPARATION_CRASHED", "SKIPPED", "REJECTED", "CHALLENGED"];
  const result = normalizeVerdict(raw, known.includes(raw) && r.testset === "TESTS");
  if (typeof r.testset === "string") result.testset = r.testset;
  if (typeof r.timeConsumedMillis === "number") result.timeMs = r.timeConsumedMillis;
  if (typeof r.memoryConsumedBytes === "number") result.memoryBytes = r.memoryConsumedBytes;
  if (typeof r.points === "number") result.score = r.points;
  return result;
}
