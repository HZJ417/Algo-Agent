import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserContext } from "playwright";
import { writeJson } from "../artifact-store.ts";
import { validateAlias, remoteOJ } from "./types.ts";
import type { Account, RemoteOJ } from "./types.ts";

export type BrowserState = Awaited<ReturnType<BrowserContext["storageState"]>>;
export interface Credential { account: Account; state: BrowserState; userAgent?: string }
export interface CredentialVault {
  load(oj: RemoteOJ, alias: string): Promise<Credential | undefined>;
  save(credential: Credential): Promise<void>;
  remove(oj: RemoteOJ, alias: string): Promise<void>;
  list(): Promise<Account[]>;
}

// No plaintext fallback: the user's Windows logon protects the entire exported state.
export function dpapi(value: string, decrypt = false): Promise<string> {
  if (process.platform !== "win32") throw new Error("个人账号存储当前需要 Windows DPAPI，不会明文保存凭据");
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); $b=[Convert]::FromBase64String($s); $r=[Security.Cryptography.ProtectedData]::${decrypt ? "Unprotect" : "Protect"}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`;
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.on("data", (data: Buffer) => { output += data.toString(); if (output.length > 32_000_000) child.kill(); });
    child.stderr.resume(); // PowerShell errors can contain input; never propagate them.
    child.stdin.on("error", () => {});
    child.on("error", () => { clearTimeout(timer); reject(new Error("无法启动 Windows 凭据保护进程")); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code !== 0 || !/^[a-z0-9+/=]+$/i.test(output.trim())) reject(new Error("凭据保护/解密失败，请使用原 Windows 用户重新绑定"));
      else resolve(decrypt ? Buffer.from(output.trim(), "base64").toString("utf8") : output.trim());
    });
    child.stdin.end(decrypt ? value : Buffer.from(value, "utf8").toString("base64"));
  });
}

export class WindowsCredentialVault implements CredentialVault {
  readonly root: string;
  constructor(workspace: string) {
    const scope = createHash("sha256").update(path.resolve(workspace).toLowerCase()).digest("hex").slice(0, 24);
    this.root = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData/Local"), "MiniPiAgent", "accounts", scope);
    const relative = path.relative(path.resolve(workspace), this.root);
    if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) throw new Error("凭据目录必须位于 Agent 工作目录外");
  }
  private file(oj: RemoteOJ, alias: string) { return path.join(this.root, `${remoteOJ(oj)}-${validateAlias(alias)}.json`); }
  async load(oj: RemoteOJ, alias: string): Promise<Credential | undefined> {
    let envelope: { schemaVersion: number; protectedData: string };
    try { envelope = JSON.parse(await readFile(this.file(oj, alias), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw new Error("账号文件不可读，请重新绑定"); }
    if (envelope.schemaVersion !== 1 || typeof envelope.protectedData !== "string") throw new Error("账号文件格式错误");
    let result: Credential;
    try { result = JSON.parse(await dpapi(envelope.protectedData, true)) as Credential; }
    catch { throw new Error("无法解密账号，请使用原 Windows 用户重新绑定"); }
    if (result.account?.oj !== oj || result.account.alias !== alias || !result.state?.cookies || !result.state.origins) throw new Error("账号凭据不匹配，请重新绑定");
    return result;
  }
  async save(credential: Credential): Promise<void> {
    const protectedData = await dpapi(JSON.stringify(credential));
    await mkdir(this.root, { recursive: true });
    await writeJson(this.file(credential.account.oj, credential.account.alias), { schemaVersion: 1, protectedData });
  }
  async remove(oj: RemoteOJ, alias: string) { await rm(this.file(oj, alias), { force: true }); }
  async list(): Promise<Account[]> {
    let files: string[];
    try { files = await readdir(this.root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const accounts: Account[] = [];
    for (const name of files) {
      const match = name.match(/^(luogu|atcoder|codeforces)-([a-z0-9][a-z0-9_-]{0,39})\.json$/i);
      if (match) { const saved = await this.load(remoteOJ(match[1]!), match[2]!); if (saved) accounts.push(saved.account); }
    }
    return accounts;
  }
}
