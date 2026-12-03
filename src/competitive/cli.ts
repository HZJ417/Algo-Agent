import path from "node:path";
import { mkdir, mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { loadConfig, loadWorkspaceConfig } from "../config.ts";
import { DeepSeekProvider } from "../providers/deepseek.ts";
import { errorMessage } from "../types.ts";
import { fetchProblem, importProblem } from "./oj/index.ts";
import { solveProblem } from "./workflow.ts";
import { writeAtomic, writeJson } from "./artifact-store.ts";
import { problemMarkdown } from "./types.ts";
import { probeRunners, testRun, runSavedSolution } from "./runner/index.ts";
import type { RunnerMode, CheckerOptions, RunnerOptions } from "./runner/types.ts";
import { evaluateDataset } from "./evaluate.ts";
import { stressRun } from "./stress.ts";

export const competitiveHelp = `算法竞赛：获取题面、生成题解/代码、编译验证、修复、批量评测
  .\\start.cmd fetch cf:4A [--refresh] [--json]
  .\\start.cmd fetch atcoder:abc100_a
  .\\start.cmd fetch --file examples/problems/a-plus-b.md
  .\\start.cmd solve atcoder:abc100_a [--model 模型名] [--language cpp17] [--json]
  .\\start.cmd solve --file examples/problems/a-plus-b.md [--max-calls 6] [--max-tokens 64000]
  .\\start.cmd doctor
  .\\start.cmd solve luogu:P1001 --verify samples --runner native
  .\\start.cmd test <run-id> --runner native --checker tokens
  .\\start.cmd run <run-id> [--input-file input.txt] --runner native
  .\\start.cmd eval examples/benchmarks/basic.json --runner native
  .\\start.cmd stress <sum-run-id> --reference examples/reference/sum.cpp --cases 30 --seed 1 --runner native
默认验证样例，runner=auto 只使用可用的 Docker，不会自动降级本机执行。
--verify none 跳过验证；--max-repairs 2；--checker exact|tokens|float
浮点模式需显式 --absolute-tolerance 或 --relative-tolerance。
--runner native 是无文件/网络/内存隔离的本机开发模式。
支持 Codeforces、AtCoder、洛谷 P 题号或官方题目 URL。`;

function parseArgs(args: string[]) {
  const command = args[0]!;
  let ref: string | undefined, file: string | undefined, model: string | undefined;
  let language = "cpp17", refresh = false, json = false, maxCalls = 10, maxTokens = 64000;
  let verify = "samples", mode = process.env.AGENT_RUNNER ?? "auto", checker: string | undefined, maxRepairs = 2;
  let absoluteTolerance: number | undefined, relativeTolerance: number | undefined;
  let timeLimitMs: number | undefined, memoryMb: number | undefined;
  let maxBatchCalls = 60, maxBatchTokens = 500000;
  let network = false;
  let reference: string | undefined, inputsFile: string | undefined, cases = 30, seed = 1;
  let inputFile: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") { json = true; continue; }
    if (arg === "--refresh") { refresh = true; continue; }
    if (arg === "--network") { network = true; continue; }
    if (["--file", "--model", "--language", "--max-calls", "--max-tokens", "--verify", "--runner", "--checker", "--max-repairs",
      "--absolute-tolerance", "--relative-tolerance", "--time-limit", "--memory", "--max-batch-calls", "--max-batch-tokens", "--reference", "--inputs", "--cases", "--seed", "--input-file"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} 缺少值`);
      if (arg === "--file") file = value;
      if (arg === "--model") model = value;
      if (arg === "--language") language = value;
      if (arg === "--max-calls") maxCalls = Number(value);
      if (arg === "--max-tokens") maxTokens = Number(value);
      if (arg === "--verify") verify = value;
      if (arg === "--runner") mode = value;
      if (arg === "--checker") checker = value;
      if (arg === "--max-repairs") maxRepairs = Number(value);
      if (arg === "--absolute-tolerance") absoluteTolerance = Number(value);
      if (arg === "--relative-tolerance") relativeTolerance = Number(value);
      if (arg === "--time-limit") timeLimitMs = Number(value);
      if (arg === "--memory") memoryMb = Number(value);
      if (arg === "--max-batch-calls") maxBatchCalls = Number(value);
      if (arg === "--max-batch-tokens") maxBatchTokens = Number(value);
      if (arg === "--reference") reference = value;
      if (arg === "--inputs") inputsFile = value;
      if (arg === "--cases") cases = Number(value);
      if (arg === "--seed") seed = Number(value);
      if (arg === "--input-file") inputFile = value;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`不支持的参数：${arg}`);
    if (ref) throw new Error("每次命令只支持一道题");
    ref = arg;
  }
  if (language !== "cpp17") throw new Error("当前只支持 --language cpp17");
  if (![maxCalls, maxTokens, maxBatchCalls, maxBatchTokens, timeLimitMs ?? 1, memoryMb ?? 1].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("预算和资源限制必须是正整数");
  if (!Number.isSafeInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 10) throw new Error("max-repairs 必须是 0～10");
  if (!["samples", "none"].includes(verify) || !["auto", "docker", "native"].includes(mode) || (checker && !["exact", "tokens", "float"].includes(checker))) throw new Error("不支持的参数值（verify / runner / checker）");
  if (checker === "float" && absoluteTolerance === undefined && relativeTolerance === undefined) throw new Error("浮点比较必须显式提供容差");
  for (const n of [absoluteTolerance, relativeTolerance]) if (n !== undefined && (!Number.isFinite(n) || n < 0)) throw new Error("容差必须是非负有限数");
  if (["fetch", "solve"].includes(command) && Boolean(ref) === Boolean(file)) throw new Error("请提供一个题号或 --file，二者不能同时使用");
  if (["test", "run", "eval", "stress"].includes(command) && (!ref || file)) throw new Error("test/run/stress 需要 run-id；eval 需要题集 JSON 路径，不能使用 --file");
  if (command === "stress" && !reference) throw new Error("stress 需要 --reference 参考 C++17 源码路径");
  const runner: RunnerOptions = { mode: mode as RunnerMode, timeLimitMs, memoryMb,
    ...(checker ? { checker: { mode: checker as CheckerOptions["mode"], absoluteTolerance, relativeTolerance } } : {}) };
  return { command, ref, file, model, refresh, json, maxCalls, maxTokens, maxRepairs, verify: verify as "samples" | "none", runner, maxBatchCalls, maxBatchTokens, network, reference, inputsFile, cases, seed, inputFile };
}

export async function runCompetitive(args: string[]): Promise<void> {
  const options = parseArgs(args);
  const { workspace } = loadWorkspaceConfig();
  if (options.command === "doctor") {
    let configured = false;
    try { configured = Boolean(loadConfig().provider.apiKey); } catch { /* no secrets printed */ }
    let workspaceWritable = true;
    try {
      await mkdir(workspace, { recursive: true });
      const temporary = await mkdtemp(path.join(path.resolve(workspace), ".doctor-"));
      await rm(temporary, { recursive: true, force: true });
    } catch { workspaceWritable = false; }
    const runners = await probeRunners(options.runner);
    const connectivity: Record<string, unknown> = {};
    if (options.network) {
      for (const [name, url] of Object.entries({ atcoder: "https://atcoder.jp", codeforces: "https://codeforces.com", luogu: "https://www.luogu.com.cn", deepseek: "https://api.deepseek.com" })) {
        try { const response = await fetch(url, { signal: AbortSignal.timeout(8000) }); connectivity[name] = response.status; await response.body?.cancel(); }
        catch { connectivity[name] = "connection_failed"; }
      }
    }
    console.log(JSON.stringify({ node: process.version, workspace: path.resolve(workspace), workspaceWritable, apiKeyConfigured: configured, supportedOJ: ["atcoder", "codeforces", "luogu", "local"], language: "cpp17", runners, connectivity }, null, 2));
    return;
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  try {
    if (options.command === "run") {
      if (options.inputFile && (await stat(options.inputFile)).size > 2_000_000) throw new Error("输入文件超过 2MB");
      const input = options.inputFile ? await readFile(options.inputFile, "utf8") : undefined;
      const result = await runSavedSolution(workspace, options.ref!, input, { ...options.runner, signal: controller.signal });
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`运行状态：${result.report.status}${result.report.reason ? `（${result.report.reason}）` : ""}\n报告：${result.directory}`);
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
        if (result.report.status === "executed_unverified") console.log("\n已执行，未与标准答案比较。");
      }
      if (!["executed_unverified", "not_run"].includes(result.report.status)) process.exitCode = 2;
      return;
    }
    if (options.command === "stress") {
      const result = await stressRun(workspace, options.ref!, options.reference!, { ...options.runner, signal: controller.signal,
        inputsFile: options.inputsFile, cases: options.cases, seed: options.seed });
      console.log(JSON.stringify(result, null, 2));
      if (result.report.status !== "differential_passed") process.exitCode = 2;
      return;
    }
    if (options.command === "test") {
      const result = await testRun(workspace, options.ref!, { ...options.runner, signal: controller.signal });
      console.log(JSON.stringify(result, null, 2));
      if (!["sample_passed", "executed_unverified", "not_run"].includes(result.report.status)) process.exitCode = 2;
      return;
    }
    const config = ["solve", "eval"].includes(options.command) ? loadConfig() : undefined;
    const solveOptions = config ? {
      workspace, model: options.model ?? config.provider.model, maxCalls: options.maxCalls, maxTotalTokens: options.maxTokens,
      maxRepairs: options.maxRepairs, verify: options.verify, runner: options.runner, signal: controller.signal,
      provider: (context: Parameters<import("./workflow.ts").SolveOptions["provider"]>[0]) => new DeepSeekProvider({ ...config.provider, model: options.model ?? config.provider.model, logContext: context }),
      onProgress: (text: string) => { if (!options.json) console.error(`[解题] ${text}`); },
    } : undefined;
    if (options.command === "eval") {
      const result = await evaluateDataset(options.ref!, { ...solveOptions!, maxBatchCalls: options.maxBatchCalls, maxBatchTokens: options.maxBatchTokens });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (!options.json) console.error("[题面] 获取并校验题目…");
    const acquired = options.file
      ? { problem: await importProblem(options.file), directory: path.resolve(workspace, "problems", "local"), cached: false }
      : await fetchProblem(options.ref!, { workspace, refresh: options.refresh, signal: controller.signal });
    const { problem } = acquired;
    if (options.file) {
      acquired.directory = path.join(acquired.directory, problem.source.contentHash.slice(0, 16));
      await writeJson(path.join(acquired.directory, "problem.json"), problem);
      await writeAtomic(path.join(acquired.directory, "statement.md"), problemMarkdown(problem));
    }
    for (const warning of problem.warnings) if (!options.json) console.error(`[提示] ${warning}`);
    if (options.command === "fetch") {
      console.log(JSON.stringify({ ...acquired, directory: path.resolve(acquired.directory) }, null, 2));
      return;
    }
    const result = await solveProblem(problem, solveOptions!);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`\n已生成：${problem.title}\n题解：${path.join(result.directory, "solution.md")}\n代码：${path.join(result.directory, "main.cpp")}\n运行记录：${result.runId}\n验证：${result.validation}${result.report?.reason ? `（${result.report.reason}）` : ""}`);
    if (["compile_error", "runtime_error", "time_limit", "output_limit", "memory_limit", "wrong_answer"].includes(result.validation)) process.exitCode = 2;
  } catch (error) {
    if (options.json) console.log(JSON.stringify({ status: "error", error: errorMessage(error) }));
    throw error;
  } finally { process.off("SIGINT", interrupt); }
}
