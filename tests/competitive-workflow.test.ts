import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, readdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { importProblem, fetchProblem } from "../src/competitive/oj/index.ts";
import { parseProblem } from "../src/competitive/oj/parse.ts";
import { parseProblemRef } from "../src/competitive/problem-ref.ts";
import { solveProblem } from "../src/competitive/workflow.ts";
import { evaluateDataset, evaluationMetrics } from "../src/competitive/evaluate.ts";
import { probeRunners } from "../src/competitive/runner/index.ts";
import type { Solution } from "../src/competitive/types.ts";
import type { ValidationReport } from "../src/competitive/runner/types.ts";

const file = fileURLToPath(new URL("../examples/problems/a-plus-b.md", import.meta.url));
const problem = await importProblem(file);
const solution: Solution = { summary: "整数求和", approach: "直接相加", correctness: "加法满足题意", timeComplexity: "O(1)", spaceComplexity: "O(1)", notes: "long long", language: "cpp17",
  code: "#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a+b<<'\\n';}" };
const badSolution = { ...solution, code: "#include <iostream>\nint main(){std::cout<<0;}" };
const toolMessage = (value: Solution, id: string) => ({ role: "assistant" as const, content: null, tool_calls: [{ id, type: "function" as const, function: { name: "submit_solution", arguments: JSON.stringify(value) } }] });

test("Luogu public structured pages retain exact samples, limits, formulas and requested identity", async () => {
  for (const id of ["P1001", "P1048"]) {
    const html = await readFile(new URL(`./fixtures/oj/luogu-${id}.html`, import.meta.url), "utf8");
    const ref = parseProblemRef(`luogu:${id}`);
    assert.equal(parseProblemRef(`https://www.luogu.com.cn/problem/${id}`).key, ref.key);
    const parsed = parseProblem(html, ref);
    assert.equal(parsed.source.oj, "luogu");
    assert.equal(parsed.samples.length, 1);
    assert.equal(parsed.timeLimitMs, 1000);
    assert.ok(parsed.constraintsMarkdown.length > 0);
    assert.match(parsed.inputMarkdown, /\$/);
    if (id === "P1001") assert.deepEqual(parsed.samples[0], { input: "20 30\n", output: "50\n" });
    else assert.equal(parsed.samples[0]?.output, "3");
    assert.throws(() => parseProblem(html, parseProblemRef("P999999")), /题号/);
  }
  assert.throws(() => parseProblem('<script id="lentille-context" type="application/json">{}</script>', parseProblemRef("P1001")), /未找到完整/);
});

const probes = await probeRunners();
test("real Luogu P12345 fill-in task accepts explicitly empty input and samples without inventing constraints", async () => {
  const html = await readFile(new URL("./fixtures/oj/luogu-P12345.html", import.meta.url), "utf8");
  const p = parseProblem(html, parseProblemRef("P12345"));
  assert.equal(p.title, "P12345 [蓝桥杯 2025 省 A 第二场] 双子星的讯息");
  assert.equal(p.kind, "standard");
  assert.equal(p.samples.length, 0);
  assert.match(p.inputMarkdown, /本题无输入/);
  assert.match(p.outputMarkdown, /编写一个程序输出这个整数/);
  assert.match(p.constraintsMarkdown, /20255202/);
  assert.equal(p.timeLimitMs, 1000);
  assert.equal(p.memoryLimitMb, 512);
  assert.ok(p.warnings.some(w => w.includes("结果填空题")));
  assert.ok(p.warnings.some(w => w.includes("未提供样例")));
});

test("blank input without explicit no-input semantics still fails, and malformed fields are reported", () => {
  const page = (formatI: unknown, description: unknown, formatO = "输出一个整数") =>
    `<script id="lentille-context" type="application/json">${JSON.stringify({ data: { problem: {
      pid: "P12345", name: "测试题", content: { description, formatI, formatO }, samples: [], limits: { time: [1000], memory: [524288] },
    } } })}</script>`;
  assert.throws(() => parseProblem(page("", "给定 n 个整数"), parseProblemRef("P12345")), /无法确认题面完整性/);
  assert.throws(() => parseProblem(page(123, "给定 n 个整数"), parseProblemRef("P12345")), /字段校验失败.*content.formatI/);
  assert.throws(() => parseProblem(page("", "无需输入", ""), parseProblemRef("P12345")), /字段校验失败.*content.formatO/);
  assert.match(parseProblem(page("", "无需输入，求常量的值"), parseProblemRef("P12345")).inputMarkdown, /无输入/);
});

