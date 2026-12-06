/** Shared wire model for a message's ordered text, tool, and extensible operation lifecycle records. */
export interface ConversationToolCall {
  id: string;
  round?: number;
  name: string;
  server?: string;
  tool?: string;
  status: string;
  arguments?: Record<string, unknown>;
  result?: string;
  error?: string;
}

export interface ConversationOperation {
  id: string;
  /** Open operation type identifier, e.g. "reasoning", "tool_call", "context.inject", or plugin-defined types. */
  type: string;
  source: string;
  sourceId?: string;
  round?: number;
  status: string;
  title?: string;
  meta?: string[];
  input?: unknown;
  output?: unknown;
  error?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type ConversationRecord =
  | { id: string; kind: "text"; round: number; content: string }
  | { id: string; kind: "composer_block"; round: number; block: ConversationComposerBlock }
  | { id: string; kind: "tool_call"; round: number; tool_call: ConversationToolCall }
  | { id: string; kind: "operation"; round: number; operation: ConversationOperation };

export interface ConversationComposerBlock {
  id: string;
  commandId: string;
  kind: string;
  label: string;
  value: Record<string, unknown>;
  context?: string;
}

export function contextContentFromBlocks(content: string, blocks: ConversationComposerBlock[]) {
  return [content, ...blocks.map((block) => block.context?.trim() || "").filter(Boolean)].filter(Boolean).join("\n\n");
}

export function mergeConversationTools(current: ConversationToolCall[], incoming: ConversationToolCall[]) {
  const result = [...current];
  for (const call of incoming) {
    const index = result.findIndex((item) => item.id === call.id);
    if (index < 0) result.push(call);
    else {
      const previous = result[index];
      const mergedError = call.error === undefined ? previous.error : call.error;
      result[index] = {
        ...previous, ...call,
        arguments: call.arguments ? { ...previous.arguments, ...call.arguments } : previous.arguments,
        result: call.result === undefined ? previous.result : call.result,
        ...(mergedError !== undefined ? { error: mergedError } : {}),
      };
    }
  }
  return result;
}

export function mergeConversationOperations(current: ConversationOperation[], incoming: ConversationOperation[]) {
  const result = [...current];
  for (const op of incoming) {
    const index = result.findIndex((item) => item.id === op.id);
    if (index < 0) result.push(op);
    else {
      const previous = result[index];
      const merged: ConversationOperation = { ...previous, ...op };
      if (op.input === undefined && previous.input !== undefined) merged.input = previous.input;
      if (op.output === undefined && previous.output !== undefined) merged.output = previous.output;
      if (op.meta === undefined && previous.meta !== undefined) merged.meta = previous.meta;
      if (op.title === undefined && previous.title !== undefined) merged.title = previous.title;
      result[index] = merged;
    }
  }
  return result;
}

/** Project a legacy `ConversationToolCall` into the unified `ConversationOperation` shape. */
export function toolCallToOperation(call: ConversationToolCall): ConversationOperation {
  const statusMap: Record<string, string> = {
    ok: "completed",
    completed: "completed",
    error: "failed",
    failed: "failed",
    invalid_arguments: "failed",
    missing: "failed",
    cancelled: "cancelled",
    approval_required: "pending_approval",
    pending_approval: "pending_approval",
    running: "running",
    queued: "queued",
    pending: "queued",
  };
  return {
    id: call.id,
    type: "tool_call",
    source: "model",
    round: call.round ?? 1,
    status: statusMap[call.status] ?? call.status,
    input: {
      name: call.name,
      ...(call.server ? { server: call.server } : {}),
      ...(call.tool ? { tool: call.tool } : {}),
      arguments: call.arguments ?? {},
    },
    ...(call.result !== undefined ? { output: { name: call.name, result: call.result } } : {}),
    ...(call.error ? { error: call.error } : {}),
  };
}

/** Legacy fields remain projections for older clients, plugins and transcripts. */
export function conversationRecords(
  parts: Array<{ round?: number; content: string }>,
  calls: ConversationToolCall[],
  blocks: ConversationComposerBlock[] = [],
  operations: ConversationOperation[] = [],
): ConversationRecord[] {
  const roundOf = (round?: number) => typeof round === "number" && Number.isFinite(round) && round > 0 ? round : 1;
  const toolIds = new Set(calls.map((call) => call.id));
  // Avoid duplicating tool_call records when both `calls` and `operations` contain the same tool call id.
  const nonToolOps = operations.filter((op) => !(op.type === "tool_call" && toolIds.has(op.id)));
  const rounds = [...new Set([
    ...parts.map((part) => roundOf(part.round)),
    ...calls.map((call) => roundOf(call.round)),
    ...nonToolOps.map((op) => roundOf(op.round)),
    ...(blocks.length ? [1] : []),
  ])].sort((a, b) => a - b);
  return rounds.flatMap((round): ConversationRecord[] => [
    ...nonToolOps.filter((op) => roundOf(op.round) === round).map((op): ConversationRecord => ({ id: `op-${op.id}`, kind: "operation", round, operation: op })),
    ...parts.filter((part) => roundOf(part.round) === round).map((part, index): ConversationRecord => ({ id: `text-${round}-${index}`, kind: "text", round, content: part.content })),
    ...(round === 1 ? blocks.map((block): ConversationRecord => ({ id: `block-${block.id}`, kind: "composer_block", round, block })) : []),
    ...calls.filter((call) => roundOf(call.round) === round).map((call): ConversationRecord => ({ id: `tool-${call.id}`, kind: "tool_call", round, tool_call: call })),
  ]);
}

export function readConversationRecords(value: unknown): ConversationRecord[] {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is ConversationRecord => {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !Number.isFinite(item.round)) return false;
    if (item.kind === "text") return typeof item.content === "string";
    if (item.kind === "composer_block") return item.block && typeof item.block.id === "string" && typeof item.block.commandId === "string" && typeof item.block.kind === "string" && typeof item.block.label === "string" && item.block.value && typeof item.block.value === "object";
    if (item.kind === "operation") return item.operation && typeof item.operation.id === "string" && typeof item.operation.type === "string" && typeof item.operation.status === "string";
    return item.kind === "tool_call" && item.tool_call && typeof item.tool_call.id === "string" && typeof item.tool_call.name === "string" && typeof item.tool_call.status === "string";
  });
}

export function decodeList<T = any>(value: unknown): T[] {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
