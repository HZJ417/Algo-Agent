import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseProblemRef, fetchProblem, importProblem, solveProblem, DeepSeekProvider, loadConfig } from "../src/index.ts";
import { markdown, parseProblem } from "../src/competitive/oj/parse.ts";
import type { ModelProvider } from "../src/types.ts";
import { solutionSchema } from "../src/competitive/types.ts";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const atcoderHTML = await readFile(new URL("./fixtures/oj/atcoder-abc100-a.html", import.meta.url), "utf8");
const cfHTML = await readFile(new URL("./fixtures/oj/codeforces-structure.html", import.meta.url), "utf8");
const localFile = new URL("../examples/problems/a-plus-b.md", import.meta.url);
const solution = {
  summary: "求两个整数的和", approach: "读入 a 和 b 后相加。", correctness: "整数加法直接得到定义要求的和。",
  timeComplexity: "O(1)", spaceComplexity: "O(1)", notes: "使用 long long。", language: "cpp17",
  code: "#include <iostream>\nint main(){ long long a,b; std::cin>>a>>b; std::cout<<a+b<<'\\n'; }",
};

test("problem references support canonical URLs, numbered CF indices and explicit historical AtCoder tasks", () => {
  assert.equal(parseProblemRef("cf:123A2").key, "codeforces:123:A2");
  assert.equal(parseProblemRef("https://codeforces.com/contest/4/problem/A").key, "codeforces:4:A");
  assert.equal(parseProblemRef("atcoder:abc100_a").url, "https://atcoder.jp/contests/abc100/tasks/abc100_a?lang=en");
  assert.equal(parseProblemRef("atcoder:practice/practice_1").contestId, "practice");
  assert.equal(parseProblemRef("https://atcoder.jp/contests/abc100/tasks/abc100_a").problemId, "abc100_a");
  for (const bad of ["https://evil.example/problem/4/A", "https://user:secret@codeforces.com/problemset/problem/4/A", "cf:../A", "abc100", "https://codeforces.com/gym/100001/problem/A", "https://atcoder.jp:444/contests/a/tasks/b"]) {
    assert.throws(() => parseProblemRef(bad));
  }
});

test("real AtCoder fixture preserves English-only samples, constraints, limits, formula and explanations", () => {
  const problem = parseProblem(atcoderHTML, parseProblemRef("atcoder:abc100_a"));
  assert.equal(problem.title, "A - Happy Birthday!");
  assert.equal(problem.samples.length, 3);
  assert.deepEqual(problem.samples.map(s => [s.input, s.output]), [["5 4\n", "Yay!\n"], ["8 8\n", "Yay!\n"], ["11 4\n", ":(\n"]]);
  assert.match(problem.samples[0]?.explanation ?? "", /desired number/);
  assert.match(problem.constraintsMarkdown, /\$A\+B\$/);
  assert.equal(problem.timeLimitMs, 2000);
  assert.equal(problem.memoryLimitMb, 976);
  assert.equal(problem.assets.length, 2);
  assert.doesNotMatch(problem.statementMarkdown, /問題文/);
});

test("CF structural fixture preserves pre line breaks, tables, note and embedded constraints", () => {
  const problem = parseProblem(cfHTML, parseProblemRef("cf:4A"));
  assert.equal(problem.samples.length, 2);
  assert.equal(problem.samples[0]?.input, "1 2\n3 4");
  assert.equal(problem.samples[1]?.input, "5 6\n7 8\n");
  assert.match(problem.statementMarkdown, /<table>/);
  assert.match(problem.statementMarkdown, /negative values/);
  assert.match(problem.constraintsMarkdown, /10\^9/);
  assert.equal(problem.timeLimitMs, 1000);
  assert.equal(problem.memoryLimitMb, 64);
});

test("math rendering preserves multiple TeX formulas without duplicate visual content", () => {
  const result = markdown('<span class="katex"><span class="katex-html">duplicate</span><annotation encoding="application/x-tex">a &lt; b</annotation></span><span class="katex"><annotation encoding="application/x-tex">x_1^2</annotation></span><var>n &lt; 5</var>');
  assert.match(result, /\$a < b\$/);
  assert.match(result, /\$x_1\^2\$/);
  assert.match(result, /\$n < 5\$/);
  assert.doesNotMatch(result, /duplicate|MATHPLACEHOLDER/);
});

