import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runProcess } from "./process.ts";
import { checkOutput } from "./checker.ts";
import { writeJson, writeAtomic } from "../artifact-store.ts";
import { problemSchema } from "../types.ts";
import type { Problem } from "../types.ts";
import type { ProcessResult, RunnerOptions, ValidationReport, ValidationStatus } from "./types.ts";

export async function probeRunners(options: RunnerOptions = {}) {
  const compiler = await runProcess(options.compiler ?? process.env.AGENT_CPP_COMPILER ?? "g++", ["--version"], { timeoutMs: 5000, outputLimitBytes: 8000 });
  const dockerCommand = options.docker ?? "docker";
  const docker = await runProcess(dockerCommand, ["info", "--format", "{{.OSType}}"], { timeoutMs: 5000, outputLimitBytes: 8000 });
  const image = options.image ?? process.env.AGENT_DOCKER_IMAGE ?? "gcc:14";
  const imageInfo = docker.exitCode === 0 ? await runProcess(dockerCommand, ["image", "inspect", "--format", "{{.Id}}", image], { timeoutMs: 5000, outputLimitBytes: 8000 }) : undefined;
  return { native: { available: compiler.exitCode === 0, version: compiler.stdout.split(/\r?\n/)[0] ?? "", error: compiler.error },
    docker: { available: docker.exitCode === 0 && docker.stdout.trim() === "linux", image, imageAvailable: imageInfo?.exitCode === 0, imageId: imageInfo?.stdout.trim(), error: docker.error ?? docker.stderr.trim() } };
}

export function containerArgs(directory: string, name: string, image: string, memoryMb: number, writable: boolean): string[] {
  return ["run", "--pull=never", "--name", name, "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pids-limit=32", "--cpus=1", `--memory=${memoryMb}m`, `--memory-swap=${memoryMb}m`,
    "--ulimit", "fsize=16777216:16777216", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m", "--user", "65534:65534",
    "--mount", `type=bind,source=${directory},target=/work${writable ? "" : ",readonly"}`, "--workdir=/work", "-i", image];
}

