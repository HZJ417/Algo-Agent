import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DeepSeekProvider, loadConfig } from "../src/index.ts";
import type { CallLog } from "../src/call-log.ts";

const config = loadConfig({ DEEPSEEK_API_KEY: "test-secret-key" }).provider;
const signal = new AbortController().signal;
const messages = [{ role: "system" as const, content: "测试系统提示" }, { role: "user" as const, content: "你好" }];
const responseBody = {
  model: "server-model", choices: [{ finish_reason: "stop", message: {
    role: "assistant", content: "你好！", reasoning_content: "测试思考内容",
  } }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
};

async function readLogs(directory: string): Promise<CallLog[]> {
  const files = await readdir(directory);
  assert.ok(files.every(file => file.endsWith(".json")), "no leftover temporary files");
  return Promise.all(files.map(async file => JSON.parse(await readFile(path.join(directory, file), "utf8")) as CallLog));
}

test("every model request gets its own complete JSON log, including pending state before fetch", async () => {
  const logDir = await mkdtemp(path.join(os.tmpdir(), "agent-logs-"));
  try {
    let callCount = 0;
    const provider = new DeepSeekProvider({ ...config, logDir }, async () => {
      callCount++;
      const logs = await readLogs(logDir);
      assert.equal(logs.length, callCount);
      assert.equal(logs.filter(log => log.status === "pending").length, 1);
      return Response.json(responseBody);
    });
    await provider.complete(messages, [], signal);
    await provider.complete([...messages, { role: "assistant", content: "你好！" }, { role: "user", content: "第二轮" }], [], signal);
    const logs = await readLogs(logDir);
    assert.equal(logs.length, 2);
    assert.notEqual(logs[0]?.id, logs[1]?.id);
    for (const log of logs) {
      assert.equal(log.schemaVersion, 1);
      assert.equal(log.model, config.model);
      assert.equal(log.status, "success");
      assert.equal(log.request.url, "https://api.deepseek.com/chat/completions");
      assert.deepEqual(log.prompt, (log.request.body as { messages: unknown }).messages);
      assert.deepEqual(log.response, { httpStatus: 200, body: responseBody });
      assert.equal(log.error, null);
      assert.ok(log.finishedAt);
      assert.ok(log.durationMs! >= 0);
      assert.doesNotMatch(JSON.stringify(log), /test-secret-key|Authorization/);
    }
    assert.ok(logs.some(log => JSON.stringify(log.prompt).includes("第二轮")));
  } finally { await rm(logDir, { recursive: true, force: true }); }
});

test("HTTP failures retain response details and redact echoed API keys and authentication fields", async () => {
  const logDir = await mkdtemp(path.join(os.tmpdir(), "agent-logs-"));
  try {
    const provider = new DeepSeekProvider({ ...config, logDir }, async () => Response.json({
      error: { message: "invalid test-secret-key", api_key: "another-secret", authorization: "Bearer another-secret" },
    }, { status: 401 }));
    await assert.rejects(provider.complete(messages, [], signal), /401/);
    const [log] = await readLogs(logDir);
    assert.equal(log?.status, "error");
    assert.equal(log?.response?.httpStatus, 401);
    assert.match(log?.error?.message ?? "", /401/);
    assert.match(JSON.stringify(log), /REDACTED/);
    assert.doesNotMatch(JSON.stringify(log), /test-secret-key|another-secret/);
  } finally { await rm(logDir, { recursive: true, force: true }); }
});

test("transport failures, cancellation and invalid JSON also produce completed error logs", async () => {
  for (const mode of ["network", "abort", "json"] as const) {
    const logDir = await mkdtemp(path.join(os.tmpdir(), "agent-logs-"));
    try {
      const controller = new AbortController();
      const provider = new DeepSeekProvider({ ...config, logDir }, async () => {
        if (mode === "network") throw new TypeError("fetch failed", { cause: Object.assign(new Error("test-secret-key"), { code: "ECONNRESET" }) });
        if (mode === "abort") { controller.abort(); throw controller.signal.reason; }
        return new Response("not JSON test-secret-key");
      });
      await assert.rejects(provider.complete(messages, [], controller.signal));
      const [log] = await readLogs(logDir);
      assert.equal(log?.status, "error");
      assert.ok(log?.finishedAt);
      assert.ok(log?.error?.message);
      assert.doesNotMatch(JSON.stringify(log), /test-secret-key/);
      if (mode === "json") assert.equal(log?.response?.body, "not JSON [REDACTED]");
      else assert.equal(log?.response, null);
    } finally { await rm(logDir, { recursive: true, force: true }); }
  }
});

test("an unwritable log destination fails before making an unlogged model request", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "agent-logs-"));
  try {
    const logDir = path.join(temp, "file");
    await writeFile(logDir, "not a directory");
    const provider = new DeepSeekProvider({ ...config, logDir }, async () => assert.fail("must not send"));
    await assert.rejects(provider.complete(messages, [], signal), /无法创建模型调用日志/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