test("missing statements, missing constraints and unpaired samples fail explicitly", () => {
  assert.throws(() => parseProblem("<h1>Sign in</h1>", parseProblemRef("cf:4A")), /未找到题面/);
  assert.throws(() => parseProblem(atcoderHTML.replace(/<h3>Constraints<\/h3>/, "<h3>unknown</h3>"), parseProblemRef("atcoder:abc100_a")), /数据范围/);
  assert.throws(() => parseProblem(cfHTML.replace('<pre>11<br/>15</pre>', ""), parseProblemRef("cf:4A")), /未配对/);
});

test("HTTP fetch stores cache and source, cache hit avoids network and refresh explicitly fetches", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    let calls = 0;
    const fetcher: typeof fetch = async (_url, init) => {
      calls++;
      assert.equal(init?.redirect, "error");
      return new Response(atcoderHTML);
    };
    const options = { workspace, fetcher };
    const first = await fetchProblem("atcoder:abc100_a", options);
    assert.equal(first.cached, false);
    assert.equal(await readFile(path.join(first.directory, "source.html"), "utf8"), atcoderHTML);
    assert.equal((await fetchProblem("atcoder:abc100_a", options)).cached, true);
    assert.equal(calls, 1);
    await fetchProblem("atcoder:abc100_a", { ...options, refresh: true });
    assert.equal(calls, 2);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("blocked OJ responses never become fabricated statements", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    await assert.rejects(fetchProblem("cf:4A", { workspace, fetcher: async () => new Response("challenge", { status: 403 }) }), /HTTP 403/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("local import requires no API key and preserves sample order", async () => {
  const { fileURLToPath } = await import("node:url");
  const problem = await importProblem(fileURLToPath(localFile));
  assert.equal(problem.source.oj, "local");
  assert.equal(problem.samples.length, 2);
  assert.equal(problem.samples[1]?.input, "-10 5");
  assert.match(problem.constraintsMarkdown, /10\^9/);
});

test("solve uses the real Agent and provider protocol, saves matching artifacts and linked request logs", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    const { fileURLToPath } = await import("node:url");
    const problem = await importProblem(fileURLToPath(localFile));
    let calls = 0;
    const config = loadConfig({ DEEPSEEK_API_KEY: "test-key" }).provider;
    const result = await solveProblem(problem, {
      workspace, model: "test-model",
      provider: context => new DeepSeekProvider({ ...config, model: "test-model", logContext: context, logDir: path.join(workspace, "logs") }, async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        calls++;
        assert.equal(body.tools[0].function.name, "submit_solution");
        assert.ok(body.messages[0].content.includes("算法竞赛"));
        const message = calls === 1 ? {
          role: "assistant", content: null, tool_calls: [{ id: "solution1", type: "function", function: { name: "submit_solution", arguments: JSON.stringify(solution) } }],
        } : { role: "assistant", content: "已保存" };
        return Response.json({ choices: [{ finish_reason: calls === 1 ? "tool_calls" : "stop", message }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });
      }),
    });
    assert.equal(calls, 1);
    assert.equal(result.validation, "not_run");
    assert.equal(await readFile(path.join(result.directory, "main.cpp"), "utf8"), `${solution.code}\n`);
    assert.match(await readFile(path.join(result.directory, "solution.md"), "utf8"), /正确性论证/);
    const manifest = JSON.parse(await readFile(path.join(result.directory, "manifest.json"), "utf8"));
    assert.equal(manifest.status, "generated");
    assert.equal(manifest.totalTokens, 30);
    assert.equal(manifest.callIds.length, 1);
    for (const file of await readdir(path.join(workspace, "logs"))) {
      const log = JSON.parse(await readFile(path.join(workspace, "logs", file), "utf8"));
      assert.equal(log.context.runId, result.runId);
      assert.equal(log.context.problemKey, problem.key);
    }
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("invalid solution fields are schema errors and model can correct its tool arguments", async () => {
  assert.equal(solutionSchema.safeParse({ ...solution, language: "python" }).success, false);
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    const { fileURLToPath } = await import("node:url");
    const problem = await importProblem(fileURLToPath(localFile));
    let calls = 0;
    const provider: ModelProvider = { async complete(messages) {
      calls++;
      if (calls === 2) assert.equal(JSON.parse(messages.at(-1)!.content!).ok, false);
      if (calls < 3) return { message: { role: "assistant", content: null, tool_calls: [{ id: `c${calls}`, type: "function", function: {
        name: "submit_solution", arguments: JSON.stringify(calls === 1 ? { ...solution, code: "```cpp\nint main(){}\n```" } : solution),
      } }] } };
      return { message: { role: "assistant", content: "完成" } };
    } };
    const result = await solveProblem(problem, { workspace, model: "mock", provider: () => provider });
    assert.equal(result.solution.code, solution.code);
    assert.equal(calls, 2);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("no valid submission, loop budgets and unsupported kinds are not marked generated", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    const { fileURLToPath } = await import("node:url");
    const problem = await importProblem(fileURLToPath(localFile));
    await assert.rejects(solveProblem({ ...problem, kind: "interactive" }, { workspace, model: "mock", provider: () => assert.fail() }), /只支持/);
    await assert.rejects(solveProblem(problem, { workspace, model: "mock", provider: () => ({ async complete() {
      return { message: { role: "assistant", content: "I am done!" } };
    } }) }), /没有通过 submit_solution/);
    let calls = 0;
    await assert.rejects(solveProblem(problem, { workspace, model: "mock", maxCalls: 2, provider: () => ({ async complete() {
      calls++;
      return { message: { role: "assistant", content: null, tool_calls: [{ id: `bad${calls}`, type: "function", function: { name: "submit_solution", arguments: "{}" } }] } };
    } }) }), /最大模型调用轮数/);
    assert.equal(calls, 2);
    for (const run of await readdir(path.join(workspace, "runs"))) {
      const manifest = JSON.parse(await readFile(path.join(workspace, "runs", run, "manifest.json"), "utf8"));
      assert.equal(manifest.status, "error");
      assert.equal(manifest.validation, "not_run");
    }
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("token threshold prevents the next paid call and cancellation persists an error report", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    const problem = await importProblem(fileURLToPath(localFile));
    let calls = 0;
    await assert.rejects(solveProblem(problem, {
      workspace, model: "mock", maxTotalTokens: 10,
      provider: () => ({ async complete() {
        calls++;
        return { usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 }, message: { role: "assistant", content: null,
          tool_calls: [{ id: "bad", type: "function", function: { name: "submit_solution", arguments: "{}" } }],
        } };
      } }),
    }), /Token 预算/);
    assert.equal(calls, 1);
    await assert.rejects(solveProblem(problem, {
      workspace, model: "mock", signal: AbortSignal.abort(),
      provider: () => assert.fail("cancelled run must not invoke provider"),
    }));
    const runs = await readdir(path.join(workspace, "runs"));
    assert.equal(runs.length, 2);
    for (const run of runs) {
      const report = JSON.parse(await readFile(path.join(workspace, "runs", run, "report.json"), "utf8"));
      assert.equal(report.status, "error");
    }
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("CLI fetch works without API credentials and rejects unsupported or conflicting flags", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "competitive-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_WORKSPACE: workspace };
    delete env.DEEPSEEK_API_KEY;
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env, timeout: 15000 });
    const fetched = run("fetch", "--file", fileURLToPath(localFile), "--json");
    assert.equal(fetched.status, 0, fetched.stderr);
    assert.equal(JSON.parse(fetched.stdout).problem.source.oj, "local");
    const conflict = run("fetch", "cf:4A", "--file", fileURLToPath(localFile));
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /二者不能同时/);
    const unsupported = run("solve", "cf:4A", "--verify", "invalid");
    assert.notEqual(unsupported.status, 0);
    assert.match(unsupported.stderr, /不支持的参数/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