test("solve workflow automatically executes explicit no-input tasks without fabricating samples", { skip: !probes.native.available, timeout: 30000 }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "no-input-workflow-"));
  try {
    const html = await readFile(new URL("./fixtures/oj/luogu-P12345.html", import.meta.url), "utf8");
    const p = parseProblem(html, parseProblemRef("P12345"));
    const generated = { ...solution, code: '#include <iostream>\nint main(){std::cout<<42<<"\\n";}' };
    const result = await solveProblem(p, { workspace, model: "mock", verify: "samples", runner: { mode: "native" },
      provider: () => ({ async complete() { return { message: toolMessage(generated, "answer") }; } }),
    });
    assert.equal(result.validation, "executed_unverified");
    assert.equal(result.report?.samples[0]?.process.stdout.trim(), "42");
    const snapshot = JSON.parse(await readFile(path.join(result.directory, "problem.json"), "utf8"));
    assert.deepEqual(snapshot.samples, []);
    assert.equal(result.report?.executionInput, "");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("real compile/sample feedback repairs a bad candidate and keeps matching versions and shared budgets", { skip: !probes.native.available, timeout: 60000 }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "repair-tests-"));
  try {
    const stages: string[] = [];
    const result = await solveProblem(problem, { workspace, model: "mock", verify: "samples", runner: { mode: "native" }, maxCalls: 2,
      provider: context => ({ async complete(messages) {
        stages.push(context.stage);
        if (context.stage === "repair") assert.match(messages.at(-1)?.content ?? "", /wrong_answer/);
        return { message: toolMessage(context.stage === "generate" ? badSolution : solution, String(stages.length)), usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
      } }),
    });
    assert.equal(result.validation, "sample_passed");
    assert.deepEqual(stages, ["generate", "repair"]);
    const manifest = JSON.parse(await readFile(path.join(result.directory, "manifest.json"), "utf8"));
    assert.equal(manifest.calls, 2); assert.equal(manifest.totalTokens, 40); assert.equal(manifest.finalCandidate, "002");
    assert.equal(await readFile(path.join(result.directory, "main.cpp"), "utf8"), solution.code + "\n");
    assert.equal(JSON.parse(await readFile(path.join(result.directory, "attempts/001/validation.json"), "utf8")).status, "wrong_answer");
    assert.equal(JSON.parse(await readFile(path.join(result.directory, "attempts/002/validation.json"), "utf8")).status, "sample_passed");
    assert.deepEqual(JSON.parse(await readFile(path.join(result.directory, "problem.json"), "utf8")).samples, problem.samples);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

const failedReport = (): ValidationReport => ({ status: "wrong_answer", runner: "mock", isolation: "none", codeHash: "mock", problemHash: problem.source.contentHash,
  createdAt: new Date().toISOString(), checker: { mode: "exact" }, limits: { timeLimitMs: 1, compileTimeoutMs: 1, memoryMb: 1, outputLimitBytes: 1 }, samples: [], warnings: [] });

test("repair limit stops repeated failures without claiming success", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "repair-limit-"));
  try {
    let calls = 0;
    const result = await solveProblem(problem, { workspace, model: "mock", verify: "samples", maxRepairs: 1,
      validator: async () => failedReport(), provider: () => ({ async complete() { calls++; return { message: toolMessage(badSolution, String(calls)) }; } }),
    });
    assert.equal(calls, 2); assert.equal(result.validation, "wrong_answer");
    const report = JSON.parse(await readFile(path.join(result.directory, "report.json"), "utf8"));
    assert.equal(report.status, "validation_failed");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("batch evaluation records fetch failures, zero denominators and shared call limits", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "evaluation-test-"));
  try {
    const dataset = path.join(workspace, "dataset.json");
    await writeFile(dataset, JSON.stringify({ name: "fixture", problems: [{ id: "sum", file }, { id: "missing", file: "missing.md" }] }));
    const options = { workspace, model: "mock", provider: () => ({ async complete() { return { message: toolMessage(solution, "sample"), usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }; } }) };
    const result = await evaluateDataset(dataset, options);
    assert.equal(result.report.metrics.fetchRate, 0.5);
    assert.equal(result.report.metrics.generationRate, 1);
    assert.equal(result.report.items[1]?.status, "error");
    assert.equal(result.report.metrics.calls, 1);
    assert.equal(evaluationMetrics([], 2).compileRate, null);
    const limited = await evaluateDataset(dataset, { ...options, maxBatchCalls: 1 });
    assert.equal(limited.report.items[1]?.status, "budget_skipped");
    assert.equal((await readdir(path.join(workspace, "evaluations"))).length, 2);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("all five fixed benchmark problems import with constraints and nonempty paired samples", async () => {
  const datasetFile = fileURLToPath(new URL("../examples/benchmarks/basic.json", import.meta.url));
  const data = JSON.parse(await readFile(datasetFile, "utf8"));
  assert.equal(data.problems.length, 5);
  for (const task of data.problems) {
    const p = await importProblem(path.resolve(path.dirname(datasetFile), task.file));
    assert.ok(p.samples.length > 0); assert.ok(p.constraintsMarkdown.length > 0);
  }
});

test("historical AtCoder display letters resolve through the official task list", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "task-list-tests-"));
  try {
    const html = await readFile(new URL("./fixtures/oj/atcoder-abc100-a.html", import.meta.url), "utf8");
    const urls: string[] = [];
    const result = await fetchProblem("atcoder:abc001_a", { workspace, fetcher: async url => {
      urls.push(String(url));
      if (String(url).includes("abc001_a")) return new Response("missing", { status: 404 });
      if (String(url).includes("/tasks?")) return new Response('<table><tbody><tr><td><a href="/contests/abc001/tasks/abc001_1">A</a></td></tr></tbody></table>');
      return new Response(html);
    } });
    assert.equal(urls.length, 3);
    assert.equal(result.problem.key, "atcoder:abc001:abc001_1");
    assert.match(result.directory, /abc001_1$/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("real historical AtCoder pages preserve sibling headings and constraints embedded in input", async () => {
  const html = await readFile(new URL("./fixtures/oj/atcoder-abc001-1.html", import.meta.url), "utf8");
  const p = parseProblem(html, parseProblemRef("atcoder:abc001/abc001_1"));
  assert.equal(p.samples.length, 3);
  assert.equal(p.language, "ja");
  assert.match(p.constraintsMarkdown, /2,000/);
  assert.equal(p.samples[2]?.output, "-15\n");
  assert.ok(p.warnings.some(w => w.includes("旧题")));
});
