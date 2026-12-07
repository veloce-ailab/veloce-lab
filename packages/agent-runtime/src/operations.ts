import { randomUUID } from "node:crypto";

const ERROR_TEXT_FIELDS = ["error", "error_message", "stderr", "message", "reason", "output"] as const;

function firstErrorField(record: Record<string, unknown>): string | undefined {
  for (const key of ERROR_TEXT_FIELDS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Extracts a human-readable error message from any thrown or returned value.
 */
export function formatErrorMessage(error: unknown, fallback = "Unknown error"): string {
  if (error instanceof Error) {
    const msg = error.message.trim();
    if (msg) return msg;
    if ("cause" in error && error.cause !== undefined) {
      const causeMsg = formatErrorMessage(error.cause, "");
      if (causeMsg) return causeMsg;
    }
    return error.name?.trim() || fallback;
  }
  if (typeof error === "string") {
    return error.trim() || fallback;
  }
  if (error && typeof error === "object") {
    const extracted = firstErrorField(error as Record<string, unknown>);
    if (extracted) return extracted;
    try {
      const json = JSON.stringify(error);
      if (json && json !== "{}") return json;
    } catch {
      /* ignore non-serializable objects */
    }
    return fallback;
  }
  if (error === undefined || error === null) return fallback;
  const text = String(error).trim();
  return text || fallback;
}

/**
 * Who initiated an operation. Open string union so external integrations
 * and plugins can tag custom origins without editing core types.
 */
export type OperationSource =
  | "model"
  | "system"
  | "plugin"
  | "external"
  | "user"
  | (string & {});

export type OperationStatus =
  | "queued"
  | "pending_approval"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Pure serializable snapshot of an operation's state.
 * Persisted in conversation records, streamed over SSE, and consumed by UI renderers.
 */
export interface OperationSnapshot<TInput = unknown, TOutput = unknown> {
  id: string;
  /** Open operation type identifier, e.g. "reasoning", "tool_call", "context.inject", or any plugin-defined type. */
  type: string;
  source: OperationSource;
  sourceId?: string;
  /** Concrete initiator instance ID (e.g. "main", "sub-xxx", "user:1"). */
  actorId?: string;
  /** Concrete target/receiver instance ID (e.g. "sub-xxx", "main", "tool:bash"). */
  receiverId?: string;
  /** Parent operation ID when this operation was spawned by another operation. */
  parentOperationId?: string;
  /** Open key-value attributes for timeline filtering and plugin extensions. */
  attributes?: Record<string, string | number | boolean>;
  round: number;
  status: OperationStatus;
  title?: string;
  meta?: string[];
  input?: TInput;
  output?: TOutput;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Lightweight intent used by adapters, plugins, or external callers to request
 * an operation from the execution core without importing concrete subclasses.
 */
export interface OperationIntent<TInput = unknown> {
  id?: string;
  type: string;
  source: OperationSource;
  sourceId?: string;
  actorId?: string;
  receiverId?: string;
  parentOperationId?: string;
  attributes?: Record<string, string | number | boolean>;
  title?: string;
  meta?: string[];
  input: TInput;
}

/**
 * How a settled operation feeds back into the model's next turn.
 */
export type ModelFeedback =
  | { kind: "tool_result"; toolCallId: string; name?: string; content: string }
  | { kind: "message"; role: "user" | "system" | "assistant"; content: string }
  | { kind: "none" };

export interface OperationToolDefinition {
  name: string;
  execute?: (...args: any[]) => Promise<unknown> | unknown;
}

export interface OperationContext {
  round: number;
  signal?: AbortSignal;
  userId?: number;
  sessionId?: string;
  runId?: string;
  tools?: OperationToolDefinition[];
  executeTool?: (tool: OperationToolDefinition, input: unknown) => Promise<unknown>;
  /** Emit intermediate state updates (e.g. pending_approval, streaming output, progress). */
  emitUpdate?: (patch: Partial<OperationSnapshot>) => void | Promise<void>;
  extra?: Record<string, unknown>;
}

/**
 * Abstract base class for all operations flowing through the execution core.
 *
 * Operations may be created by:
 * - model responses translated by an adapter (tool calls, reasoning, etc.)
 * - system/runtime internals (context injection, background job outputs)
 * - third-party plugins or external triggers
 */
export abstract class Operation<TInput = unknown, TOutput = unknown> {
  abstract readonly type: string;
  readonly id: string;
  readonly source: OperationSource;
  readonly sourceId?: string;
  readonly actorId?: string;
  readonly receiverId?: string;
  readonly parentOperationId?: string;
  readonly attributes?: Record<string, string | number | boolean>;
  readonly input: TInput;
  title?: string;
  meta?: string[];

  constructor(init: {
    id?: string;
    source: OperationSource;
    sourceId?: string;
    actorId?: string;
    receiverId?: string;
    parentOperationId?: string;
    attributes?: Record<string, string | number | boolean>;
    title?: string;
    meta?: string[];
    input: TInput;
  }) {
    this.id = init.id || `op-${randomUUID()}`;
    this.source = init.source;
    this.sourceId = init.sourceId;
    this.actorId = init.actorId;
    this.receiverId = init.receiverId;
    this.parentOperationId = init.parentOperationId;
    this.attributes = init.attributes ? { ...init.attributes } : undefined;
    this.title = init.title;
    this.meta = init.meta;
    this.input = init.input;
  }

  /** Execute the operation inside the runtime core. */
  abstract execute(ctx: OperationContext): Promise<TOutput>;

  /** Optional hook to derive a non-default settled status from the output. */
  resolveStatus?(_output: TOutput): OperationStatus;

  /** Optional hook to extract a concrete error description from a failed/cancelled output. */
  resolveError?(_output: TOutput): string | undefined;

  /**
   * Optional hook describing whether and how this operation's outcome should
   * be appended to the model conversation for the next round.
   */
  toModelFeedback?(_output: TOutput, _error?: string): ModelFeedback | null;

  /** Build a wire/persistence snapshot for the current lifecycle state. */
  toSnapshot(
    state: Partial<OperationSnapshot<TInput, TOutput>> & { round: number; status: OperationStatus },
  ): OperationSnapshot<TInput, TOutput> {
    const now = new Date().toISOString();
    return {
      id: this.id,
      type: this.type,
      source: this.source,
      ...(this.sourceId ? { sourceId: this.sourceId } : {}),
      ...(this.actorId ? { actorId: this.actorId } : {}),
      ...(this.receiverId ? { receiverId: this.receiverId } : {}),
      ...(this.parentOperationId ? { parentOperationId: this.parentOperationId } : {}),
      ...(this.attributes && Object.keys(this.attributes).length ? { attributes: { ...this.attributes } } : {}),
      ...(this.title ? { title: this.title } : {}),
      ...(this.meta?.length ? { meta: [...this.meta] } : {}),
      input: this.input,
      createdAt: state.createdAt ?? now,
      updatedAt: now,
      ...state,
    };
  }
}

/**
 * Plugin-registrable definition for a decoupled operation type.
 */
export interface OperationTypeDefinition<TInput = unknown, TOutput = unknown> {
  /** Primary operation type string (e.g. "tool_call", "reasoning", "my-plugin.action"). */
  type: string;
  /** Optional predicate for matching dynamic or namespaced types (e.g. "tool.*"). */
  match?: (intent: OperationIntent) => boolean;
  description?: string;
  create(intent: OperationIntent<TInput>): Operation<TInput, TOutput>;
}

export interface OperationRegistry {
  register<TInput = unknown, TOutput = unknown>(
    definition: OperationTypeDefinition<TInput, TOutput>,
  ): () => void;
  list(): OperationTypeDefinition[];
  has(type: string): boolean;
  create(intent: OperationIntent): Operation;
}

export interface ToolCallOperationInput {
  name: string;
  arguments: unknown;
  server?: string;
  tool?: string;
}

export interface ToolCallOperationOutput {
  name: string;
  result?: string;
  error?: string;
  raw?: unknown;
}

export class ToolCallOperation extends Operation<ToolCallOperationInput, ToolCallOperationOutput> {
  readonly type: string;

  constructor(intent: OperationIntent<ToolCallOperationInput>) {
    super(intent);
    this.type = intent.type || "tool_call";
  }

  async execute(ctx: OperationContext): Promise<ToolCallOperationOutput> {
    const { name, arguments: args } = this.input;
    const tool = ctx.tools?.find((item) => item.name === name);
    if (!tool?.execute || !ctx.executeTool) {
      throw new Error(`unknown tool: ${name}`);
    }
    const raw = await ctx.executeTool(tool, args);
    return {
      name,
      raw,
      result: JSON.stringify(raw ?? null),
    };
  }

  resolveStatus(output: ToolCallOperationOutput): OperationStatus {
    if (output.result) {
      try {
        const parsed = JSON.parse(output.result);
        if (parsed?.status === "pending_approval") return "pending_approval";
        if (parsed?.status === "cancelled") return "cancelled";
        if (parsed?.status === "failed" || parsed?.status === "rejected") return "failed";
        if (["running", "queued", "approved"].includes(parsed?.status)) return "running";
      } catch {
        /* plain text result */
      }
    }
    return "completed";
  }

  resolveError(output: ToolCallOperationOutput): string | undefined {
    if (typeof output?.error === "string" && output.error.trim()) {
      return output.error.trim();
    }
    let payload: unknown =
      output?.raw && typeof output.raw === "object" && !Array.isArray(output.raw)
        ? output.raw
        : undefined;
    if (!payload && typeof output?.result === "string" && output.result) {
      try {
        const parsed = JSON.parse(output.result);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed;
        }
      } catch {
        /* plain text result */
      }
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const record = payload as Record<string, unknown>;
      const extracted = firstErrorField(record);
      if (extracted) return extracted;
      if (record.status === "rejected") return "Tool call was rejected";
      if (record.status === "failed") return 'Tool returned status "failed" without error details';
    }
    return undefined;
  }

  toModelFeedback(output: ToolCallOperationOutput, error?: string): ModelFeedback {
    const resolvedError =
      (typeof error === "string" && error.trim() ? error.trim() : undefined) ||
      (typeof output?.error === "string" && output.error.trim() ? output.error.trim() : undefined) ||
      (output ? this.resolveError(output) : undefined) ||
      "Unknown tool execution error";
    return {
      kind: "tool_result",
      toolCallId: this.id,
      name: this.input.name,
      content: output?.result ?? JSON.stringify({ error: resolvedError }),
    };
  }
}

export interface ReasoningOperationInput {
  text: string;
}

export class ReasoningOperation extends Operation<ReasoningOperationInput, { text: string }> {
  readonly type = "reasoning";

  constructor(intent: OperationIntent<ReasoningOperationInput>) {
    const text = String(intent.input?.text ?? "");
    const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
    super({
      ...intent,
      title: intent.title || firstLine.slice(0, 140),
      input: { text },
    });
  }

  async execute(): Promise<{ text: string }> {
    return { text: this.input.text };
  }

  toModelFeedback(): null {
    return null;
  }
}

export interface ContextInjectOperationInput {
  label?: string;
  content: string;
  role?: "user" | "system";
  /** Whether to also append the injected content into the model conversation. Defaults to true. */
  injectIntoModel?: boolean;
}

export class ContextInjectOperation extends Operation<ContextInjectOperationInput, { content: string }> {
  readonly type = "context.inject";

  constructor(intent: OperationIntent<ContextInjectOperationInput>) {
    const content = String(intent.input?.content ?? "");
    const label = intent.input?.label ? String(intent.input.label) : undefined;
    const preview = content.replace(/\s+/g, " ").trim().slice(0, 140);
    super({
      ...intent,
      title: intent.title || preview,
      meta: intent.meta?.length ? intent.meta : label ? [label] : undefined,
      input: {
        ...intent.input,
        content,
        ...(label ? { label } : {}),
      },
    });
  }

  async execute(): Promise<{ content: string }> {
    return { content: this.input.content };
  }

  toModelFeedback(output: { content: string }): ModelFeedback | null {
    if (this.input.injectIntoModel === false || !output.content.trim()) return null;
    return {
      kind: "message",
      role: this.input.role ?? "user",
      content: output.content,
    };
  }
}

export interface JobOutputOperationInput {
  jobId: string;
  status?: string;
  output?: string;
  injectIntoModel?: boolean;
}

export class JobOutputOperation extends Operation<JobOutputOperationInput, { jobId: string; status: string; output: string }> {
  readonly type = "job.output";

  constructor(intent: OperationIntent<JobOutputOperationInput>) {
    const jobId = String(intent.input?.jobId ?? "");
    const status = String(intent.input?.status ?? "completed");
    super({
      ...intent,
      title: intent.title || jobId,
      meta: intent.meta?.length ? intent.meta : [status],
      input: { ...intent.input, jobId, status },
    });
  }

  async execute(): Promise<{ jobId: string; status: string; output: string }> {
    return {
      jobId: this.input.jobId,
      status: this.input.status ?? "completed",
      output: String(this.input.output ?? ""),
    };
  }

  toModelFeedback(output: { jobId: string; status: string; output: string }): ModelFeedback | null {
    if (!this.input.injectIntoModel || !output.output.trim()) return null;
    return {
      kind: "message",
      role: "user",
      content: `[job:${output.jobId} ${output.status}]\n${output.output}`,
    };
  }
}

/**
 * Fallback operation for any unregistered or purely declarative operation type.
 * Allows external plugins or adapters to emit custom timeline records even before
 * registering a custom backend executor.
 */
export class GenericOperation<TInput = unknown> extends Operation<TInput, TInput> {
  readonly type: string;

  constructor(intent: OperationIntent<TInput>) {
    super(intent);
    this.type = intent.type;
  }

  async execute(): Promise<TInput> {
    return this.input;
  }

  toModelFeedback(): null {
    return null;
  }
}

export function createOperationRegistry(): OperationRegistry {
  const definitions: OperationTypeDefinition[] = [];

  const registry: OperationRegistry = {
    register(definition) {
      definitions.push(definition as OperationTypeDefinition);
      return () => {
        const index = definitions.indexOf(definition as OperationTypeDefinition);
        if (index >= 0) definitions.splice(index, 1);
      };
    },
    list: () => [...definitions],
    has: (type) => definitions.some((def) => def.type === type),
    create(intent) {
      // Search newest-first so plugins can override or specialize built-in definitions.
      for (let index = definitions.length - 1; index >= 0; index -= 1) {
        const def = definitions[index];
        if (def.type === intent.type || def.match?.(intent)) {
          return def.create(intent);
        }
      }
      return new GenericOperation(intent);
    },
  };

  // Register core built-in operations through the exact same open registry API.
  registry.register<ToolCallOperationInput, ToolCallOperationOutput>({
    type: "tool_call",
    match: (intent) => intent.type === "tool_call" || intent.type.startsWith("tool."),
    description: "Invoke a registered chat/MCP/connector tool.",
    create: (intent) => new ToolCallOperation(intent),
  });
  registry.register<ReasoningOperationInput, { text: string }>({
    type: "reasoning",
    description: "Model thinking or reasoning trace.",
    create: (intent) => new ReasoningOperation(intent),
  });
  registry.register<ContextInjectOperationInput, { content: string }>({
    type: "context.inject",
    description: "Inject external or system context into the session timeline and model context.",
    create: (intent) => new ContextInjectOperation(intent),
  });
  registry.register<JobOutputOperationInput, { jobId: string; status: string; output: string }>({
    type: "job.output",
    description: "Surface output from a background or external job.",
    create: (intent) => new JobOutputOperation(intent),
  });

  return registry;
}
