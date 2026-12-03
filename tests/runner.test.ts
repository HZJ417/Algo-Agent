import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importProblem } from "../src/competitive/oj/index.ts";
import { validateSolution, probeRunners, containerArgs, runSavedSolution, testRun } from "../src/competitive/runner/index.ts";
import { checkOutput } from "../src/competitive/runner/checker.ts";
import { runProcess, cleanEnvironment } from "../src/competitive/runner/process.ts";

const problem = await importProblem(fileURLToPath(new URL("../examples/problems/a-plus-b.md", import.meta.url)));
const probes = await probeRunners();

test("comparators distinguish whitespace, exact values and explicit finite floating tolerances", () => {
  assert.equal(checkOutput("3\r\n", "3", { mode: "exact" }).passed, true);
  assert.equal(checkOutput("3 ", "3", { mode: "exact" }).passed, false);
  assert.equal(checkOutput("3  4\n", "3\n4", { mode: "tokens" }).passed, true);
  assert.equal(checkOutput("Yes", "YES", { mode: "tokens" }).passed, false);
  assert.equal(checkOutput("1.000001", "1.0", { mode: "float", absoluteTolerance: 0.00001 }).passed, true);
  assert.equal(checkOutput("nan", "1.0", { mode: "float", absoluteTolerance: 0.01 }).passed, false);
  assert.throws(() => checkOutput("", "", { mode: "float" }), /显式/);
});

test("processes have bounded output, timeout, cancellation and no inherited API secrets", async () => {
  const old = process.env.DEEPSEEK_API_KEY; process.env.DEEPSEEK_API_KEY = "sentinel-test-secret";
  try {
    assert.equal(cleanEnvironment().DEEPSEEK_API_KEY, undefined);
    const result = await runProcess(process.execPath, ["-e", "console.log(process.env.DEEPSEEK_API_KEY || 'unset')"], { timeoutMs: 3000, outputLimitBytes: 1000 });
    assert.equal(result.stdout.trim(), "unset");
    const timed = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 150, outputLimitBytes: 1000 });
    assert.equal(timed.status, "timeout");
    const output = await runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(100000))"], { timeoutMs: 3000, outputLimitBytes: 100 });
    assert.equal(output.status, "output_limit");
    assert.equal(Buffer.byteLength(output.stdout), 100);
    const cancelled = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 3000, outputLimitBytes: 1000, signal: AbortSignal.timeout(100) });
    assert.equal(cancelled.status, "cancelled");
  } finally { if (old === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = old; }
});

test("Docker invocation applies isolation and resource controls and mounts only the disposable work directory", () => {
  const args = containerArgs("D:/temporary-run", "test-container", "gcc:14", 256, false);
  for (const flag of ["--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=32", "--memory=256m", "--memory-swap=256m", "--pull=never"]) assert.ok(args.includes(flag));
  assert.ok(args.includes("type=bind,source=D:/temporary-run,target=/work,readonly"));
  assert.ok(!args.some(a => a.includes(".env") || a.includes("docker.sock")));
});

test("native runner uses real g++ and reports sample pass, compilation, WA, runtime, timeout and output failures", { skip: !probes.native.available, timeout: 120000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "runner-tests-"));
  try {
    const cases: Array<[string, string, string]> = [
      ["good", "#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a+b<<'\\n';}", "sample_passed"],
      ["compile", "int main(){ not valid cpp; }", "compile_error"],
      ["wa", "#include <iostream>\nint main(){std::cout<<0;}", "wrong_answer"],
      ["runtime", "int main(){return 3;}", "runtime_error"],
      ["timeout", "int main(){volatile int x=0;while(true){x=x+1;}}", "time_limit"],
      ["output", "#include <cstdio>\nint main(){while(true) puts(\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\");}", "output_limit"],
    ];
    for (const [id, code, status] of cases) {
      const result = await validateSolution(code, problem, path.join(directory, id), { mode: "native", timeLimitMs: 500, outputLimitBytes: 5000 });
      assert.equal(result.status, status, JSON.stringify(result));
      assert.equal(result.isolation, "none");
      assert.ok(result.warnings.some(w => w.includes("本机开发模式")));
      assert.equal(JSON.parse(await readFile(path.join(directory, id, "validation.json"), "utf8")).status, status);
    }
    const empty = await validateSolution("int main(){}", { ...problem, samples: [] }, path.join(directory, "empty"), { mode: "native" });
    assert.equal(empty.status, "not_run");
    const special = await validateSolution("int main(){}", { ...problem, checker: "special" }, path.join(directory, "special"), { mode: "native" });
    assert.equal(special.status, "unsupported");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("auto mode never silently falls back to native when Docker is unavailable", { skip: probes.docker.available && probes.docker.imageAvailable }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "runner-auto-"));
  try {
    const result = await validateSolution("int main(){}", problem, directory);
    assert.equal(result.status, "not_run");
    assert.equal(result.compile, undefined);
    assert.match(result.reason ?? "", /Docker/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Docker integration compiles and runs without API credentials or project mounts", { skip: !probes.docker.available || !probes.docker.imageAvailable, timeout: 90000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "docker-integration-"));
  try {
    const result = await validateSolution('#include <fstream>\n#include <cstdlib>\n#include <iostream>\nint main(){if(std::getenv("DEEPSEEK_API_KEY"))return 5;if(std::ifstream("/work/.env").good())return 6;long long a,b;std::cin>>a>>b;std::cout<<a+b;}', problem, directory, { mode: "docker" });
    assert.equal(result.status, "sample_passed", JSON.stringify(result));
    assert.equal(result.isolation, "container");
    assert.ok(result.imageId);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("saved programs run on supplied stdin or empty no-input cases without claiming judged success", { skip: !probes.native.available, timeout: 60000 }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "execute-tests-"));
  const options = { mode: "native" as const };
  try {
    const directory = path.join(workspace, "runs", "test-run");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "problem.json"), JSON.stringify(problem));
    await writeFile(path.join(directory, "main.cpp"), "#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a+b;}\n");
    await assert.rejects(runSavedSolution(workspace, "test-run", undefined, options), /需要输入/);
    const normal = await runSavedSolution(workspace, "test-run", "20 30\n", options);
    assert.equal(normal.report.status, "executed_unverified");
    assert.equal(normal.stdout.trim(), "50");
    assert.equal(normal.report.executionInput, "20 30\n");
    const noInput = { ...problem, samples: [], inputMarkdown: "本题无输入（结果填空）" };
    await writeFile(path.join(directory, "problem.json"), JSON.stringify(noInput));
    await writeFile(path.join(directory, "main.cpp"), '#include <iostream>\nint main(){std::cout<<42;std::cerr<<"diagnostic";}\n');
    const run = await runSavedSolution(workspace, "test-run", undefined, options);
    assert.equal(run.report.status, "executed_unverified");
    assert.equal(run.stdout, "42");
    assert.equal(run.stderr, "diagnostic");
    const tested = await testRun(workspace, "test-run", options);
    assert.equal(tested.report.status, "executed_unverified");
    assert.equal(tested.report.samples[0]?.process.stdout, "42");
    assert.equal(tested.report.samples[0]?.status, "executed_unverified");
    assert.equal(tested.report.executionInput, "");
    await assert.rejects(runSavedSolution(workspace, "../outside", "", options), /run-id/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
