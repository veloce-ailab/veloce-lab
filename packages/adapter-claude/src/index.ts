import { Context } from "yumeri";
import { AdapterInput, AdapterRegistry, anthropicChatMessages } from "@velocelab/adapters";
import type { ChatMessage } from "@velocelab/adapters";
export const depend = ["adapters"];
export const provide: string[] = [];

export function anthropicMessages(messages: ChatMessage[] | undefined) {
  return anthropicChatMessages(messages) as Array<{ role: "user" | "assistant"; content: unknown }>;
}

async function stream(response: Response, onDelta: (delta: string) => void) {
  const text = await response.text();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try {
      const value = JSON.parse(line.slice(5));
      if (value.type === "content_block_delta" && typeof value.delta?.text === "string") onDelta(value.delta.text);
    } catch {}
  }
}
export function apply(ctx: Context) {
  (ctx.component.adapters as AdapterRegistry).register({
    types: ["claude", "anthropic"],
    build: (input: AdapterInput) => ({
      urlPath: "/v1/messages",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": input.apiKey,
        Authorization: `Bearer ${input.apiKey}`,
        "anthropic-version": "2023-06-01",
      },
      body: {
        model: input.model,
        max_tokens: input.maxTokens || 1024,
        messages: anthropicMessages(input.messages),
        ...(input.system ? { system: input.system } : {}),
        ...(input.tools?.length
          ? {
              tools: input.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                input_schema: tool.parameters,
              })),
            }
          : {}),
        ...(input.temperature === undefined
          ? {}
          : { temperature: input.temperature }),
        ...(input.stream ? { stream: true } : {}),
      },
    }),
    parse: (body) => {
      const value = (body ?? {}) as any;
      const blocks = Array.isArray(value.content) ? value.content : [];
      const reasoning = blocks
        .filter((part: any) => part?.type === "thinking" && typeof part.thinking === "string")
        .map((part: any) => part.thinking)
        .join("\n")
        .trim();
      const operations = reasoning
        ? [{ type: "reasoning", source: "model", sourceId: "claude", input: { text: reasoning } }]
        : undefined;
      return {
        content: blocks
          .filter((part: any) => part?.type === "text")
          .map((part: any) => part.text ?? "")
          .join(""),
        toolCalls: blocks.filter((part: any) => part?.type === "tool_use"),
        ...(reasoning ? { reasoning } : {}),
        ...(operations ? { operations } : {}),
        inputTokens: Number(value.usage?.input_tokens ?? 0),
        outputTokens: Number(value.usage?.output_tokens ?? 0),
      };
    },
    stream,
  });
}
