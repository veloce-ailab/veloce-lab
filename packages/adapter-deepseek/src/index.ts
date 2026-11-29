import { Context } from "yumeri";
import type {
  AdapterDefinition,
  AdapterInput,
  AdapterRegistry,
} from "@velocelab/adapters";
import { anthropicChatMessages, openAIChatMessages, openAIChatTools } from "@velocelab/adapters";
export const depend = ["adapters"];
export const provide: string[] = [];
function build(input: AdapterInput) {
  const anthropic = input.model.toLowerCase().includes("claude");
  const payload: Record<string, unknown> = {
    model: input.model,
    messages: anthropic ? anthropicChatMessages(input.messages) : openAIChatMessages(input.messages, input.system),
    ...(input.maxTokens ? { max_tokens: input.maxTokens } : {}),
    ...(input.temperature === undefined
      ? {}
      : { temperature: input.temperature }),
    ...(input.stream ? { stream: true } : {}),
    ...(() => {
      const tools = openAIChatTools(input.tools);
      return tools ? (anthropic
        ? { tools: tools.map((tool: any) => ({ name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters })) }
        : { tools, tool_choice: "auto" }) : {};
    })(),
  };
  const match = input.model.match(
    /^(.*?)-(high|medium|low|thinking|reasoner)$/,
  );
  if (match) {
    payload.model = match[1];
    payload.thinking = { type: "enabled" };
    payload.reasoning_effort =
      match[2] === "thinking" || match[2] === "reasoner" ? "medium" : match[2];
  } else if (input.reasoningEffort?.trim()) {
    payload.thinking = { type: "enabled" };
    payload.reasoning_effort = input.reasoningEffort.trim();
  }
  return {
    urlPath: anthropic
      ? "/anthropic/v1/messages"
      : "/v1/chat/completions",
    headers: {
      "Content-Type": "application/json",
      Accept: input.stream ? "text/event-stream" : "application/json",
      ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
    },
    body: payload,
  };
}
const adapter: AdapterDefinition = {
  types: ["deepseek", "deep_seek"],
  build,
  parse: (body) => {
    const value = (body ?? {}) as any;
    if (Array.isArray(value.content)) {
      const blocks = value.content;
      return {
        content: blocks.filter((part: any) => part.type === "text").map((part: any) => String(part.text ?? "")).join(""),
        toolCalls: blocks.filter((part: any) => part.type === "tool_use").map((part: any) => ({ id: String(part.id ?? ""), name: String(part.name ?? ""), arguments: JSON.stringify(part.input ?? {}) })),
        inputTokens: Number(value.usage?.input_tokens ?? 0),
        outputTokens: Number(value.usage?.output_tokens ?? 0),
        finishReason: blocks.some((part: any) => part.type === "tool_use") ? "tool_use" : "stop",
      };
    }
    const choice = value.choices?.[0] ?? {};
    const message = choice.message ?? {};
    return {
      content: typeof message.content === "string" ? message.content : "",
      toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
      inputTokens: Number(value.usage?.prompt_tokens ?? 0),
      outputTokens: Number(value.usage?.completion_tokens ?? 0),
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "stop",
    };
  },
  async fetchBalance({ baseUrl, apiKey }) {
    const checkedAt = new Date().toISOString();
    const base = String(baseUrl ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
    if (!base || !apiKey) {
      return { supported: true, available: false, note: "缺少渠道地址或 API Key", checkedAt };
    }
    const res = await fetch(`${base}/user/balance`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { supported: true, available: false, note: `HTTP ${res.status}`, checkedAt };
    }
    const data = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<{ currency?: string; total_balance?: string | number; granted_balance?: string | number; topped_up_balance?: string | number }>;
    };
    const info = data.balance_infos?.[0];
    const balance = Number(info?.total_balance ?? 0);
    return {
      supported: true,
      available: data.is_available !== false,
      balance: Number.isFinite(balance) ? balance : 0,
      currency: String(info?.currency || "CNY"),
      checkedAt,
    };
  },
};
export function apply(ctx: Context) {
  (ctx.component.adapters as AdapterRegistry).register(adapter);
}
