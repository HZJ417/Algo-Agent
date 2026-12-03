export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AssistantMessage {
  role: "assistant";
  content: string | null;
  reasoning_content?: string;
  tool_calls?: ToolCall[];
}

export type Message =
  | { role: "system" | "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

// Parameters describe the API schema; parse validates untrusted arguments at runtime.
export interface AgentTool<T = unknown> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  parse(input: unknown): T;
  execute(args: T, context: { signal: AbortSignal }): unknown | Promise<unknown>;
}

export interface Completion {
  callId?: string;
  message: AssistantMessage;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

export interface ModelProvider {
  complete(messages: Message[], tools: ToolDefinition[], signal: AbortSignal): Promise<Completion>;
}

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "turn_start"; turn: number }
  | { type: "message_end"; message: AssistantMessage; usage?: Completion["usage"] }
  | { type: "tool_start"; call: ToolCall }
  | { type: "tool_end"; call: ToolCall; content: string; isError: boolean }
  | { type: "agent_error"; error: string }
  | { type: "agent_end" };

export function defineTool<T>(tool: AgentTool<T>): AgentTool {
  return tool as AgentTool;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
