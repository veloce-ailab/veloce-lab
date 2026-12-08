import { Context } from "yumeri";
import {
  ContextInjectOperation,
  GenericOperation,
  JobOutputOperation,
  Operation,
  ReasoningOperation,
  ToolCallOperation,
  createOperationRegistry,
  formatErrorMessage,
  type ContextInjectOperationInput,
  type JobOutputOperationInput,
  type ModelFeedback,
  type OperationContext,
  type OperationIntent,
  type OperationRegistry,
  type OperationSnapshot,
  type OperationSource,
  type OperationStatus,
  type OperationToolDefinition,
  type OperationTypeDefinition,
  type ReasoningOperationInput,
  type ToolCallOperationInput,
  type ToolCallOperationOutput,
} from "./operations.js";

export {
  ContextInjectOperation,
  GenericOperation,
  JobOutputOperation,
  Operation,
  ReasoningOperation,
  ToolCallOperation,
  createOperationRegistry,
  formatErrorMessage,
};
export type {
  ContextInjectOperationInput,
  JobOutputOperationInput,
  ModelFeedback,
  OperationContext,
  OperationIntent,
  OperationRegistry,
  OperationSnapshot,
  OperationSource,
  OperationStatus,
  OperationToolDefinition,
  OperationTypeDefinition,
  ReasoningOperationInput,
  ToolCallOperationInput,
  ToolCallOperationOutput,
};

export interface AgentModelStep {
  content: string;
  toolCalls: unknown[];
  /** Optional model reasoning/thinking text normalized by an adapter. */
  reasoning?: string;
  /** Optional generic operation intents emitted by an adapter (reasoning, server tools, custom ops). */
  operations?: OperationIntent[];
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Prompt-cache writes, which are billed above the input rate. */
  cacheWriteInputTokens?: number;
  /** The one-hour TTL subset of the above, billed at its own rate. */
  cacheWrite1hInputTokens?: number;
}

export interface AgentToolCallResult {
  id: string;
  round?: number;
  name: string;
  status: "ok" | "error";
  arguments: unknown;
  result?: string;
  error?: string;
}

export interface AgentToolDefinition {
  name: string;
  execute?: (...args: any[]) => Promise<unknown> | unknown;
}

export interface OperationDispatchResult {
  snapshot: OperationSnapshot;
  feedback: ModelFeedback | null;
}

export interface AgentTurnInput {
  initial: AgentModelStep;
  messages: Array<Record<string, unknown>>;
  tools: AgentToolDefinition[];
  maxToolRounds: number;
  signal?: AbortSignal;
  executeTool: (tool: AgentToolDefinition, input: unknown) => Promise<unknown>;
  requestNext: (
    messages: Array<Record<string, unknown>>,
    round: number,
  ) => Promise<AgentModelStep | undefined>;
  onToolCall?: (
    call: AgentToolCallResult,
    phase: "running" | "settled",
    round: number,
  ) => void | Promise<void>;
  onToolRound?: (
    round: number,
    calls: AgentToolCallResult[],
  ) => void | Promise<void>;
  onOperation?: (
    snapshot: OperationSnapshot,
    phase: "running" | "settled",
    round: number,
  ) => void | Promise<void>;
  /** Pull externally initiated operations (from plugins, jobs, webhooks, etc.) between rounds. */
  drainExternalOperations?: () => Array<Operation | OperationIntent>;
  onNextModelRequest?: (round: number) => void | Promise<void>;
  onAssistantContent?: (content: string, round: number) => void | Promise<void>;
}

export interface AgentTurnResult {
  content: string;
  finishReason: string;
  toolCallDetails: AgentToolCallResult[];
  operations: OperationSnapshot[];
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  cacheWrite1hInputTokens: number;
  rounds: number;
  /**
   * The conversation as this turn left it.
   *
   * A caller that wants to keep going after `tool_round_limit` resumes from here
   * rather than rebuilding the assistant and tool messages by hand.
   */
  conversation: Array<Record<string, unknown>>;
}

