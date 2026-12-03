import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadConfig } from "./config.ts";
import { errorMessage } from "./types.ts";
import { competitiveHelp, runCompetitive } from "./competitive/cli.ts";
import { createInteractiveSession, interactiveHelp } from "./competitive/chat.ts";
import type { RunnerMode } from "./competitive/runner/types.ts";
import { remoteCommands, remoteHelp, runRemote, splitCommand } from "./competitive/remote/cli.ts";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log('用法：node --env-file-if-exists=.env src/cli.ts [--json] ["任务"]\n无任务时进入交互模式；/reset 清空会话，/exit 退出；Ctrl+C 中止当前任务。');
    console.log(`\n${competitiveHelp}`);
    console.log(`\n${remoteHelp}`);
    return;
  }
  if (remoteCommands.includes(args[0] ?? "")) { await runRemote(args); return; }
  if (["fetch", "solve", "doctor", "test", "run", "eval", "stress"].includes(args[0] ?? "")) {
    await runCompetitive(args);
    return;
  }
  const json = args.includes("--json");
  const prompt = args.filter(arg => arg !== "--json").join(" ");
  if (json && !prompt) throw new Error("--json 模式需要提供任务");
  const config = loadConfig();
  const runnerMode = process.env.AGENT_RUNNER ?? "auto";
  if (!["auto", "docker", "native"].includes(runnerMode)) throw new Error("AGENT_RUNNER 必须是 auto、docker 或 native");
  const session = await createInteractiveSession({
    providerConfig: config.provider, workspace: config.workspace, maxTurns: config.maxTurns,
    runnerMode: runnerMode as RunnerMode,
    onProgress: text => { if (!json) console.error(`[竞赛] ${text}`); },
  });
  const { agent } = session;
  agent.subscribe(event => {
    if (json) console.log(JSON.stringify(event));
    else if (event.type === "tool_start") console.error(`[工具] ${event.call.function.name}`);
    else if (event.type === "tool_end" && event.isError) console.error(`[工具错误] ${event.content}`);
  });
  const run = async (text: string) => {
    const message = await agent.prompt(text);
    if (!json) console.log(`\n${message.content ?? ""}\n`);
  };
  if (prompt) {
    const interrupt = () => agent.abort();
    process.on("SIGINT", interrupt);
    try { await run(prompt); } finally { process.off("SIGINT", interrupt); }
    return;
  }
  const rl = createInterface({ input: stdin, output: stdout });
  let closing = false;
  let remoteController: AbortController | undefined;
  rl.on("SIGINT", () => {
    if (remoteController) remoteController.abort();
    else if (agent.isRunning) agent.abort();
    else { closing = true; rl.close(); }
  });
  rl.on("close", () => { closing = true; agent.abort(); remoteController?.abort(); });
  console.log(`算法竞赛 Agent · ${config.provider.model} · runner=${session.runnerMode}\n${interactiveHelp}`);
  try {
    while (!closing) {
      let text: string;
      try { text = (await rl.question("你 > ")).trim(); } catch { break; }
      if (!text) continue;
      if (text === "/exit") break;
      if (text === "/reset") { session.reset(); console.log("会话已清空。"); continue; }
      if (text === "/help") { console.log(interactiveHelp); continue; }
      if (text.startsWith("/") && remoteCommands.includes(text.slice(1).split(/\s/)[0]!)) {
        remoteController = new AbortController();
        try { await runRemote(splitCommand(text.slice(1)), { workspace: config.workspace, signal: remoteController.signal }); }
        catch (error) { console.error(`错误：${errorMessage(error)}`); }
        finally { remoteController = undefined; }
        continue;
      }
      if (text === "/runner" || text.startsWith("/runner ")) {
        const mode = text.slice(7).trim();
        if (!["auto", "docker", "native"].includes(mode)) console.log("用法：/runner auto|docker|native");
        else { session.setRunner(mode as RunnerMode); console.log(`runner=${mode}${mode === "native" ? "（本机开发模式，无文件/网络/内存隔离）" : ""}`); }
        continue;
      }
      try { await run(text); } catch (error) { console.error(`错误：${errorMessage(error)}`); }
    }
  } finally { rl.close(); }
}

main().catch(error => { console.error(`错误：${errorMessage(error)}`); process.exitCode = 1; });
