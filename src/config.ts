export interface DeepSeekConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  thinking: "enabled" | "disabled";
  reasoningEffort: "low" | "high" | "max";
  maxTokens: number;
  timeoutMs: number;
  /** Defaults to logs/llm. null disables logging for isolated SDK tests. */
  logDir?: string | null;
  logContext?: { runId: string; problemKey: string; stage: string; attempt: number };
}

export function loadWorkspaceConfig(env: NodeJS.ProcessEnv = process.env) {
  return { workspace: env.AGENT_WORKSPACE?.trim() || ".agent-workspace" };
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} 必须是正整数`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) throw new Error("请在 .env 或环境变量中设置 DEEPSEEK_API_KEY（参见 .env.example）");
  const thinking = env.DEEPSEEK_THINKING ?? "disabled";
  if (thinking !== "enabled" && thinking !== "disabled") throw new Error("DEEPSEEK_THINKING 必须是 enabled 或 disabled");
  const reasoningEffort = env.DEEPSEEK_REASONING_EFFORT ?? "high";
  if (!["low", "high", "max"].includes(reasoningEffort)) throw new Error("DEEPSEEK_REASONING_EFFORT 必须是 low、high 或 max");
  const provider: DeepSeekConfig = {
    apiKey,
    baseURL: env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com",
    model: env.DEEPSEEK_MODEL ?? "deepseek-flash",
    thinking,
    reasoningEffort: reasoningEffort as DeepSeekConfig["reasoningEffort"],
    maxTokens: positiveInteger(env.DEEPSEEK_MAX_TOKENS, 4096, "DEEPSEEK_MAX_TOKENS"),
    timeoutMs: positiveInteger(env.DEEPSEEK_TIMEOUT_MS, 120000, "DEEPSEEK_TIMEOUT_MS"),
    logDir: env.AGENT_LOG_DIR?.trim() || "logs/llm",
  };
  return {
    provider,
    maxTurns: positiveInteger(env.AGENT_MAX_TURNS, 10, "AGENT_MAX_TURNS"),
    workspace: env.AGENT_WORKSPACE ?? ".agent-workspace",
  };
}
