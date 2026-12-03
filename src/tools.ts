import { lstat, mkdir, realpath, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineTool } from "./types.ts";
import type { AgentTool } from "./types.ts";

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("参数必须是对象");
  return input as Record<string, unknown>;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`${name} 必须是字符串`);
  return value;
}

export const calculateTool = defineTool({
  name: "calculate",
  description: "对两个有限数字进行加减乘除。",
  parameters: {
    type: "object", properties: {
      a: { type: "number" }, b: { type: "number" },
      operation: { type: "string", enum: ["add", "subtract", "multiply", "divide"] },
    }, required: ["a", "b", "operation"], additionalProperties: false,
  },
  parse(input) {
    const p = object(input);
    if (typeof p.a !== "number" || typeof p.b !== "number" || !Number.isFinite(p.a) || !Number.isFinite(p.b)) throw new Error("a 和 b 必须是有限数字");
    if (!["add", "subtract", "multiply", "divide"].includes(String(p.operation))) throw new Error("operation 无效");
    return { a: p.a, b: p.b, operation: String(p.operation) };
  },
  execute({ a, b, operation }) {
    if (operation === "divide" && b === 0) throw new Error("不能除以零");
    const value = operation === "add" ? a + b : operation === "subtract" ? a - b : operation === "multiply" ? a * b : a / b;
    if (!Number.isFinite(value)) throw new Error("计算结果超出有限数字范围");
    return value;
  },
});

export const timeTool = defineTool({
  name: "get_time", description: "获取当前 UTC 时间（ISO 8601）。",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  parse(input) { object(input); return {}; },
  execute() { return new Date().toISOString(); },
});

export async function createFileTools(workspace: string): Promise<AgentTool[]> {
  await mkdir(workspace, { recursive: true });
  const root = await realpath(workspace);
  function assertInside(target: string): void {
    const relative = path.relative(root, target);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("文件路径超出工作目录");
  }
  async function resolveFile(name: string, writing = false): Promise<string> {
    if (!name || path.isAbsolute(name) || name.includes(":")) throw new Error("请提供工作目录内的相对路径");
    const target = path.resolve(root, name);
    assertInside(target);
    // Reject symlink/junction escapes. Writing requires an existing parent directory.
    assertInside(await realpath(path.dirname(target)));
    let exists = true;
    try { await lstat(target); }
    catch (error) {
      if (!writing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      exists = false;
    }
    // An existing dangling symlink must fail realpath, never be treated as a new file.
    if (exists) assertInside(await realpath(target));
    return target;
  }
  const parameters = { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false };
  return [
    defineTool({
      name: "read_file", description: "读取工作目录内的 UTF-8 文件，最多返回 32000 个字符。",
      parameters,
      parse(input) { return { path: string(object(input).path, "path") }; },
      async execute(args, { signal }) {
        const content = await readFile(await resolveFile(args.path), { encoding: "utf8", signal });
        return { content: content.slice(0, 32000), truncated: content.length > 32000 };
      },
    }),
    defineTool({
      name: "write_file", description: "写入或覆盖工作目录内的 UTF-8 文件，父目录必须存在，内容最多 32000 个字符。",
      parameters: { ...parameters, properties: { path: { type: "string" }, content: { type: "string", maxLength: 32000 } }, required: ["path", "content"] },
      parse(input) {
        const p = object(input);
        const content = string(p.content, "content");
        if (content.length > 32000) throw new Error("内容超过 32000 字符");
        return { path: string(p.path, "path"), content };
      },
      async execute(args, { signal }) {
        await writeFile(await resolveFile(args.path, true), args.content, { encoding: "utf8", signal });
        return { path: args.path, characters: args.content.length };
      },
    }),
  ];
}