export interface AgentRuntimeService {
  readonly operations: OperationRegistry;
  registerOperation<TInput = unknown, TOutput = unknown>(
    definition: OperationTypeDefinition<TInput, TOutput>,
  ): () => void;
  dispatchOperation(
    opOrIntent: Operation | OperationIntent,
    ctx: OperationContext,
    onUpdate?: (snapshot: OperationSnapshot, phase: "running" | "settled") => void | Promise<void>,
  ): Promise<OperationDispatchResult>;
  runTurn(input: AgentTurnInput): Promise<AgentTurnResult>;
}

declare module "yumeri" {
  interface Components {
    "agent-runtime": AgentRuntimeService;
  }
}

export const depend: string[] = [];
export const provide = ["agent-runtime"];

function extractStepOperations(step: AgentModelStep, round: number): OperationIntent[] {
  const intents: OperationIntent[] = [];
  if (Array.isArray(step.operations)) {
    for (const op of step.operations) {
      if (op && typeof op.type === "string" && op.type) intents.push(op);
    }
  }
  const hasReasoningOp = intents.some((op) => op.type === "reasoning");
  if (!hasReasoningOp && typeof step.reasoning === "string" && step.reasoning.trim()) {
    intents.unshift({
      id: `reasoning-${round}`,
      type: "reasoning",
      source: "model",
      input: { text: step.reasoning.trim() },
    });
  }
  return intents;
}

