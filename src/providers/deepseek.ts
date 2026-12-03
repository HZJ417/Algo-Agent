import type { DeepSeekConfig } from "../config.ts";
import type { AssistantMessage, Completion, Message, ModelProvider, ToolDefinition } from "../types.ts";
import { randomUUID } from "node:crypto";
import { CallLogger } from "../call-log.ts";
import type { CallLog } from "../call-log.ts";

function connectionError(error: unknown): Error {
  const hints: Record<string, string> = {
    ECONNRESET: "连接被重置，请检查网络或代理后重试",
    ECONNREFUSED: "连接被拒绝，请检查 API 地址或代理端口",
    ENOTFOUND: "域名解析失败，请检查 API 地址和 DNS",
    EAI_AGAIN: "DNS 暂时不可用，请稍后重试",
    ETIMEDOUT: "连接超时，请检查网络或代理",
    UND_ERR_CONNECT_TIMEOUT: "连接超时，请检查网络或代理",
    UND_ERR_SOCKET: "连接意外断开，请检查网络或代理后重试",
    CERT_HAS_EXPIRED: "TLS 证书已过期，请检查系统时间或代理证书",
    DEPTH_ZERO_SELF_SIGNED_CERT: "TLS 证书不受信任，请检查代理证书配置",
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: "无法验证 TLS 证书，请检查代理证书配置",
    SELF_SIGNED_CERT_IN_CHAIN: "TLS 证书链不受信任，请检查代理证书配置",
  };
  type NetworkError = { code?: string; cause?: NetworkError; errors?: NetworkError[] };
  const outer = error as NetworkError | null;
  const cause = outer?.cause ?? outer;
  const codes = [cause?.code, ...(cause?.errors ?? []).map(e => e.code)];
  const code = codes.find(code => code !== undefined && Object.hasOwn(hints, code));
  // Only expose recognized codes, never raw error messages that may contain credentials.
  return new Error(`DeepSeek 网络请求失败（${code ?? "NETWORK_ERROR"}）：${code ? hints[code] : "请检查网络、API 地址及代理配置"}`, { cause: error });
}

export class DeepSeekProvider implements ModelProvider {
  private config: DeepSeekConfig;
  private fetcher: typeof fetch;

  constructor(config: DeepSeekConfig, fetcher: typeof fetch = fetch) {
    const url = new URL(config.baseURL);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
      throw new Error("API 地址必须使用 HTTPS，本地测试服务可使用 HTTP");
    }
    if (url.search || url.hash || url.username || url.password) throw new Error("API base URL 不应包含查询参数或凭证");
    this.config = { ...config, baseURL: config.baseURL.replace(/\/+$/, "") };
    this.fetcher = fetcher;
  }

  async complete(messages: Message[], tools: ToolDefinition[], signal: AbortSignal): Promise<Completion> {
    const config = this.config;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]);
    const body = {
      model: config.model,
      messages,
      stream: false,
      max_tokens: config.maxTokens,
      thinking: { type: config.thinking },
      ...(config.thinking === "enabled" ? { reasoning_effort: config.reasoningEffort } : {}),
      ...(tools.length ? { tools, tool_choice: "auto" } : {}),
    };
    const started = Date.now();
    const record: CallLog = {
      schemaVersion: 1, id: randomUUID(), startedAt: new Date(started).toISOString(),
      finishedAt: null, durationMs: null, status: "pending", model: config.model,
      prompt: structuredClone(messages),
      request: { url: `${config.baseURL}/chat/completions`, body: structuredClone(body) },
      response: null, error: null,
      ...(config.logContext ? { context: config.logContext } : {}),
    };
    const logger = config.logDir === null ? null : new CallLogger(config.logDir ?? "logs/llm", record.id, record.startedAt, config.apiKey);
    // Persist before sending: even a process interruption leaves an identifiable pending call.
    if (logger) {
      try { await logger.write(record); }
      catch { throw new Error(`无法创建模型调用日志，请检查日志目录是否可写：${config.logDir ?? "logs/llm"}`); }
    }
    try {
      const completion = await this.request(body, record, requestSignal);
      record.status = "success";
      return { ...completion, callId: record.id };
    } catch (error) {
      record.status = "error";
      record.error = error instanceof Error ? { name: error.name, message: error.message } : { name: "Error", message: "模型请求失败" };
      throw error;
    } finally {
      record.finishedAt = new Date().toISOString();
      record.durationMs = Date.now() - started;
      if (logger) {
        try { await logger.write(record); }
        // The request may already have succeeded: do not turn a log failure into a retry.
        catch { console.error(`模型调用日志更新失败，初始记录位于：${logger.file}`); }
      }
    }
  }

  private async request(body: unknown, record: CallLog, requestSignal: AbortSignal): Promise<Completion> {
    const config = this.config;
    let response: Response;
    try {
      response = await this.fetcher(`${config.baseURL}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
    } catch (error) {
      if (requestSignal.aborted) throw requestSignal.reason;
      throw connectionError(error);
    }
    record.response = { httpStatus: response.status, body: null };
    let raw: string;
    try { raw = await response.text(); }
    catch (error) {
      if (requestSignal.aborted) throw requestSignal.reason;
      throw connectionError(error);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { parsed = raw; }
    record.response.body = parsed;
    if (!response.ok) {
      // Console errors omit raw bodies; the local JSON log stores a redacted copy.
      const hint = ({ 401: "API Key 认证失败，请检查 .env 或环境变量中的 DEEPSEEK_API_KEY 是否有效", 402: "账户余额不足", 429: "请求过于频繁，请稍后重试" } as Record<number, string>)[response.status];
      throw new Error(`DeepSeek HTTP ${response.status}${hint ? `：${hint}` : "，请检查配置或稍后重试"}`);
    }
    if (typeof parsed !== "object" || parsed === null) throw new Error("DeepSeek 响应不是有效的 JSON 对象");
    const data = parsed as {
      choices?: { message?: AssistantMessage; finish_reason?: string }[];
      usage?: Completion["usage"];
    };
    const choice = data.choices?.[0];
    if (!choice || !["stop", "tool_calls"].includes(choice.finish_reason ?? "")) {
      throw new Error(`DeepSeek 未正常完成响应（${choice?.finish_reason ?? "无 choices"}），可检查 max_tokens`);
    }
    const msg = choice.message;
    if (!msg || msg.role !== "assistant" || !(msg.content === null || typeof msg.content === "string") ||
      (msg.reasoning_content !== undefined && typeof msg.reasoning_content !== "string")) {
      throw new Error("DeepSeek 响应消息格式无效");
    }
    if (msg.tool_calls !== undefined) {
      if (!Array.isArray(msg.tool_calls) || msg.tool_calls.some(c =>
        !c || typeof c.id !== "string" || !c.id || c.type !== "function" ||
        typeof c.function?.name !== "string" || typeof c.function?.arguments !== "string") ||
        new Set(msg.tool_calls.map(c => c.id)).size !== msg.tool_calls.length) {
        throw new Error("DeepSeek tool_calls 格式无效");
      }
    }
    if (choice.finish_reason === "tool_calls" && !msg.tool_calls?.length) throw new Error("DeepSeek 未返回工具调用内容");
    // Keep reasoning_content intact, including assistant turns without tool calls.
    return { message: msg, usage: data.usage };
  }
}
