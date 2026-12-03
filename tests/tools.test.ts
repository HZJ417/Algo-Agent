import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createFileTools } from "../src/index.ts";

test("file round trip, traversal rejection and junction escape rejection", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "mini-agent-"));
  try {
    const workspace = path.join(temp, "workspace");
    const outside = path.join(temp, "outside");
    await mkdir(outside);
    const tools = await createFileTools(workspace);
    const read = tools.find(t => t.name === "read_file")!;
    const write = tools.find(t => t.name === "write_file")!;
    const ctx = { signal: new AbortController().signal };
    await write.execute(write.parse({ path: "test.txt", content: "你好 Agent" }), ctx);
    assert.deepEqual(await read.execute(read.parse({ path: "test.txt" }), ctx), { content: "你好 Agent", truncated: false });
    await assert.rejects(Promise.resolve().then(() => write.execute(write.parse({ path: "../outside/escape.txt", content: "bad" }), ctx)), /超出/);
    await symlink(outside, path.join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(Promise.resolve().then(() => write.execute(write.parse({ path: "link/escape.txt", content: "bad" }), ctx)), /超出/);
    assert.throws(() => write.parse({ path: "test.txt", content: "x".repeat(32001) }), /32000/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
