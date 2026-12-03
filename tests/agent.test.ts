import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent, calculateTool, defineTool } from "../src/index.ts";
import type { AgentEvent, AssistantMessage, ModelProvider, ToolCall } from "../src/index.ts";

const answer = (content = "完成"): AssistantMessage => ({ role: "assistant", content });
const call = (id: string, name = "calculate", args = '{"a":6,"b":7,"operation":"multiply"}'): ToolCall =>
  ({ id, type: "function", function: { name, arguments: args } });

test("multiple tools, reasoning preservation, event order and multi-turn memory", async () => {
  let requests = 0;
  const provider: ModelProvider = { async complete(messages, tools) {
    requests++;
    assert.equal(tools[0]?.function.name, "calculate");
    if (requests === 1) return { message: {
      role: "assistant", content: null, reasoning_content: "test reasoning",
      tool_calls: [call("a"), call("b", "calculate", '{"a":1,"b":2,"operation":"add"}')],
    } };
    if (requests === 2) {
      assert.equal(messages[2]?.role, "assistant");
      assert.equal((messages[2] as AssistantMessage).reasoning_content, "test reasoning");
      assert.deepEqual(messages.slice(-2), [
        { role: "tool", tool_call_id: "a", content: '{"ok":true,"result":42}' },
        { role: "tool", tool_call_id: "b", content: '{"ok":true,"result":3}' },
      ]);
    } else {
      assert.equal(messages.at(-2)?.content, "完成");
      assert.equal(messages.at(-1)?.content, "再问一次");
    }
    return { message: answer() };
  } };
  const agent = new Agent({ provider, tools: [calculateTool] });
  const events: AgentEvent["type"][] = [];
  agent.subscribe(event => events.push(event.type));
  await agent.prompt("计算");
  assert.deepEqual(events, ["agent_start", "turn_start", "message_end", "tool_start", "tool_end", "tool_start", "tool_end", "turn_start", "message_end", "agent_end"]);
  await agent.prompt("再问一次");
  agent.messages.length = 0;
  assert.equal(agent.messages.length, 8);
  agent.reset();
  assert.equal(agent.messages.length, 1);
});

for (const [label, toolCall] of [
  ["unknown tool", call("x", "missing")],
  ["invalid JSON", call("x", "calculate", "{")],
  ["invalid arguments", call("x", "calculate", '{"a":"6","b":7,"operation":"multiply"}')],
  ["execution error", call("x", "calculate", '{"a":6,"b":0,"operation":"divide"}')],
] as const) {
  test(`${label} becomes a tool result so the model can recover`, async () => {
    const provider: ModelProvider = { async complete(messages) {
      if (messages.at(-1)?.role !== "tool") return { message: { role: "assistant", content: null, tool_calls: [toolCall] } };
      assert.equal(JSON.parse(messages.at(-1)!.content!).ok, false);
      return { message: answer("已恢复") };
    } };
    const agent = new Agent({ provider, tools: [calculateTool] });
    assert.equal((await agent.prompt("测试")).content, "已恢复");
  });
}

test("maxTurns bounds loops and failed prompts leave no dangling history", async () => {
  let calls = 0;
  const provider: ModelProvider = { async complete() {
    calls++;
    return { message: { role: "assistant", content: null, tool_calls: [call(String(calls))] } };
  } };
  const agent = new Agent({ provider, tools: [calculateTool], maxTurns: 2 });
  await assert.rejects(agent.prompt("循环"), /最大模型调用轮数/);
  assert.equal(calls, 2);
  assert.equal(agent.messages.length, 1);
  assert.equal(agent.isRunning, false);
});

test("abort propagates to the provider and concurrent prompts are rejected", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const provider: ModelProvider = { async complete(_messages, _tools, signal) {
    entered();
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } };
  const agent = new Agent({ provider });
  const running = agent.prompt("等待");
  await ready;
  await assert.rejects(agent.prompt("并发"), /正在运行/);
  assert.throws(() => agent.reset(), /运行中/);
  agent.abort();
  await assert.rejects(running, { name: "AbortError" });
  assert.equal(agent.isRunning, false);
  assert.equal(agent.messages.length, 1);
});

test("already aborted signals do not invoke the provider", async () => {
  const agent = new Agent({ provider: { async complete() { assert.fail("must not call"); } } });
  await assert.rejects(agent.prompt("取消", { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("listeners cannot corrupt state or interrupt tool protocol", async () => {
  const agent = new Agent({ provider: { async complete() { return { message: answer() }; } } });
  agent.subscribe(event => {
    if (event.type === "message_end") event.message.content = "mutated";
    throw new Error("listener failure");
  });
  assert.equal((await agent.prompt("测试")).content, "完成");
  assert.equal(agent.messages.at(-1)?.content, "完成");
});

test("custom tools accept typed arguments and receive the cancellation signal", async () => {
  const tool = defineTool({
    name: "echo", description: "echo", parameters: { type: "object" },
    parse(input) { assert.equal(typeof input, "object"); return { text: "hello" }; },
    execute(args, { signal }) { assert.equal(signal.aborted, false); return args.text; },
  });
  const agent = new Agent({ tools: [tool], provider: { async complete(messages) {
    if (messages.at(-1)?.role === "tool") return { message: answer(messages.at(-1)!.content!) };
    return { message: { role: "assistant", content: null, tool_calls: [call("x", "echo", "{}")] } };
  } } });
  assert.equal((await agent.prompt("echo")).content, '{"ok":true,"result":"hello"}');
});

test("duplicate names and invalid loop limits fail early", () => {
  const provider: ModelProvider = { async complete() { return { message: answer() }; } };
  assert.throws(() => new Agent({ provider, tools: [calculateTool, calculateTool] }), /重复/);
  assert.throws(() => new Agent({ provider, maxTurns: 0 }), /正整数/);
});
