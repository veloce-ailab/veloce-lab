import type { ChatMessage } from "@velocelab/adapters";
import { applyContextReplacement } from "./context-budget.js";
import { contextContentFromBlocks, readConversationRecords } from "./conversation-records.js";
import type { HarnessMessage } from "./types.js";

type HistoryMessage = Pick<ChatMessage, "role" | "toolCalls" | "toolCallId"> & { content: string };

/** Project persisted conversation state into model messages at the chat boundary. */
export function historyMessages(history: HarnessMessage[]): HistoryMessage[] {
  // Keep records until replacement has consumed the compaction checkpoint.
  const active = applyContextReplacement(history as unknown as Array<Record<string, unknown>>);
  return active.messages.flatMap((message): HistoryMessage[] => {
    const records = readConversationRecords(message.records);
    const role = ["system", "user", "assistant", "tool"].includes(String(message.role))
      ? message.role as ChatMessage["role"]
      : "user";
    const content = String(message.content ?? "");
    const base: HistoryMessage = {
      role,
      content: role === "user"
        ? contextContentFromBlocks(content, records.flatMap((record) => record.kind === "composer_block" ? [record.block] : []))
        : content,
    };
    if (role !== "assistant") return [base];

    const recordedCalls = records.flatMap((record) => record.kind === "tool_call" ? [record.tool_call] : []);
    let storedCalls: unknown = recordedCalls;
    if (!recordedCalls.length) {
      try {
        storedCalls = typeof message.tool_calls === "string" ? JSON.parse(message.tool_calls) : message.tool_calls;
      } catch {
        storedCalls = [];
      }
    }
    const completedCalls = (Array.isArray(storedCalls) ? storedCalls : []).flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const call = value as Record<string, unknown>;
      const fn = call.function && typeof call.function === "object" ? call.function as Record<string, unknown> : {};
      const id = String(call.id ?? "");
      const name = String(call.name ?? fn.name ?? "");
      // Interrupted calls have no result to replay. Never send a dangling call.
      if (!id || !name || (call.result === undefined && call.error === undefined)) return [];
      const args = call.arguments ?? fn.arguments ?? "{}";
      return [{
        id,
        name,
        arguments: typeof args === "string" ? args : JSON.stringify(args),
        result: call.result !== undefined ? String(call.result) : JSON.stringify({ error: String(call.error) }),
      }];
    });
    if (!completedCalls.length) return [base];
    return [
      { ...base, toolCalls: completedCalls.map(({ result, ...call }) => call) },
      ...completedCalls.map((call): HistoryMessage => ({ role: "tool", content: call.result, toolCallId: call.id })),
    ];
  });
}
