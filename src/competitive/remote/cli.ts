import { loadWorkspaceConfig } from "../../config.ts";
import { BrowserGateway } from "./browser-gateway.ts";
import { SubmissionService } from "./service.ts";
import { remoteOJ, validateAlias } from "./types.ts";
import type { RemoteOptions, Submission } from "./types.ts";

export const remoteCommands = ["account", "prepare", "submit", "status", "watch", "attach"];
export const remoteHelp = `个人账号远程评测（无需 DeepSeek Key）：
  .\\start.cmd account login luogu [--account personal]
  .\\start.cmd account status luogu
  .\\start.cmd account list
  .\\start.cmd account logout luogu
  .\\start.cmd prepare P1001 --file .\\main.cpp
  .\\start.cmd submit P1001 .\\main.cpp
  .\\start.cmd submit --run <run-id> --watch
  .\\start.cmd submit --prepared <local-id> [--watch]
  .\\start.cmd status <local-id>
  .\\start.cmd watch <local-id> [--timeout 180]
  .\\start.cmd attach <local-id> --submission <原站记录编号>
--language cpp17 默认匹配唯一 C++17；歧义时使用页面完整语言名或 ID。
支持 luogu、atcoder、codeforces；网页登录/验证码由用户在浏览器完成。
submit 只发送一次；超时结果不明时先核查原站，不自动重交。
submit <题号> <文件名> 默认提交并查询评测；路径含空格时加引号。
可在交互聊天中使用 /account、/submit、/status、/watch 等同名命令。`;

export function parseRemoteArgs(args: string[]) {
  const command = args[0];
  if (!command || !remoteCommands.includes(command)) throw new Error("远程命令无效");
  const positional: string[] = [], values: Record<string, string> = {};
  let watch = false, json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--watch") { watch = true; continue; }
    if (arg === "--json") { json = true; continue; }
    if (["--file", "--run", "--account", "--language", "--prepared", "--timeout", "--submission"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--") || values[arg]) throw new Error(`${arg} 缺少值或重复提供`);
      values[arg] = value; continue;
    }
    if (arg.startsWith("-")) throw new Error(`不支持的参数：${arg}`);
    positional.push(arg);
  }
  const allowed: Record<string, string[]> = {
    account: ["--account"], prepare: ["--file", "--run", "--account", "--language"],
    submit: ["--file", "--run", "--account", "--language", "--prepared", "--timeout"],
    status: [], watch: ["--timeout"], attach: ["--submission"],
  };
  for (const key of Object.keys(values)) if (!allowed[command]!.includes(key)) throw new Error(`${command} 不支持 ${key}`);
  if (watch && command !== "submit") throw new Error("只有 submit 支持 --watch；持续查询请使用 watch 命令");
  const alias = validateAlias(values["--account"] ?? "personal"), timeoutSeconds = Number(values["--timeout"] ?? 180);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) throw new Error("--timeout 必须为 1～3600 秒");
  if (command === "account") {
    const [action, name] = positional;
    if (!action || !["login", "status", "logout", "list", "unlock"].includes(action) || positional.length > 2 || (action === "list" ? Boolean(name) : !name)) throw new Error("用法：account login|status|logout|unlock <oj>，或 account list");
    return { command, action, oj: name ? remoteOJ(name) : undefined, alias, values, positional, watch, json, timeoutMs: timeoutSeconds * 1000 };
  }
  if (["status", "watch", "attach"].includes(command) && positional.length !== 1) throw new Error(`${command} 需要一个本地提交 ID`);
  if (command === "attach" && !/^\d+$/.test(values["--submission"] ?? "")) throw new Error("attach 需要 --submission 数字编号");
  if (["prepare", "submit"].includes(command)) {
    if (command === "submit" && positional.length === 2) {
      if (values["--file"] || values["--run"] || values["--prepared"]) throw new Error("用法：submit <题号> <文件名>，不能同时指定其他源码来源");
      values["--file"] = positional.pop()!;
      watch = true;
    }
    if (positional.length > 1) throw new Error("每次只支持一道题");
    if (values["--prepared"]) {
      if (positional.length || Object.keys(values).some(k => !["--prepared", "--timeout"].includes(k))) throw new Error("--prepared 只能与 --watch、--timeout、--json 配合");
    } else {
      if (Boolean(values["--file"]) === Boolean(values["--run"])) throw new Error(command === "submit" ? "用法：submit <题号> <文件名>；已有运行可使用 submit --run <run-id>" : "请指定 --file 或 --run，二者只能选择一个");
      if (values["--file"] && !positional[0]) throw new Error("本地 cpp 提交需要指定官方题号");
    }
  }
  return { command, action: undefined, oj: undefined, alias, values, positional, watch, json, timeoutMs: timeoutSeconds * 1000 };
}

