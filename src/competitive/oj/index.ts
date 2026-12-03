import { readFile, stat } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import path from "node:path";
import { parseProblemRef } from "../problem-ref.ts";
import { hash, PARSER_VERSION, parseProblem } from "./parse.ts";
import { problemMarkdown, problemSchema } from "../types.ts";
import type { Problem } from "../types.ts";
import { writeAtomic, writeJson } from "../artifact-store.ts";
import { load } from "cheerio";

const nextRequest = new Map<string, number>();
export interface FetchOptions {
  workspace: string;
  refresh?: boolean;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  /** Internal guard for the historical AtCoder task lookup. */
  taskResolved?: boolean;
}

export async function fetchProblem(input: string, options: FetchOptions): Promise<{ problem: Problem; directory: string; cached: boolean }> {
  const ref = parseProblemRef(input);
  const directory = path.resolve(options.workspace, "problems", ref.oj, ref.contestId, ref.problemId);
  const file = path.join(directory, "problem.json");
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (!options.refresh) {
    try {
      const problem = problemSchema.parse(JSON.parse(await readFile(file, "utf8")));
      const age = Date.now() - Date.parse(problem.source.fetchedAt);
      if (problem.key === ref.key && problem.source.parserVersion === PARSER_VERSION && age >= 0 && age < 86400000) {
        return { problem, directory, cached: true };
      }
    } catch { /* Missing, old or invalid cache: fetch and validate again. */ }
  }
  const host = new URL(ref.url).host;
  const wait = Math.max(0, (nextRequest.get(host) ?? 0) - Date.now());
  nextRequest.set(host, Date.now() + wait + 2000);
  if (wait) await setTimeout(wait, undefined, { signal });
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(ref.url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]), redirect: "error",
      headers: { "User-Agent": "mini-pi-agent/0.1 (algorithm practice)", Accept: "text/html", "Accept-Language": "en" },
    });
  } catch {
    signal.throwIfAborted();
    throw new Error(`${ref.oj} 获取失败：网络超时、连接错误或重定向；可重试或使用 --file 导入题面`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const displayIndex = ref.problemId.match(/(?:^|_)([a-z]\d*)$/i)?.[1]?.toUpperCase();
    if (response.status === 404 && ref.oj === "atcoder" && displayIndex && !options.taskResolved) {
      const tasksUrl = `https://atcoder.jp/contests/${ref.contestId}/tasks?lang=en`;
      await setTimeout(2000, undefined, { signal });
      const tasksResponse = await (options.fetcher ?? fetch)(tasksUrl, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
      nextRequest.set(host, Date.now() + 2000);
      if (!tasksResponse.ok) { await tasksResponse.body?.cancel(); throw new Error(`AtCoder 任务列表 HTTP ${tasksResponse.status}`); }
      const $ = load(await readHTML(tasksResponse));
      let taskUrl: string | undefined;
      $("table tbody tr").each((_, row) => {
        const first = $(row).find("td").first();
        if (first.text().trim().toUpperCase() !== displayIndex) return;
        const href = first.find("a").attr("href");
        if (!href) return;
        const candidate = new URL(href, tasksUrl);
        if (candidate.origin === "https://atcoder.jp" && candidate.pathname.startsWith(`/contests/${ref.contestId}/tasks/`)) taskUrl = candidate.href;
      });
      if (!taskUrl) throw new Error(`AtCoder 任务列表中找不到序号 ${displayIndex}，请提供完整题目 URL`);
      return fetchProblem(taskUrl, { ...options, taskResolved: true });
    }
    throw new Error(`${ref.oj} HTTP ${response.status}：题目可能不存在、需要登录或被限流；可使用 --file 导入题面`);
  }
  const html = await readHTML(response);
  // Keep evidence of failed parsing without invalidating the last valid cache pair.
  let problem: Problem;
  try { problem = parseProblem(html, ref); }
  catch (error) {
    await writeAtomic(path.join(directory, `parse-failed-${hash(html).slice(0, 16)}.html`), html);
    throw error;
  }
  signal.throwIfAborted();
  await writeAtomic(path.join(directory, "source.html"), html);
  await writeJson(file, problem);
  await writeAtomic(path.join(directory, "statement.md"), problemMarkdown(problem));
  return { problem, directory, cached: false };
}

async function readHTML(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("题目响应为空");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) { await reader.cancel(); throw new Error("题面页面超过 2MB 上限"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

export async function importProblem(file: string): Promise<Problem> {
  if ((await stat(file)).size > 2_000_000) throw new Error("本地题面超过 2MB 上限");
  const raw = await readFile(file, "utf8");
  if (path.extname(file).toLowerCase() === ".json") return problemSchema.parse(JSON.parse(raw));
  const sections = new Map<string, string>();
  let heading = "", lines: string[] = [], fenced = false;
  const flush = () => {
    if (!heading) return;
    if (sections.has(heading)) throw new Error(`本地题面存在重复章节：${heading}`);
    sections.set(heading, lines.join("\n").trim());
  };
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const match = !fenced && line.match(/^##\s+(.+)$/);
    if (match) { flush(); heading = match[1]!.trim(); lines = []; }
    else lines.push(line);
  }
  flush();
  const find = (pattern: RegExp) => [...sections].find(([name]) => pattern.test(name))?.[1] ?? "";
  const samples: Problem["samples"] = [];
  const unwrap = (value: string) => value.replace(/^```[^\n]*\n/, "").replace(/\n```\s*$/, "");
  const sampleInputs = [...sections].filter(([name]) => /^(Sample Input|样例输入|输入样例)\s*\d+$/i.test(name));
  const sampleOutputs = [...sections].filter(([name]) => /^(Sample Output|样例输出|输出样例)\s*\d+$/i.test(name));
  if (sampleInputs.length !== sampleOutputs.length) throw new Error("本地题面样例输入输出未配对");
  for (const [name, value] of sampleInputs) {
    const id = name.match(/\d+$/)![0];
    const output = sampleOutputs.find(([name]) => name.match(/\d+$/)![0] === id);
    if (!output) throw new Error("本地题面样例输入输出未配对");
    samples.push({ input: unwrap(value), output: unwrap(output[1]) });
  }
  return problemSchema.parse({
    schemaVersion: 1, key: `local:${hash(raw).slice(0, 16)}`,
    source: { oj: "local", url: path.resolve(file), fetchedAt: new Date().toISOString(), contentHash: hash(raw), parserVersion: PARSER_VERSION },
    title: raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(file),
    statementMarkdown: find(/^(题目描述|题目描述与背景|Problem Statement|Statement)$/i),
    inputMarkdown: find(/^(输入格式|输入|Input)$/i), outputMarkdown: find(/^(输出格式|输出|Output)$/i),
    constraintsMarkdown: find(/^(数据范围|约束|Constraints)$/i), samples,
    timeLimitMs: null, memoryLimitMb: null, language: "unknown", kind: "standard", checker: "unknown", assets: [],
    warnings: ["本地 Markdown 导入：请自行确认题型、图片与特殊判题要求", ...(!samples.length ? ["本地题面没有样例"] : [])],
  });
}
