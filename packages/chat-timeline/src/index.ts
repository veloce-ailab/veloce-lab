import { Context, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/sidebar";
import "@velocelab/advanced-chat";
import "@velocelab/database-core";
import type { AgentRuntimeService, OperationSnapshot, OperationStatus } from "@velocelab/agent-runtime";

export const depend = ["dashboard", "sidebar", "advanced-chat", "database", "agent-runtime"];
export const optional = ["statusbar"];
export const provide = ["chat-timeline"];

interface FormatInspection {
  kind: string;
  byteSize: number;
  summary: string;
  fields?: Array<{ key: string; type: string }>;
}

export interface TimelineEntry {
  id: string;
  runId: string;
  round: number;
  kind: "llm" | "operation";
  name: string;
  category: string;
  status: string;
  source: string;
  sourceId?: string;
  actorId?: string;
  receiverId?: string;
  parentOperationId?: string;
  attributes?: Record<string, string | number | boolean>;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  byteSize: number;
  tokens?: {
    input: number;
    output: number;
    cached: number;
  };
  llm?: {
    model: string;
    channelType: string;
    stream: boolean;
    firstTokenMs?: number;
    finishReason?: string;
    messageCount?: number;
    toolCount?: number;
    contentLength?: number;
    toolCallCount?: number;
    reasoningLength?: number;
    error?: string;
  };
  operation?: {
    snapshot: OperationSnapshot;
    registered: boolean;
    definitionDescription?: string;
    inputFormat: FormatInspection;
    outputFormat: FormatInspection;
  };
  raw: unknown;
}

function safeJsonParse(value: unknown): any {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function byteLengthOf(value: unknown): number {
  if (value === undefined || value === null) return 0;
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return Buffer.byteLength(text, "utf8");
  } catch {
    return 0;
  }
}

function valueTypeLabel(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return `array[${value.length}]`;
  return typeof value;
}

function inspectFormat(value: unknown): FormatInspection {
  const byteSize = byteLengthOf(value);
  if (value === undefined) {
    return { kind: "empty", byteSize: 0, summary: "undefined" };
  }
  if (value === null) {
    return { kind: "null", byteSize, summary: "null" };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const parsed = JSON.parse(trimmed);
        const nested = inspectFormat(parsed);
        return { ...nested, kind: `json-string(${nested.kind})`, byteSize };
      } catch {
        /* plain string */
      }
    }
    return { kind: "string", byteSize, summary: `string (${value.length} chars)` };
  }
  if (Array.isArray(value)) {
    const itemType = value.length > 0 ? valueTypeLabel(value[0]) : "unknown";
    return { kind: "array", byteSize, summary: `Array<${itemType}> (${value.length} items)` };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record);
    const fields = entries.slice(0, 24).map(([key, item]) => ({
      key,
      type: valueTypeLabel(item),
    }));
    const preview = fields.slice(0, 5).map((f) => `${f.key}: ${f.type}`).join(", ");
    return {
      kind: "object",
      byteSize,
      summary: entries.length > 0 ? `{ ${preview}${entries.length > 5 ? ", …" : ""} }` : "{}",
      fields,
    };
  }
  return { kind: typeof value, byteSize, summary: `${typeof value} (${String(value)})` };
}

function operationDisplayName(op: OperationSnapshot): string {
  if (op.title && op.title.trim()) return op.title.trim();
  const input = op.input && typeof op.input === "object" ? (op.input as Record<string, unknown>) : {};
  if (op.type === "tool_call" || op.type.startsWith("tool.")) {
    const name = typeof input.name === "string" ? input.name : op.type;
    const args = input.arguments && typeof input.arguments === "object" ? (input.arguments as Record<string, unknown>) : {};
    const target = typeof args.path === "string"
      ? args.path
      : typeof args.command === "string"
        ? args.command
        : typeof args.query === "string"
          ? args.query
          : typeof args.url === "string"
            ? args.url
            : "";
    return target ? `${name} · ${target.slice(0, 80)}` : name;
  }
  return op.type;
}