export async function validateSolution(code: string, problem: Problem, directory: string, options: RunnerOptions = {}): Promise<ValidationReport> {
  const executeOnly = options.executionInput !== undefined;
  if (executeOnly && Buffer.byteLength(options.executionInput!) > 2_000_000) throw new Error("标准输入超过 2MB 上限");
  const samples = executeOnly ? [{ input: options.executionInput!, output: "" }] : problem.samples;
  const mode = options.mode ?? "auto";
  const limits = { timeLimitMs: options.timeLimitMs ?? problem.timeLimitMs ?? 2000, compileTimeoutMs: options.compileTimeoutMs ?? 30000,
    memoryMb: options.memoryMb ?? 512, outputLimitBytes: options.outputLimitBytes ?? 1_000_000 };
  for (const [key, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} 必须是正整数`);
  if (limits.memoryMb > 8192 || limits.outputLimitBytes > 16_000_000) throw new Error("runner 内存/输出配置超出允许范围");
  const checker = options.checker ?? { mode: problem.checker === "tokens" ? "tokens" : "exact" };
  const report: ValidationReport = { status: "not_run", runner: mode, isolation: "none", codeHash: createHash("sha256").update(code).digest("hex"),
    problemHash: problem.source.contentHash, checker, limits, warnings: [], samples: [], createdAt: new Date().toISOString() };
  if (executeOnly) { report.executionInput = options.executionInput; report.warnings.push("本次仅编译运行并记录输出，未与标准答案比较，不代表答案正确或 AC"); }
  const save = async () => {
    await writeJson(path.join(directory, "validation.json"), report);
    if (report.compile) await writeAtomic(path.join(directory, "compile.log"), `${report.compile.stdout}\n${report.compile.stderr}\n${report.compile.error ?? ""}`);
    return report;
  };
  if (options.signal?.aborted) { report.status = "cancelled"; return save(); }
  if (problem.kind !== "standard" || (!executeOnly && problem.checker === "special")) { report.status = "unsupported"; report.reason = "交互题、输出答案题或 special judge 需要专用 runner/checker"; return save(); }
  if (!samples.length) { report.reason = "没有样例，不将空测试集标记为通过；可使用 run 命令提供输入单独运行"; return save(); }
  if (!executeOnly && problem.checker === "float" && checker.mode !== "float") { report.status = "unsupported"; report.reason = "浮点题需要显式 --checker float 及容差"; return save(); }
  if (!executeOnly) { try { checkOutput("", "", checker); } catch (error) { report.status = "unsupported"; report.reason = String(error); return save(); } }
  if (problem.checker === "unknown") report.warnings.push("原题比较器未知，本报告仅采用所选本地样例比较器，不代表 OJ 评测");
  const probes = await probeRunners(options);
  const useDocker = mode !== "native";
  if (useDocker && (!probes.docker.available || !probes.docker.imageAvailable)) {
    report.reason = `Docker Linux 引擎或镜像不可用；请安装/启动 Docker 并 docker pull ${probes.docker.image}，或显式 --runner native 使用本机开发模式`;
    return save();
  }
  if (!useDocker && !probes.native.available) { report.status = "infrastructure_error"; report.reason = "C++ 编译器不可用"; return save(); }
  report.runner = useDocker ? "docker" : "native";
  report.isolation = useDocker ? "container" : "none";
  report.imageId = useDocker ? probes.docker.imageId : undefined;
  report.compilerVersion = useDocker ? probes.docker.image : probes.native.version;
  if (!useDocker) report.warnings.push("本机开发模式没有文件、网络、内存或进程数隔离；只对时间/输出和父进程环境变量做限制");
  const work = await mkdtemp(path.join(os.tmpdir(), "oj-runner-"));
  const { chmod } = await import("node:fs/promises");
  await chmod(work, 0o777);
  const execute = async (args: string[], compile: boolean, input = ""): Promise<ProcessResult> => {
    if (!useDocker) return runProcess(compile ? options.compiler ?? process.env.AGENT_CPP_COMPILER ?? "g++" : path.join(work, "main.exe"), args, {
      cwd: work, input, timeoutMs: compile ? limits.compileTimeoutMs : limits.timeLimitMs, outputLimitBytes: limits.outputLimitBytes, signal: options.signal,
    });
    const name = `mini-oj-${randomUUID()}`;
    try {
      const result = await runProcess(options.docker ?? "docker", [...containerArgs(work, name, probes.docker.image, compile ? Math.max(512, limits.memoryMb) : limits.memoryMb, compile), ...args], {
        cwd: work, input, timeoutMs: compile ? limits.compileTimeoutMs : limits.timeLimitMs + 1500, outputLimitBytes: limits.outputLimitBytes, signal: options.signal,
      });
      if (result.status === "finished" && result.exitCode !== 0) {
        const state = await runProcess(options.docker ?? "docker", ["inspect", "--format", "{{.State.OOMKilled}}", name], { timeoutMs: 3000, outputLimitBytes: 1000 });
        result.oomKilled = state.stdout.trim() === "true";
      }
      return result;
    } finally {
      // Always remove by generated container name; killing only the Docker CLI leaves containers alive.
      await runProcess(options.docker ?? "docker", ["rm", "-f", name], { timeoutMs: 5000, outputLimitBytes: 8000 });
    }
  };
  const processStatus = (p: ProcessResult, compile = false): ValidationStatus =>
    p.status === "cancelled" ? "cancelled" : p.status === "timeout" ? "time_limit" : p.status === "output_limit" ? "output_limit" : p.oomKilled ? "memory_limit" :
      p.status === "spawn_error" || (useDocker && p.exitCode === 125) ? "infrastructure_error" : compile ? "compile_error" : "runtime_error";
  try {
    await writeFile(path.join(work, "main.cpp"), code, { mode: 0o644 });
    report.compile = await execute([...(useDocker ? ["g++"] : []), "main.cpp", "-std=c++17", "-O2", "-pipe", "-o", "main.exe"], true);
    if (report.compile.status !== "finished" || report.compile.exitCode !== 0) { report.status = processStatus(report.compile, true); return await save(); }
    for (let index = 0; index < samples.length; index++) {
      const sample = samples[index]!;
      const p = await execute(useDocker ? ["/work/main.exe"] : [], false, sample.input);
      let status: ValidationStatus, difference: string | undefined;
      if (p.status !== "finished" || p.exitCode !== 0) status = processStatus(p);
      else if (executeOnly) status = "executed_unverified";
      else if (options.captureOutputs) status = "reference_executed";
      else { const result = checkOutput(p.stdout, sample.output, checker); status = result.passed ? "sample_passed" : "wrong_answer"; difference = result.difference; }
      report.samples.push({ index: index + 1, status, expected: sample.output, process: p, difference });
      if (!["sample_passed", "reference_executed", "executed_unverified"].includes(status)) { report.status = status; return await save(); }
    }
    report.status = executeOnly ? "executed_unverified" : options.captureOutputs ? "reference_executed" : "sample_passed";
    return await save();
  } catch (error) {
    report.status = options.signal?.aborted ? "cancelled" : "infrastructure_error";
    report.reason = error instanceof Error ? error.message : String(error);
    return await save();
  } finally { await rm(work, { recursive: true, force: true }); }
}

export async function testRun(workspace: string, runId: string, options: RunnerOptions = {}) {
  if (!/^[a-z0-9_-]+$/i.test(runId)) throw new Error("run-id 无效");
  const directory = path.resolve(workspace, "runs", runId);
  const problem = problemSchema.parse(JSON.parse(await readFile(path.join(directory, "problem.json"), "utf8")));
  const code = await readFile(path.join(directory, "main.cpp"), "utf8");
  const reportsDirectory = path.join(directory, "tests", `${Date.now()}-${randomUUID()}`);
  const noInput = !problem.samples.length && /本题无输入|无需输入|无输入/.test(problem.inputMarkdown);
  return { runId, directory: reportsDirectory, report: await validateSolution(code, problem, reportsDirectory,
    noInput ? { ...options, executionInput: options.executionInput ?? "" } : options) };
}

export async function runSavedSolution(workspace: string, runId: string, input: string | undefined, options: RunnerOptions = {}) {
  if (!/^[a-z0-9_-]+$/i.test(runId)) throw new Error("run-id 无效");
  const directory = path.resolve(workspace, "runs", runId);
  const problem = problemSchema.parse(JSON.parse(await readFile(path.join(directory, "problem.json"), "utf8")));
  if (input === undefined && !/本题无输入|无需输入|无输入/.test(problem.inputMarkdown)) throw new Error("这道题需要输入，请指定 --input-file 或在交互中提供 stdin 内容；样例验证请使用 test");
  const code = await readFile(path.join(directory, "main.cpp"), "utf8");
  const reportDirectory = path.join(directory, "executions", `${Date.now()}-${randomUUID()}`);
  const report = await validateSolution(code, problem, reportDirectory, { ...options, executionInput: input ?? "" });
  return { runId, directory: reportDirectory, report, stdout: report.samples[0]?.process.stdout ?? "", stderr: report.samples[0]?.process.stderr ?? "" };
}
