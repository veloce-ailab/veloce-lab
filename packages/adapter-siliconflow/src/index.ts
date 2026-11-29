import { Context } from "yumeri";
import type {
  AdapterDefinition,
  AdapterInput,
  AdapterRegistry,
} from "@velocelab/adapters";
import { openAIChatMessages } from "@velocelab/adapters";
export const depend = ["adapters"];
export const provide: string[] = [];
const adapter: AdapterDefinition = {
  types: ["siliconflow", "silicon_flow"],
  build: (input: AdapterInput) => {
    const body: Record<string, unknown> = {
      model: input.model,
      messages: openAIChatMessages(input.messages, input.system),
      ...(input.stream ? { stream: true } : {}),
    };
    if (input.media?.size) body.image_size = input.media.size;
    if (input.media?.n) body.batch_size = input.media.n;
    return {
      urlPath: "/v1/chat/completions",
      headers: {
        "Content-Type": "application/json",
        Accept: input.stream ? "text/event-stream" : "application/json",
        ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
      },
      body,
    };
  },
  parse: (body) => {
    const value = (body ?? {}) as any;
    const message = value.choices?.[0]?.message ?? {};
    return {
      content: typeof message.content === "string" ? message.content : "",
      toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
      inputTokens: Number(value.usage?.prompt_tokens ?? 0),
      outputTokens: Number(value.usage?.completion_tokens ?? 0),
      finishReason:
        typeof value.choices?.[0]?.finish_reason === "string"
          ? value.choices[0].finish_reason
          : "stop",
    };
  },
  async fetchBalance({ baseUrl, apiKey }) {
    const checkedAt = new Date().toISOString();
    const base = String(baseUrl ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
    if (!base || !apiKey) {
      return { supported: true, available: false, note: "缺少渠道地址或 API Key", checkedAt };
    }
    const res = await fetch(`${base}/v1/user/info`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { supported: true, available: false, note: `HTTP ${res.status}`, checkedAt };
    }
    const payload = (await res.json()) as { data?: { totalBalance?: string | number; balance?: string | number } };
    const balance = Number(payload?.data?.totalBalance ?? payload?.data?.balance ?? 0);
    return {
      supported: true,
      available: Number.isFinite(balance),
      balance: Number.isFinite(balance) ? balance : 0,
      currency: "CNY",
      checkedAt,
    };
  },
};
export function apply(ctx: Context) {
  (ctx.component.adapters as AdapterRegistry).register(adapter);
}