export function apply(ctx: Context) {
  const db = ctx.component.database;
  const runtime = ctx.component["agent-runtime"] as AgentRuntimeService;

  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-timeline.js", import.meta.url).pathname,
    plugin: "chat-timeline",
  });

  const statusbar = (ctx.getComponent?.("statusbar") ?? (ctx.component as Record<string, unknown>)?.statusbar) as { register(item: Record<string, unknown>): () => void } | undefined;
  if (statusbar) {
    const dispose = statusbar.register({
      id: "chat-timeline.entry",
      align: "right",
      order: 20,
      icon: "activity",
      text: "时间线",
      tooltip: "打开运行时间线标签页",
      action: { kind: "sidebar-tab", tabType: "timeline", label: "时间线" },
    });
    ctx.affect(dispose);
  }

  const requireUser = (session: Session): { id: number } | undefined => {
    const current = session.properties.user as { id?: number } | undefined;
    if (current?.id === undefined) {
      session.status = 401;
      session.respond({ error: "unauthorized" }, "json");
      return undefined;
    }
    return { id: Number(current.id) };
  };

  ctx.route("/api/user/chat-timeline/sessions").methods("GET").action(async (session: Session) => {
    const user = requireUser(session);
    if (!user) return;
    const sessions = await db.select("advanced_chat_sessions", { user_id: user.id });
    const runs = await db.select("advanced_chat_runs", { user_id: user.id });
    const runCountBySession = new Map<string, number>();
    const activeRunBySession = new Map<string, boolean>();
    for (const run of runs) {
      runCountBySession.set(run.session_id, (runCountBySession.get(run.session_id) ?? 0) + 1);
      if (run.status === "running" || run.status === "queued") {
        activeRunBySession.set(run.session_id, true);
      }
    }
    const items = sessions
      .filter((item) => item.visible !== false && Number(item.visible ?? 1) !== 0)
      .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))
      .map((item) => ({
        id: item.id,
        title: item.title || "Untitled session",
        model_name: item.model_name || "",
        run_mode: item.run_mode || "chat",
        updated_at: item.updated_at,
        run_count: runCountBySession.get(item.id) ?? 0,
        active: activeRunBySession.get(item.id) === true,
      }));
    session.respond({ sessions: items }, "json");
  });

  ctx.route("/api/user/chat-timeline/sessions/:id").methods("GET").action(async (session: Session, _query: URLSearchParams, sessionId: string) => {
    const user = requireUser(session);
    if (!user) return;
    const targetSession = await db.selectOne("advanced_chat_sessions", { id: sessionId, user_id: user.id });
    if (!targetSession) {
      session.status = 404;
      session.respond({ error: "session not found" }, "json");
      return;
    }

    const runs = (await db.select("advanced_chat_runs", { session_id: sessionId, user_id: user.id }))
      .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
    const events = (await db.select("advanced_chat_run_events", { session_id: sessionId, user_id: user.id }))
      .sort((a, b) => {
        const cmp = String(a.created_at || "").localeCompare(String(b.created_at || ""));
        return cmp !== 0 ? cmp : Number(a.seq || 0) - Number(b.seq || 0);
      });
    const messages = (await db.select("advanced_chat_messages", { session_id: sessionId, user_id: user.id }))
      .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));

    const registeredDefs = runtime.operations.list();
    const findDef = (type: string) =>
      registeredDefs.find((def) => def.type === type || (type.startsWith("tool.") && def.type === "tool_call"));

    const entries: TimelineEntry[] = [];
    const runHasLlmEvent = new Set<string>();
    const runHasOpEvent = new Set<string>();
    const opEntriesByKey = new Map<string, TimelineEntry>();
    const actorsMap = new Map<string, { id: string; label: string; kind: string }>();
    actorsMap.set("main", { id: "main", label: "Main Assistant", kind: "main" });

    const ingestEvents = (
      eventList: any[],
      ctxInfo: {
        defaultSource: string;
        defaultSourceId?: string;
        actorId: string;
        defaultAttributes?: Record<string, string | number | boolean>;
        fallbackModel: string;
      },
    ) => {
      for (const evt of eventList) {
        const payload = safeJsonParse(evt.payload);
        if (evt.event === "llm_round" && payload && typeof payload === "object") {
          runHasLlmEvent.add(evt.run_id);
          const round = Number(payload.round || 1);
          const model = String(payload.model || ctxInfo.fallbackModel || "llm");
          const startedAt = String(payload.startedAt || evt.created_at);
          const finishedAt = String(payload.finishedAt || evt.created_at);
          const durationMs = Math.max(0, Number(payload.durationMs || 0));
          const inputTokens = Number(payload.inputTokens || 0);
          const outputTokens = Number(payload.outputTokens || 0);
          const cachedTokens = Number(payload.cachedInputTokens || 0);
          entries.push({
            id: `llm-${evt.run_id}-r${round}-${evt.seq}`,
            runId: evt.run_id,
            round,
            kind: "llm",
            name: `LLM Round #${round} · ${model}`,
            category: "llm.round",
            status: payload.status === "error" ? "failed" : "completed",
            source: ctxInfo.defaultSource === "subagent" ? "subagent" : "model",
            sourceId: ctxInfo.defaultSourceId || String(payload.channelType || ""),
            actorId: ctxInfo.actorId,
            receiverId: `model:${model}`,
            attributes: {
              ...(ctxInfo.defaultAttributes || {}),
              model,
            },
            startedAt,
            finishedAt,
            durationMs,
            byteSize: byteLengthOf(payload),
            tokens: { input: inputTokens, output: outputTokens, cached: cachedTokens },
            llm: {
              model,
              channelType: String(payload.channelType || ""),
              stream: payload.stream === true,
              firstTokenMs: typeof payload.firstTokenMs === "number" ? payload.firstTokenMs : undefined,
              finishReason: typeof payload.finishReason === "string" ? payload.finishReason : undefined,
              messageCount: typeof payload.messageCount === "number" ? payload.messageCount : undefined,
              toolCount: typeof payload.toolCount === "number" ? payload.toolCount : undefined,
              contentLength: typeof payload.contentLength === "number" ? payload.contentLength : undefined,
              toolCallCount: typeof payload.toolCallCount === "number" ? payload.toolCallCount : undefined,
              reasoningLength: typeof payload.reasoningLength === "number" ? payload.reasoningLength : undefined,
              error: typeof payload.error === "string" ? payload.error : undefined,
            },
            raw: payload,
          });
        } else if (evt.event === "operation" && payload && typeof payload === "object" && payload.operation) {
          runHasOpEvent.add(evt.run_id);
          const op = payload.operation as OperationSnapshot;
          const key = `${evt.run_id}:${op.id}`;
          const def = findDef(op.type);
          const startedAt = String(payload.startedAt || op.createdAt || evt.created_at);
          const finishedAt = payload.finishedAt ? String(payload.finishedAt) : payload.phase === "settled" ? String(op.updatedAt || evt.created_at) : undefined;
          const durationMs = typeof payload.durationMs === "number"
            ? Math.max(0, payload.durationMs)
            : finishedAt
              ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
              : 0;
          const opInput = op.input && typeof op.input === "object" ? (op.input as Record<string, unknown>) : undefined;
          const inferredReceiver =
            op.receiverId ||
            (op.type === "tool_call" && opInput?.name ? `tool:${String(opInput.name)}` : undefined);
          const entry: TimelineEntry = {
            id: `op-${evt.run_id}-${op.id}`,
            runId: evt.run_id,
            round: Number(op.round || 1),
            kind: "operation",
            name: operationDisplayName(op),
            category: op.type,
            status: op.status || "completed",
            source: ctxInfo.defaultSource === "subagent" ? "subagent" : op.source || "system",
            sourceId: op.sourceId || ctxInfo.defaultSourceId,
            actorId: op.actorId || ctxInfo.actorId,
            receiverId: inferredReceiver,
            parentOperationId: op.parentOperationId,
            attributes: {
              ...(ctxInfo.defaultAttributes || {}),
              ...(op.attributes || {}),
            },
            startedAt,
            finishedAt,
            durationMs: Number.isFinite(durationMs) ? durationMs : 0,
            byteSize: byteLengthOf(op),
            operation: {
              snapshot: op,
              registered: Boolean(def),
              definitionDescription: def?.description,
              inputFormat: inspectFormat(op.input),
              outputFormat: inspectFormat(op.output),
            },
            raw: op,
          };
          const existing = opEntriesByKey.get(key);
          if (!existing) {
            opEntriesByKey.set(key, entry);
            entries.push(entry);
          } else {
            Object.assign(existing, {
              ...entry,
              startedAt: existing.startedAt || entry.startedAt,
            });
          }
        }
      }
    };

    ingestEvents(events, {
      defaultSource: "model",
      actorId: "main",
      fallbackModel: targetSession.model_name || "",
    });

    // Aggregate sub-agent runs/events into the same timeline when chat-subagent table is present.
    try {
      const subagents: any[] = await db.select("advanced_chat_subagent_tasks" as any, {
        user_id: user.id,
        session_id: sessionId,
      });
      for (const sub of subagents) {
        const subId = String(sub.id || "");
        const subSessionId = String(sub.subsession_id || "");
        if (!subId) continue;
        actorsMap.set(subId, { id: subId, label: String(sub.title || subId), kind: "subagent" });
        if (!subSessionId) continue;
        const subEvents = (await db.select("advanced_chat_run_events", { session_id: subSessionId, user_id: user.id }))
          .sort((a, b) => {
            const cmp = String(a.created_at || "").localeCompare(String(b.created_at || ""));
            return cmp !== 0 ? cmp : Number(a.seq || 0) - Number(b.seq || 0);
          });
        ingestEvents(subEvents, {
          defaultSource: "subagent",
          defaultSourceId: subId,
          actorId: subId,
          defaultAttributes: {
            subagent_id: subId,
            subagent_title: String(sub.title || ""),
            subagent_status: String(sub.status || ""),
          },
          fallbackModel: String(sub.model || targetSession.model_name || ""),
        });
      }
    } catch {
      // chat-subagent plugin not installed or table not yet created — ignore gracefully.
    }

    // Compatibility fallback for historical runs created before llm_round/operation events were recorded.
    const messageById = new Map(messages.map((m) => [m.id, m]));
    for (const run of runs) {
      const msg = run.assistant_message_id ? messageById.get(run.assistant_message_id) : undefined;
      const runStart = run.started_at || run.created_at;
      const runEnd = run.finished_at || run.updated_at || runStart;
      const runDuration = Math.max(0, Date.parse(runEnd) - Date.parse(runStart));

      if (!runHasLlmEvent.has(run.id)) {
        entries.push({
          id: `llm-hist-${run.id}`,
          runId: run.id,
          round: 1,
          kind: "llm",
          name: `LLM Run · ${targetSession.model_name || run.mode || "assistant"}`,
          category: "llm.round",
          status: run.status === "failed" ? "failed" : run.status === "cancelled" ? "cancelled" : run.status === "running" ? "running" : "completed",
          source: "model",
          startedAt: runStart,
          finishedAt: run.finished_at || undefined,
          durationMs: Number.isFinite(runDuration) ? runDuration : 0,
          byteSize: byteLengthOf(msg?.content ?? ""),
          tokens: {
            input: Number(msg?.input_tokens || 0),
            output: Number(msg?.output_tokens || 0),
            cached: Number(msg?.cached_input_tokens || 0),
          },
          llm: {
            model: targetSession.model_name || "",
            channelType: "",
            stream: false,
            firstTokenMs: Number(run.first_token_ms || 0) || undefined,
            toolCallCount: Number(run.tool_calls || 0),
            contentLength: typeof msg?.content === "string" ? msg.content.length : 0,
            error: run.error_message || undefined,
          },
          raw: run,
        });
      }

      if (!runHasOpEvent.has(run.id)) {
        const rawCalls = safeJsonParse(run.tool_call_details);
        if (Array.isArray(rawCalls)) {
          rawCalls.forEach((call: any, idx: number) => {
            if (!call || typeof call !== "object") return;
            const snapshot: OperationSnapshot = {
              id: String(call.id || `hist-call-${idx}`),
              type: "tool_call",
              source: "model",
              round: Number(call.round || 1),
              status: (call.status === "ok"
                ? "completed"
                : call.status === "error"
                  ? "failed"
                  : call.status === "approval_required"
                    ? "pending_approval"
                    : call.status === "cancelled"
                      ? "cancelled"
                      : call.status === "running"
                        ? "running"
                        : call.status === "queued"
                          ? "queued"
                          : "completed") as OperationStatus,
              input: {
                name: String(call.name || "tool"),
                arguments: call.arguments ?? {},
              },
              output: call.result !== undefined ? { name: String(call.name || "tool"), result: call.result } : undefined,
              error: typeof call.error === "string" ? call.error : undefined,
              createdAt: runStart,
              updatedAt: runEnd,
            };
            const def = findDef("tool_call");
            entries.push({
              id: `op-hist-${run.id}-${snapshot.id}`,
              runId: run.id,
              round: snapshot.round,
              kind: "operation",
              name: operationDisplayName(snapshot),
              category: snapshot.type,
              status: snapshot.status,
              source: snapshot.source,
              startedAt: runStart,
              finishedAt: runEnd,
              durationMs: 0,
              byteSize: byteLengthOf(snapshot),
              operation: {
                snapshot,
                registered: Boolean(def),
                definitionDescription: def?.description,
                inputFormat: inspectFormat(snapshot.input),
                outputFormat: inspectFormat(snapshot.output),
              },
              raw: snapshot,
            });
          });
        }
      }
    }

    entries.sort((a, b) => {
      const cmp = String(a.startedAt || "").localeCompare(String(b.startedAt || ""));
      return cmp !== 0 ? cmp : a.round - b.round;
    });

    session.respond({
      session: {
        id: targetSession.id,
        title: targetSession.title || "Untitled session",
        model_name: targetSession.model_name || "",
        run_mode: targetSession.run_mode || "chat",
        updated_at: targetSession.updated_at,
      },
      registered_operations: registeredDefs.map((def) => ({
        type: def.type,
        description: def.description || "",
      })),
      runs: runs.map((run) => ({
        id: run.id,
        status: run.status,
        mode: run.mode,
        current_round: run.current_round,
        tool_calls: run.tool_calls,
        first_token_ms: run.first_token_ms,
        started_at: run.started_at || run.created_at,
        finished_at: run.finished_at || null,
        error_message: run.error_message || "",
      })),
      actors: Array.from(actorsMap.values()),
      entries,
    }, "json");
  });
}
