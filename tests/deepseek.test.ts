import { test } from "node:test";
import assert from "node:assert/strict";
import { DeepSeekProvider, loadConfig } from "../src/index.ts";
import type { Message } from "../src/index.ts";

const config = { ...loadConfig({ DEEPSEEK_API_KEY: "test-key" }).provider, logDir: null };
const signal = new AbortController().signal;
const payload = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "hello", reasoning_content: "reasoning" } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } };

test("official endpoint, auth and thinking/tool-call history round trip", async () => {
  const messages: Message[] = [
    { role: "user", content: "calculate" },
    { role: "assistant", content: null, reasoning_content: "preserve this", tool_calls: [{ id: "x", type: "function", function: { name: "calculate", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "x", content: "42" },
  ];
  const provider = new DeepSeekProvider({ ...config, baseURL: "https://api.deepseek.com/v1/", thinking: "enabled" }, async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/v1/chat/completions");
    assert.equal(init?.method, "POST");
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer test-key");
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.messages, messages);
    assert.equal(body.model, "deepseek-flash");
    assert.equal(body.stream, false);
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.tool_choice, "auto");
    assert.equal(body.tools[0].function.name, "calculate");
    return Response.json(payload);
  });
  const result = await provider.complete(messages, [{ type: "function", function: { name: "calculate", description: "test", parameters: {} } }], signal);
  assert.equal(result.message.reasoning_content, "reasoning");
  assert.equal(result.usage?.total_tokens, 3);
});

test("non-thinking requests omit reasoning effort and empty tools", async () => {
  const provider = new DeepSeekProvider(config, async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.tools, undefined);
    return Response.json(payload);
  });
  await provider.complete([], [], signal);
});

test("HTTP errors do not leak response bodies or API keys", async () => {
  const provider = new DeepSeekProvider(config, async () => new Response("test-key echoed by proxy", { status: 401 }));
  await assert.rejects(provider.complete([], [], signal), error => {
    assert.match(String(error), /401/);
    assert.doesNotMatch(String(error), /test-key/);
    return true;
  });
});

test("network errors include safe actionable cause codes without exposing credentials", async () => {
  for (const code of ["ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]) {
    const provider = new DeepSeekProvider(config, async () => {
      throw new TypeError("fetch failed test-key", { cause: Object.assign(new Error("test-key"), { code }) });
    });
    await assert.rejects(provider.complete([], [], signal), error => {
      assert.match(String(error), new RegExp(code));
      assert.doesNotMatch(String(error), /test-key/);
      return true;
    });
  }
});

test("aggregate connection errors report recognized codes and unknown errors are redacted", async () => {
  for (const cause of [new AggregateError([Object.assign(new Error("test-key"), { code: "ECONNREFUSED" })]), new Error("test-key")]) {
    const provider = new DeepSeekProvider(config, async () => { throw new TypeError("fetch failed", { cause }); });
    await assert.rejects(provider.complete([], [], signal), error => {
      assert.match(String(error), /ECONNREFUSED|NETWORK_ERROR/);
      assert.doesNotMatch(String(error), /test-key/);
      return true;
    });
  }
});

test("incomplete and malformed API responses fail explicitly", async () => {
  for (const body of [
    { choices: [] },
    { choices: [{ ...payload.choices[0], finish_reason: "length" }] },
    { choices: [{ finish_reason: "stop", message: { role: "assistant", content: 123 } }] },
    { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [] } }] },
    { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ type: "function" }] } }] },
  ]) {
    const provider = new DeepSeekProvider(config, async () => Response.json(body));
    await assert.rejects(provider.complete([], [], signal), /DeepSeek/);
  }
});

test("request timeout cancels fetch", async () => {
  const provider = new DeepSeekProvider({ ...config, timeoutMs: 20 }, async (_url, init) => {
    // The fake request holds an active handle just like a real network request.
    return new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout was not propagated")), 1000);
      init?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    });
  });
  await assert.rejects(provider.complete([], [], signal), { name: "TimeoutError" });
});

test("configuration validates secrets, numbers and thinking modes", () => {
  assert.throws(() => loadConfig({}), /DEEPSEEK_API_KEY/);
  assert.throws(() => loadConfig({ DEEPSEEK_API_KEY: "x", AGENT_MAX_TURNS: "0" }), /AGENT_MAX_TURNS/);
  assert.throws(() => loadConfig({ DEEPSEEK_API_KEY: "x", DEEPSEEK_THINKING: "yes" }), /DEEPSEEK_THINKING/);
  assert.throws(() => new DeepSeekProvider({ ...config, baseURL: "http://example.com" }), /HTTPS/);
});
