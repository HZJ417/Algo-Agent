import { spawn } from "node:child_process";
import path from "node:path";
import type { ProcessResult } from "./types.ts";

export function cleanEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "COMSPEC", "PATHEXT"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.LANG = "C.UTF-8";
  return env;
}

export function runProcess(command: string, args: string[], options: {
  cwd?: string; input?: string; timeoutMs: number; outputLimitBytes: number; signal?: AbortSignal;
}): Promise<ProcessResult> {
  const started = Date.now();
  const result: ProcessResult = { command, args, status: "finished", exitCode: null, signal: null, stdout: "", stderr: "", durationMs: 0 };
  if (options.signal?.aborted) return Promise.resolve({ ...result, status: "cancelled" });
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd: options.cwd, shell: false, windowsHide: true,
      detached: process.platform !== "win32", env: cleanEnvironment(), stdio: ["pipe", "pipe", "pipe"] });
    let size = 0, settled = false;
    const out: Buffer[] = [], err: Buffer[] = [];
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); if (fallback) clearTimeout(fallback);
      options.signal?.removeEventListener("abort", aborted);
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      result.stdout = Buffer.concat(out).toString("utf8"); result.stderr = Buffer.concat(err).toString("utf8");
      result.durationMs = Date.now() - started;
      resolve(result);
    };
    const kill = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn(path.join(process.env.SystemRoot ?? "C:/Windows", "System32/taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", env: cleanEnvironment() });
        killer.on("error", () => child.kill("SIGKILL"));
      } else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
    };
    const stop = (status: ProcessResult["status"]) => {
      if (result.status !== "finished" || settled) return;
      result.status = status; kill();
      fallback = setTimeout(finish, 2000);
    };
    const aborted = () => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    options.signal?.addEventListener("abort", aborted, { once: true });
    if (options.signal?.aborted) aborted();
    const collect = (target: Buffer[], chunk: Buffer) => {
      const remaining = Math.max(0, options.outputLimitBytes - size);
      target.push(chunk.subarray(0, remaining)); size += chunk.length;
      if (size > options.outputLimitBytes) stop("output_limit");
    };
    child.stdout.on("data", chunk => collect(out, chunk)); child.stderr.on("data", chunk => collect(err, chunk));
    child.stdin.on("error", () => { /* Early program exit may close stdin. */ });
    child.on("error", error => { result.status = "spawn_error"; result.error = error.message; finish(); });
    child.on("close", (code, signal) => { result.exitCode = code; result.signal = signal; if (process.platform !== "win32") kill(); finish(); });
    child.stdin.end(options.input ?? "");
  });
}