// Quoted Windows paths in slash commands; backslashes are preserved literally.
export function splitCommand(text: string): string[] {
  const result: string[] = []; let current = "", quote = "";
  for (const character of text) {
    if (quote) { if (character === quote) quote = ""; else current += character; }
    else if (character === '"' || character === "'") quote = character;
    else if (/\s/.test(character)) { if (current) { result.push(current); current = ""; } }
    else current += character;
  }
  if (quote) throw new Error("命令引号未闭合");
  if (current) result.push(current);
  return result;
}

export function requestsSubmission(text: string): boolean {
  const imperative = /(?:^|[，。；！!\n])\s*(?:(?:请|帮我|给我|麻烦|现在|直接|立即|再|然后|并|同时)\s*)*(?:把.{0,120}提交|将.{0,120}提交|提交)/.test(text)
    || /^\s*(?:(?:please|can you|could you)\s+)?submit\b/i.test(text);
  return imperative && !/不要.{0,12}提交|不(?:需要|用|必|再|实际|自动)?提交|(?:先别|暂不|无需|无须|禁止).{0,12}提交|只.{0,8}准备|准备.{0,16}提交|如何|怎么|为什么|调研|方案|\b(?:don't|do not|never|no need to|without|how|why|prepare)\b/i.test(text);
}

export function printSubmission(saved: Submission, json = false) {
  if (json) { console.log(JSON.stringify(saved, null, 2)); return; }
  console.log(`本地提交：${saved.localId}\n账号：${saved.account.oj}/${saved.account.handle} (${saved.account.alias})\n题目：${saved.problem.key}\n语言：${saved.language?.name ?? saved.languageRequested}\n源码 SHA256：${saved.sourceHash}\n状态：${saved.state}${saved.result ? ` / ${saved.result.rawVerdict}${saved.result.testset ? ` (${saved.result.testset})` : ""}` : ""}`);
  if (saved.recordUrl) console.log(`原站记录：${saved.recordUrl}`);
  if (saved.result?.score !== undefined) console.log(`得分：${saved.result.score}${saved.result.maxScore !== undefined ? `/${saved.result.maxScore}` : ""}`);
  if (saved.reason) console.log(saved.reason);
  if (saved.queryError) console.log(`查询：${saved.queryError}`);
  if (saved.state === "prepared") console.log(`发送这份快照：/submit --prepared ${saved.localId} --watch`);
}

export async function runRemote(args: string[], options: RemoteOptions & { workspace?: string } = {}): Promise<void> {
  const parsed = parseRemoteArgs(args), workspace = options.workspace ?? loadWorkspaceConfig().workspace;
  const gateway = new BrowserGateway(workspace), service = new SubmissionService(workspace, gateway);
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const remoteOptions = { signal, onProgress: options.onProgress ?? ((text: string) => { if (!parsed.json) console.error(`[OJ] ${text}`); }) };
  try {
    if (parsed.command === "account") {
      if (parsed.action === "list") { console.log(JSON.stringify({ accounts: await gateway.vault.list(), note: "已保存绑定；实时检查请使用 account status <oj>" }, null, 2)); return; }
      const oj = parsed.oj!;
      if (parsed.action === "logout") { await gateway.logout(oj, parsed.alias); console.log(JSON.stringify({ status: "removed", oj, alias: parsed.alias })); return; }
      if (parsed.action === "unlock") {
        const credential = await gateway.vault.load(oj, parsed.alias);
        if (!credential) throw new Error("尚未绑定该账号");
        await service.unlock(credential.account); console.log("已检查并清除退出进程留下的提交锁；未重交源码"); return;
      }
      const account = parsed.action === "login" ? await gateway.login(oj, parsed.alias, remoteOptions) : await gateway.check(oj, parsed.alias, remoteOptions);
      console.log(JSON.stringify({ status: "ready", account }, null, 2)); return;
    }
    let saved: Submission;
    if (["prepare", "submit"].includes(parsed.command)) {
      const id = parsed.values["--prepared"];
      saved = id ? await service.load(id) : await service.prepare({ ref: parsed.positional[0], file: parsed.values["--file"], runId: parsed.values["--run"], alias: parsed.alias, language: parsed.values["--language"] }, remoteOptions);
      if (parsed.command === "submit") {
        remoteOptions.onProgress?.(`本地提交 ${saved.localId}；中止等待后可用 status ${saved.localId} 恢复查询`);
        saved = await service.submit(saved.localId, remoteOptions);
        if (parsed.watch && saved.submissionId) saved = await service.watch(saved.localId, { ...remoteOptions, timeoutMs: parsed.timeoutMs });
      }
    } else if (parsed.command === "attach") saved = await service.attach(parsed.positional[0]!, parsed.values["--submission"]!, remoteOptions);
    else if (parsed.command === "watch") saved = await service.watch(parsed.positional[0]!, { ...remoteOptions, timeoutMs: parsed.timeoutMs });
    else saved = await service.status(parsed.positional[0]!, remoteOptions);
    printSubmission(saved, parsed.json);
    if (["unknown", "rejected", "needs_login", "needs_verification"].includes(saved.state) || saved.queryError) process.exitCode = 2;
  } finally { process.off("SIGINT", abort); }
}