export function apply(ctx: Context) {
  const operations = createOperationRegistry();

  const dispatchOperation: AgentRuntimeService["dispatchOperation"] = async (
    opOrIntent,
    opCtx,
    onUpdate,
  ) => {
    const op = opOrIntent instanceof Operation ? opOrIntent : operations.create(opOrIntent);
    const createdAt = new Date().toISOString();
    let current = op.toSnapshot({
      round: opCtx.round,
      status: "running",
      createdAt,
    });
    await onUpdate?.(current, "running");

    const emitUpdate = async (patch: Partial<OperationSnapshot>) => {
      current = op.toSnapshot({
        ...current,
        ...patch,
        round: opCtx.round,
        createdAt,
        status: patch.status ?? current.status,
      });
      const phase = current.status === "running" || current.status === "queued" ? "running" : "settled";
      await onUpdate?.(current, phase);
    };

    try {
      if (opCtx.signal?.aborted) {
        current = op.toSnapshot({
          ...current,
          round: opCtx.round,
          createdAt,
          status: "cancelled",
          error: "operation aborted",
        });
        await onUpdate?.(current, "settled");
        return { snapshot: current, feedback: null };
      }
      const output = await op.execute({ ...opCtx, emitUpdate });
      opCtx.signal?.throwIfAborted();
      const status = op.resolveStatus ? op.resolveStatus(output) : "completed";
      const resolvedError =
        status === "failed" || status === "cancelled"
          ? op.resolveError?.(output)
          : undefined;
      current = op.toSnapshot({
        ...current,
        round: opCtx.round,
        createdAt,
        status,
        output,
        ...(resolvedError ? { error: resolvedError } : {}),
      });
      await onUpdate?.(current, "settled");
      const feedback = op.toModelFeedback ? op.toModelFeedback(output, resolvedError) : null;
      return { snapshot: current, feedback };
    } catch (error) {
      const message = formatErrorMessage(error, "Tool execution threw an unknown error");
      current = op.toSnapshot({
        ...current,
        round: opCtx.round,
        createdAt,
        status: opCtx.signal?.aborted ? "cancelled" : "failed",
        error: message,
      });
      await onUpdate?.(current, "settled");
      const feedback = op.toModelFeedback ? op.toModelFeedback(undefined as never, message) : null;
      return { snapshot: current, feedback };
    }
  };

  const service: AgentRuntimeService = {
    operations,
    registerOperation: (definition) => operations.register(definition),
    dispatchOperation,
    async runTurn(input) {
      const conversation = [...input.messages];
      const toolCallDetails: AgentToolCallResult[] = [];
      const operationSnapshots: OperationSnapshot[] = [];
      const upsertOperation = (snapshot: OperationSnapshot) => {
        const idx = operationSnapshots.findIndex((item) => item.id === snapshot.id);
        if (idx < 0) operationSnapshots.push(snapshot);
        else operationSnapshots[idx] = snapshot;
      };
      const emitOperation = async (snapshot: OperationSnapshot, phase: "running" | "settled", round: number) => {
        upsertOperation(snapshot);
        await input.onOperation?.(snapshot, phase, round);
      };

      const runNonToolStepOperations = async (currentStep: AgentModelStep, round: number) => {
        const stepOps = extractStepOperations(currentStep, round);
        for (const intent of stepOps) {
          if (intent.type === "tool_call" || intent.type.startsWith("tool.")) continue;
          const { feedback } = await dispatchOperation(
            intent,
            { round, signal: input.signal, tools: input.tools, executeTool: input.executeTool },
            (snap, phase) => emitOperation(snap, phase, round),
          );
          if (feedback?.kind === "message") {
            conversation.push({ role: feedback.role, content: feedback.content });
          }
        }
      };

      const runExternalOperations = async (round: number): Promise<boolean> => {
        const externalOps = input.drainExternalOperations?.() ?? [];
        let fedModel = false;
        for (const extOp of externalOps) {
          const { feedback } = await dispatchOperation(
            extOp,
            { round, signal: input.signal, tools: input.tools, executeTool: input.executeTool },
            (snap, phase) => emitOperation(snap, phase, round),
          );
          if (feedback?.kind === "message") {
            conversation.push({ role: feedback.role, content: feedback.content });
            fedModel = true;
          }
        }
        return fedModel;
      };

      let step = input.initial;
      let content = step.content;
      let finishReason = step.finishReason;
      let inputTokens = step.inputTokens;
      let outputTokens = step.outputTokens;
      let cachedInputTokens = step.cachedInputTokens;
      let cacheWriteInputTokens = step.cacheWriteInputTokens ?? 0;
      let cacheWrite1hInputTokens = step.cacheWrite1hInputTokens ?? 0;
      let rounds = 1;

      await runNonToolStepOperations(step, 1);

      for (
        let index = 0;
        index < Math.max(0, input.maxToolRounds);
        index += 1
      ) {
        const round = index + 1;
        const hasToolCalls = step.toolCalls.length > 0;
        if (!hasToolCalls) {
          const priorLen = conversation.length;
          const hadExternalFeedback = await runExternalOperations(round);
          if (!hadExternalFeedback) break;
          if (step.content) {
            conversation.splice(priorLen, 0, { role: "assistant", content: step.content });
          }
          input.signal?.throwIfAborted();
          rounds = round + 1;
          await input.onNextModelRequest?.(rounds);
          const next = await input.requestNext(conversation, rounds);
          if (!next) {
            finishReason = "error";
            break;
          }
          step = next;
          content = step.content;
          finishReason = step.finishReason;
          inputTokens += step.inputTokens;
          outputTokens += step.outputTokens;
          cachedInputTokens += step.cachedInputTokens;
          cacheWriteInputTokens += step.cacheWriteInputTokens ?? 0;
          cacheWrite1hInputTokens += step.cacheWrite1hInputTokens ?? 0;
          await runNonToolStepOperations(step, rounds);
          await input.onAssistantContent?.(step.content, rounds);
          continue;
        }

        const calls: AgentToolCallResult[] = [];
        for (const rawCall of step.toolCalls) {
          input.signal?.throwIfAborted();
          const call = rawCall as Record<string, any>;
          const name = String(call.function?.name ?? call.name ?? "");
          const id = String(call.id || `call-${round}-${calls.length + 1}`);
          let args: unknown = {};
          let parseError: string | undefined;
          try {
            const rawArguments = call.function?.arguments ?? call.arguments ?? call.input ?? "{}";
            args = typeof rawArguments === "string"
              ? (rawArguments.trim() ? JSON.parse(rawArguments) : {})
              : rawArguments;
          } catch (error) {
            parseError = `invalid tool arguments JSON: ${error instanceof Error ? error.message : String(error)}`;
          }

          if (parseError) {
            const result: AgentToolCallResult = {
              id,
              round,
              name,
              status: "error",
              arguments: {},
              error: parseError,
            };
            calls.push(result);
            await input.onToolCall?.(result, "settled", round);
            await emitOperation(
              {
                id,
                type: "tool_call",
                source: "model",
                round,
                status: "failed",
                input: { name, arguments: {} },
                error: result.error,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              "settled",
              round,
            );
            continue;
          }

          const tool = input.tools.find((item) => item.name === name);
          if (!tool?.execute) {
            const result: AgentToolCallResult = {
              id,
              round,
              name,
              status: "error",
              arguments: args,
              error: `unknown tool: ${name}`,
            };
            calls.push(result);
            await input.onToolCall?.(result, "settled", round);
            await emitOperation(
              {
                id,
                type: "tool_call",
                source: "model",
                round,
                status: "failed",
                input: { name, arguments: args },
                error: result.error,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
              "settled",
              round,
            );
            continue;
          }

          const op = operations.create({
            id,
            type: "tool_call",
            source: "model",
            input: { name, arguments: args } satisfies ToolCallOperationInput,
          });
          await input.onToolCall?.({ id, round, name, status: "ok", arguments: args }, "running", round);
          const { snapshot } = await dispatchOperation(
            op,
            { round, signal: input.signal, tools: input.tools, executeTool: input.executeTool },
            (snap, phase) => emitOperation(snap, phase, round),
          );
          const output = snapshot.output as ToolCallOperationOutput | undefined;
          const isFailed = snapshot.status === "failed" || snapshot.status === "cancelled";
          const resolvedError = isFailed
            ? (
                snapshot.error ||
                output?.error ||
                (output ? op.resolveError?.(output) : undefined) ||
                (snapshot.status === "cancelled"
                  ? "tool execution cancelled"
                  : `tool "${name}" failed without error details`)
              )
            : undefined;
          const result: AgentToolCallResult = isFailed
            ? {
                id,
                round,
                name,
                status: "error",
                arguments: args,
                ...(output?.result !== undefined ? { result: output.result } : {}),
                error: resolvedError,
              }
            : {
                id,
                round,
                name,
                status: "ok",
                arguments: args,
                result: output?.result ?? JSON.stringify(output ?? null),
              };
          calls.push(result);
          await input.onToolCall?.(result, "settled", round);
        }

        toolCallDetails.push(...calls);
        await input.onToolRound?.(round, calls);
        conversation.push({
          role: "assistant",
          content: step.content,
          toolCalls: step.toolCalls.map((rawCall) => {
            const call = rawCall as Record<string, any>;
            return {
              id: String(call.id || `call-${round}-${step.toolCalls.indexOf(rawCall) + 1}`),
              name: String(call.function?.name ?? call.name ?? ""),
              arguments: typeof (call.function?.arguments ?? call.arguments ?? call.input ?? "{}") === "string"
                ? String(call.function?.arguments ?? call.arguments ?? call.input ?? "{}")
                : JSON.stringify(call.function?.arguments ?? call.arguments ?? call.input ?? {}),
            };
          }),
        });
        conversation.push(
          ...calls.map((call) => ({
            role: "tool",
            content: call.result ?? JSON.stringify({ error: call.error }),
            toolCallId: call.id,
          })),
        );

        // Drain any external operations (e.g. context injections, background job completions)
        // that arrived while tools were running so the model sees them on the next round.
        await runExternalOperations(round);

        input.signal?.throwIfAborted();
        rounds = round + 1;
        await input.onNextModelRequest?.(rounds);
        const next = await input.requestNext(conversation, rounds);
        if (!next) {
          finishReason = "error";
          break;
        }
        step = next;
        content = step.content;
        finishReason = step.finishReason;
        inputTokens += step.inputTokens;
        outputTokens += step.outputTokens;
        cachedInputTokens += step.cachedInputTokens;
        cacheWriteInputTokens += step.cacheWriteInputTokens ?? 0;
        cacheWrite1hInputTokens += step.cacheWrite1hInputTokens ?? 0;
        await runNonToolStepOperations(step, rounds);
        await input.onAssistantContent?.(step.content, rounds);
      }

      // The loop stops for one of two reasons, and they are not the same outcome: the
      // model has nothing left to call, or the round budget ran out with calls still
      // pending. Reporting the second as a normal stop is what makes a long task look
      // finished when it is only paused.
      if (finishReason !== "error" && step.toolCalls.length > 0)
        finishReason = "tool_round_limit";

      return {
        content,
        finishReason,
        toolCallDetails,
        operations: operationSnapshots,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        cacheWriteInputTokens,
        cacheWrite1hInputTokens,
        rounds,
        conversation,
      };
    },
  };
  ctx.registerComponent("agent-runtime", service);
}
