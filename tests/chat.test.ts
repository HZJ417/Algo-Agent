import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInteractiveSession } from "../src/competitive/chat.ts";
import { loadConfig } from "../src/config.ts";
import type { ToolCall, Message } from "../src/types.ts";

const config = { ...loadConfig({ DEEPSEEK_API_KEY: "mock-key" }).provider, logDir: null };
const html = await readFile(new URL("./fixtures/oj/luogu-P1048.html", import.meta.url), "utf8");
const call = (name: string, args: unknown, id = "call1"): ToolCall => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const withCall = (tool: ToolCall) => ({ message: { role: "assistant" as const, content: null, tool_calls: [tool] } });
const result = (messages: Message[]) => {
  const last = messages.at(-1);
  assert.equal(last?.role, "tool");
  return JSON.parse(last!.content!);
};
const solution = { summary: "0/1 背包", approach: "时间倒序更新状态", correctness: "每个物品只取一次", timeComplexity: "O(TM)", spaceComplexity: "O(T)", notes: "倒序枚举", language: "cpp17",
  code: "#include <iostream>\nint main(){std::cout<<3;}" };

test("interactive natural-language question can fetch a real fixture and follow up without losing the problem", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "chat-tests-"));
  try {
    let calls = 0, fetches = 0;
    const session = await createInteractiveSession({ workspace, providerConfig: config,
      fetcher: async () => { fetches++; return new Response(html); },
      providerFactory: context => ({ async complete(messages, tools) {
        assert.equal(context.stage, "chat");
        assert.ok(tools.some(t => t.function.name === "get_problem"));
        assert.ok(tools.some(t => t.function.name === "solve_problem"));
        calls++;
        if (calls === 1) return withCall(call("get_problem", { ref: "luogu:P1048" }));
        if (calls === 2) {
          assert.equal(result(messages).result.problem.key, "luogu:P1048");
          return { message: { role: "assistant", content: "这是一道采药题。" } };
        }
        if (calls === 3) return withCall(call("get_problem", {}, "followup"));
        assert.equal(result(messages).result.problem.key, "luogu:P1048");
        return { message: { role: "assistant", content: "可以用 0/1 背包。" } };
      } }),
    });
    assert.equal((await session.agent.prompt("获取洛谷 P1048 的题面")).content, "这是一道采药题。");
    assert.equal((await session.agent.prompt("这道题可以用什么算法？")).content, "可以用 0/1 背包。");
    assert.equal(fetches, 1);
    session.reset();
    assert.equal(session.agent.messages.length, 1);
    assert.equal(session.lastRunId, undefined);
    session.setRunner("native"); assert.equal(session.runnerMode, "native");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("interactive solving calls the actual workflow, saves code, forwards user requirements and returns actual validation", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "chat-solve-"));
  try {
    const session = await createInteractiveSession({ workspace, providerConfig: config,
      fetcher: async () => new Response(html),
      providerFactory: context => ({ async complete(messages) {
        if (context.stage === "generate") {
          assert.match(messages.at(-1)?.content ?? "", /请使用一维 DP/);
          return withCall(call("submit_solution", solution, "submit1"));
        }
        if (messages.at(-1)?.role === "user") return withCall(call("solve_problem", { ref: "P1048", instructions: "请使用一维 DP", verify: false }));
        const payload = result(messages);
        assert.equal(payload.ok, true);
        assert.equal(payload.result.validation, "not_run");
        assert.equal(payload.result.solution.code, solution.code);
        return { message: { role: "assistant", content: `题解已保存：${payload.result.files.solution}` } };
      } }),
    });
    const answer = await session.agent.prompt("讲解洛谷 P1048，请使用一维 DP，不要运行");
    assert.match(answer.content ?? "", /题解已保存/);
    assert.ok(session.lastRunId);
    const directory = path.join(workspace, "runs", session.lastRunId!);
    assert.equal(await readFile(path.join(directory, "main.cpp"), "utf8"), solution.code + "\n");
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
    assert.equal(manifest.instructions, "请使用一维 DP");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("fetch failures and missing current problem are tool errors, and cancellation reaches network requests", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "chat-errors-"));
  try {
    let turn = 0;
    const session = await createInteractiveSession({ workspace, providerConfig: config,
      fetcher: async () => new Response("denied", { status: 403 }),
      providerFactory: () => ({ async complete(messages) {
        if (messages.at(-1)?.role === "user") return withCall(call("get_problem", turn++ ? { ref: "cf:4A" } : {}));
        const payload = result(messages); assert.equal(payload.ok, false);
        return { message: { role: "assistant", content: payload.error } };
      } }),
    });
    assert.match((await session.agent.prompt("当前题是什么")).content ?? "", /还没有当前题目/);
    assert.match((await session.agent.prompt("获取 cf:4A")).content ?? "", /403/);
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const cancelled = await createInteractiveSession({ workspace, providerConfig: config,
      fetcher: async (_url, init) => {
        entered();
        return new Promise((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }); });
      },
      providerFactory: () => ({ async complete() { return withCall(call("get_problem", { ref: "P1048" })); } }),
    });
    const task = cancelled.agent.prompt("获取 P1048");
    await ready;
    cancelled.agent.abort();
    await assert.rejects(task, { name: "AbortError" });
    assert.equal(cancelled.agent.isRunning, false);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
