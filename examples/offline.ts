import { Agent, calculateTool } from "../src/index.ts";
import type { ModelProvider } from "../src/index.ts";

// Deterministic fake model: demonstrate the real agent/tool loop without an API key.
const provider: ModelProvider = {
  async complete(messages) {
    const last = messages.at(-1);
    if (last?.role === "tool") return { message: { role: "assistant", content: `工具执行结果：${last.content}` } };
    return { message: {
      role: "assistant", content: null,
      tool_calls: [{ id: "demo-1", type: "function", function: {
        name: "calculate", arguments: JSON.stringify({ a: 23, b: 19, operation: "multiply" }),
      } }],
    } };
  },
};
const agent = new Agent({ provider, tools: [calculateTool] });
agent.subscribe(event => console.log(JSON.stringify(event)));
await agent.prompt("请调用工具计算 23 × 19。");
