import type { AgentEvent, AgentTool, AssistantMessage, Message, ModelProvider, ToolDefinition } from "./types.ts";
import { errorMessage } from "./types.ts";

export interface AgentOptions {
  provider: ModelProvider;
  systemPrompt?: string;
  tools?: AgentTool[];
  maxTurns?: number;
  shouldStopAfterTools?: () => boolean;
}

export class Agent {
  private provider: ModelProvider;
  private tools = new Map<string, AgentTool>();
  private history: Message[];
  private listeners = new Set<(event: AgentEvent) => void>();
  private controller?: AbortController;
  private maxTurns: number;
  private shouldStopAfterTools?: () => boolean;

  constructor(options: AgentOptions) {
    this.provider = options.provider;
    this.shouldStopAfterTools = options.shouldStopAfterTools;
    this.maxTurns = options.maxTurns ?? 10;
    if (!Number.isSafeInteger(this.maxTurns) || this.maxTurns < 1) throw new Error("maxTurns 必须是正整数");
    this.history = [{ role: "system", content: options.systemPrompt ?? "你是一个简洁可靠的助手。需要时调用工具，以工具实际结果为准。" }];
    for (const tool of options.tools ?? []) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error(`工具名称无效：${tool.name}`);
      if (this.tools.has(tool.name)) throw new Error(`工具名称重复：${tool.name}`);
      this.tools.set(tool.name, tool);
    }
  }

  get messages(): Message[] { return structuredClone(this.history); }
  get isRunning(): boolean { return this.controller !== undefined; }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      // Observability must not break the tool-call protocol or agent state.
      try { listener(structuredClone(event)); } catch { /* listener owns its errors */ }
    }
  }

  abort(): void { this.controller?.abort(); }

  reset(): void {
    if (this.isRunning) throw new Error("运行中无法清空会话");
    this.history = this.history.slice(0, 1);
  }

  async prompt(text: string, options: { signal?: AbortSignal } = {}): Promise<AssistantMessage> {
    if (this.isRunning) throw new Error("Agent 正在运行，请等待完成或 abort()");
    if (!text.trim()) throw new Error("输入不能为空");
    const controller = new AbortController();
    this.controller = controller;
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    // Commit history only on success; a failed request never leaves dangling tool calls.
    const messages: Message[] = [...this.messages, { role: "user", content: text }];
    const definitions: ToolDefinition[] = [...this.tools.values()].map(tool => ({
      type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    this.emit({ type: "agent_start" });
    try {
      for (let turn = 1; turn <= this.maxTurns; turn++) {
        signal.throwIfAborted();
        this.emit({ type: "turn_start", turn });
        const { message, usage } = await this.provider.complete(structuredClone(messages), structuredClone(definitions), signal);
        signal.throwIfAborted();
        messages.push(message);
        this.emit({ type: "message_end", message, usage });
        if (!message.tool_calls?.length) {
          this.history = structuredClone(messages);
          return message;
        }
        for (const call of message.tool_calls) {
          signal.throwIfAborted();
          this.emit({ type: "tool_start", call });
          let content: string;
          let isError = false;
          try {
            const tool = this.tools.get(call.function.name);
            if (!tool) throw new Error(`未知工具：${call.function.name}`);
            const args = tool.parse(JSON.parse(call.function.arguments));
            const result = await tool.execute(args, { signal });
            content = JSON.stringify({ ok: true, result });
          } catch (error) {
            isError = true;
            content = JSON.stringify({ ok: false, error: errorMessage(error) });
          }
          signal.throwIfAborted();
          messages.push({ role: "tool", tool_call_id: call.id, content });
          this.emit({ type: "tool_end", call, content, isError });
        }
        if (this.shouldStopAfterTools?.()) {
          this.history = structuredClone(messages);
          return message;
        }
      }
      throw new Error(`达到最大模型调用轮数（${this.maxTurns}），请缩小任务或增大 maxTurns`);
    } catch (error) {
      this.emit({ type: "agent_error", error: errorMessage(error) });
      throw error;
    } finally {
      this.controller = undefined;
      this.emit({ type: "agent_end" });
    }
  }
}
