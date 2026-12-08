import { randomUUID } from "node:crypto";
import { Context, Database, Schema, Session } from "yumeri";
import "@velocelab/advanced-chat";
import type { AdvancedChatService, ChatInput } from "@velocelab/advanced-chat";

export const depend = ["database", "dashboard", "advanced-chat"];
export const provide = ["chat-subagent"];

export interface ChatSubagentConfig {
  defaultModel: string;
  defaultMode: string;
  maxConcurrentPerUser: string;
  maxTasksPerRun: string;
  taskTimeoutMs: string;
  autoContinueMainChat: boolean;
  disabledToolGroups: string[];
  resultMaxChars: string;
  defaultTitleMaxChars: string;
}

export const config: Schema<ChatSubagentConfig> = Schema.object({
  defaultModel: Schema.string("Default model for subagents (empty = inherit main chat model)").key("chat-subagent.config.defaultModel").default(""),
  defaultMode: Schema.string("Default run mode for subagents (assistant or chat)").key("chat-subagent.config.defaultMode").default("assistant"),
  maxConcurrentPerUser: Schema.string("Maximum concurrent subagents per user").key("chat-subagent.config.maxConcurrentPerUser").default("3"),
  maxTasksPerRun: Schema.string("Maximum subagents per main run").key("chat-subagent.config.maxTasksPerRun").default("6"),
  taskTimeoutMs: Schema.string("Subagent timeout milliseconds").key("chat-subagent.config.taskTimeoutMs").default("600000"),
  autoContinueMainChat: Schema.boolean("Continue the main chat after subagents finish").key("chat-subagent.config.autoContinueMainChat").default(true),
  disabledToolGroups: Schema.array(Schema.string("Tool group")).key("chat-subagent.config.disabledToolGroups").default([]),
  resultMaxChars: Schema.string("Maximum stored subagent result characters").key("chat-subagent.config.resultMaxChars").default("20000"),
  defaultTitleMaxChars: Schema.string("Default subagent title length").key("chat-subagent.config.defaultTitleMaxChars").default("80"),
});

export interface SubagentTaskRecord {
  id: string;
  user_id: number;
  session_id: string;
  subsession_id: string;
  parent_run_id: string;
  title: string;
  task: string;
  context: string;
  model: string;
  status: string;
  result: string;
  error: string;
  continuation_started: boolean;
  created_at: string;
  updated_at: string;
  finished_at?: string | null;
}

declare module "@yumerijs/types" {
  interface Tables {
    advanced_chat_subagent_tasks: SubagentTaskRecord;
  }
}

export async function apply(ctx: Context, cfg: ChatSubagentConfig) {
  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-subagent.js", import.meta.url).pathname,
    plugin: "chat-subagent",
  });

  const db = ctx.component.database as Database;
  await db.extend(
    "advanced_chat_subagent_tasks",
    {
      id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      session_id: { type: "string", nullable: false },
      subsession_id: "string",
      parent_run_id: "string",
      title: "string",
      task: "text",
      context: "text",
      model: "string",
      status: "string",
      result: "text",
      error: "text",
      continuation_started: { type: "boolean", initial: false },
      created_at: "timestamp",
      updated_at: "timestamp",
      finished_at: "timestamp",
    },
    { primary: "id" },
  );

  const chat = ctx.component["advanced-chat"] as AdvancedChatService;
  const controllers = new Map<string, AbortController>();
  const continuationLocks = new Set<string>();

  const notifyMainChat = async (userId: number, sessionId: string, parentRunId: string, finishedTaskId: string) => {
    if (!cfg.autoContinueMainChat) return;

    const finished: any = await db.selectOne("advanced_chat_subagent_tasks", { id: finishedTaskId, user_id: userId });
    if (!finished || finished.continuation_started === true || finished.status === "cancelled") return;

    const formatTask = (task: any) =>
      `## ${task.title} (${task.status})\n${task.result || task.error || "No result"}`;

    // 1. Try injecting directly into the currently active run (takes effect right after the current LLM round finishes).
    const singleNotification = `[Sub-agent Callback] Sub-agent "${finished.title}" (${finished.id}) has finished.\n\n${formatTask(finished)}`;
    try {
      const injected = await chat.dispatchOperation(
        { runId: parentRunId || undefined, sessionId },
        {
          type: "context.inject",
          source: "subagent",
          sourceId: "chat-subagent",
          actorId: finished.id,
          receiverId: "main",
          title: `Sub-agent callback: ${finished.title}`,
          attributes: {
            subagent_id: String(finished.id),
            subagent_title: String(finished.title || ""),
            subagent_status: String(finished.status || ""),
            model: String(finished.model || ""),
          },
          input: {
            label: `subagent:${finished.id}`,
            content: singleNotification,
            role: "user",
            injectIntoModel: true,
          },
        },
      );
      if (injected) {
        await db.update(
          "advanced_chat_subagent_tasks",
          { id: finishedTaskId, user_id: userId },
          { continuation_started: true, updated_at: new Date().toISOString() },
        );
        return;
      }
    } catch {
      // Fall through to starting a continuation turn if live injection is unavailable.
    }

    // 2. No active run is currently executing — fall back to starting a follow-up turn once the batch is done.
    const lockKey = `${userId}:${sessionId}:${parentRunId || finishedTaskId}`;
    if (continuationLocks.has(lockKey)) return;
    continuationLocks.add(lockKey);
    let tasks: any[];
    try {
      if (parentRunId) {
        tasks = await db.select("advanced_chat_subagent_tasks", {
          user_id: userId,
          session_id: sessionId,
          parent_run_id: parentRunId,
        });
        const unnotified = tasks.filter((t) => t.continuation_started !== true && t.status !== "cancelled");
        if (!unnotified.length || tasks.some((t) => ["queued", "running"].includes(String(t.status)))) return;
        tasks = unnotified;
        await db.update(
          "advanced_chat_subagent_tasks",
          { user_id: userId, session_id: sessionId, parent_run_id: parentRunId },
          { continuation_started: true, updated_at: new Date().toISOString() },
        );
      } else {
        const latest: any = await db.selectOne("advanced_chat_subagent_tasks", { id: finishedTaskId, user_id: userId });
        if (!latest || latest.continuation_started === true || latest.status === "cancelled") return;
        tasks = [latest];
        await db.update(
          "advanced_chat_subagent_tasks",
          { id: finishedTaskId, user_id: userId },
          { continuation_started: true, updated_at: new Date().toISOString() },
        );
      }
    } finally {
      continuationLocks.delete(lockKey);
    }

    const source: any = await db.selectOne("advanced_chat_sessions", { id: sessionId, user_id: userId });
    if (!source) return;

    const summary = tasks.map(formatTask).join("\n\n");
    const notification = `[Sub-agent Callback] Delegated sub-agents have finished. Review their results and continue the conversation.\n\n${summary}`;

    try {
      await chat.complete(userId, {
        sessionId,
        model: String(source.model_name ?? ""),
        messages: [{ role: "user", content: notification }],
        userChannelId: Number(source.user_channel_id) || undefined,
        stream: false,
        maxTokens: Number(source.max_tokens) || undefined,
        temperature: source.temperature == null ? undefined : Number(source.temperature),
        reasoningEffort: String(source.reasoning_effort ?? ""),
        mode: String(source.run_mode ?? "chat"),
        disabledToolGroups: JSON.parse(String(source.disabled_tool_groups ?? "[]")),
      } as ChatInput);
    } catch (error) {
      const targetFilter = parentRunId
        ? { user_id: userId, session_id: sessionId, parent_run_id: parentRunId }
        : { id: finishedTaskId, user_id: userId };
      await db.update(
        "advanced_chat_subagent_tasks",
        targetFilter,
        {
          error: `Continuation failed: ${error instanceof Error ? error.message : String(error)}`,
          updated_at: new Date().toISOString(),
        },
      );
    }
  };

  const runTask = (
    userId: number,
    source: any,
    taskRow: {
      id: string;
      session_id: string;
      subsession_id: string;
      parent_run_id: string;
      task: string;
      context: string;
      model: string;
    },
    isFollowUp = false,
  ) => {
    const controller = new AbortController();
    controllers.set(taskRow.id, controller);
    const timeoutMs = Math.max(1000, Number(cfg.taskTimeoutMs) || 600000);
    const timer = setTimeout(() => controller.abort(new Error("Sub-agent timed out")), timeoutMs);

    void (async () => {
      try {
        await db.update(
          "advanced_chat_subagent_tasks",
          { id: taskRow.id, user_id: userId },
          { status: "running", error: "", updated_at: new Date().toISOString(), finished_at: null },
        );

        const prompt = isFollowUp
          ? [taskRow.context ? `Additional context:\n${taskRow.context}` : "", taskRow.task].filter(Boolean).join("\n\n")
          : [
              "You are a focused sub-agent. You have access to tools to inspect files, run commands, or gather information as needed. Complete the task concisely and accurately.",
              taskRow.context ? `Preset context:\n${taskRow.context}` : "",
              `Task:\n${taskRow.task}`,
            ]
              .filter(Boolean)
              .join("\n\n");

        const runMode = String(cfg.defaultMode || source.run_mode || "assistant");
        const result = await chat.complete(
          userId,
          {
            sessionId: taskRow.subsession_id,
            visible: false,
            model: taskRow.model || String(source.model_name ?? ""),
            messages: [{ role: "user", content: prompt }],
            userChannelId: Number(source.user_channel_id) || undefined,
            stream: false,
            maxTokens: Number(source.max_tokens) || undefined,
            temperature: source.temperature == null ? undefined : Number(source.temperature),
            reasoningEffort: String(source.reasoning_effort ?? ""),
            mode: runMode,
            connectorDeviceId: source.connector_device_id ? String(source.connector_device_id) : undefined,
            connectorWorkspacePath: source.connector_workspace_path ? String(source.connector_workspace_path) : undefined,
            connectorApprovalMode: source.connector_approval_mode ? String(source.connector_approval_mode) : undefined,
            disabledToolGroups: Array.isArray(cfg.disabledToolGroups) ? cfg.disabledToolGroups : [],
          } as ChatInput,
          { signal: controller.signal },
        );

        await db.update(
          "advanced_chat_subagent_tasks",
          { id: taskRow.id, user_id: userId },
          {
            status: "completed",
            result: String(result.message.content ?? "").slice(0, Math.max(1, Number(cfg.resultMaxChars) || 20000)),
            updated_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
          },
        );
      } catch (error) {
        const isCancelled = controller.signal.aborted && String(controller.signal.reason) === "cancelled";
        await db.update(
          "advanced_chat_subagent_tasks",
          { id: taskRow.id, user_id: userId },
          {
            status: isCancelled ? "cancelled" : "failed",
            error: isCancelled ? "Cancelled by user" : error instanceof Error ? error.message : String(error),
            updated_at: new Date().toISOString(),
            finished_at: new Date().toISOString(),
          },
        );
      } finally {
        clearTimeout(timer);
        controllers.delete(taskRow.id);
      }

      await notifyMainChat(userId, taskRow.session_id, taskRow.parent_run_id, taskRow.id).catch(() => undefined);
    })();
  };

  const createOrReuse = async (userId: number, sessionId: string, parentRunId: string, input: Record<string, unknown>) => {
    const maxConcurrent = Math.max(1, Number(cfg.maxConcurrentPerUser) || 3);
    const maxPerRun = Math.max(1, Number(cfg.maxTasksPerRun) || 6);
    const active: any[] = await db.select("advanced_chat_subagent_tasks", { user_id: userId, status: "running" });
    if (active.length >= maxConcurrent) throw Error("Subagent concurrency limit reached");

    const source: any = await db.selectOne("advanced_chat_sessions", { id: sessionId, user_id: userId });
    if (!source) throw Error("Chat session not found");

    const taskText = String(input.task ?? "").trim();
    if (!taskText) throw Error("task is required");

    const existingId = String(input.subagent_id ?? "").trim();
    const context = String(input.context ?? "").trim();
    const now = new Date().toISOString();

    if (existingId) {
      const existing: any = await db.selectOne("advanced_chat_subagent_tasks", { id: existingId, user_id: userId });
      if (!existing) throw Error(`Sub-agent ${existingId} not found`);
      if (["queued", "running"].includes(String(existing.status))) {
        throw Error(`Sub-agent ${existingId} is currently running`);
      }
      const subsessionId = String(existing.subsession_id || `subsession-${randomUUID()}`);
      const model = String(input.model ?? "").trim() || String(existing.model ?? "") || String(cfg.defaultModel ?? "").trim() || String(source.model_name ?? "");
      await db.update(
        "advanced_chat_subagent_tasks",
        { id: existingId, user_id: userId },
        {
          subsession_id: subsessionId,
          parent_run_id: parentRunId,
          task: taskText,
          context: context || existing.context || "",
          model,
          status: "queued",
          error: "",
          continuation_started: false,
          updated_at: now,
          finished_at: null,
        },
      );
      const updated = {
        ...existing,
        subsession_id: subsessionId,
        parent_run_id: parentRunId,
        task: taskText,
        context,
        model,
        status: "queued",
      } as SubagentTaskRecord;
      runTask(userId, source, updated, true);
      return { record: updated, reused: true };
    }

    if (parentRunId) {
      const runTasks: any[] = await db.select("advanced_chat_subagent_tasks", {
        user_id: userId,
        session_id: sessionId,
        parent_run_id: parentRunId,
      });
      if (runTasks.length >= maxPerRun) throw Error("Subagent task limit for this run reached");
    }

    const model = String(input.model ?? "").trim() || String(cfg.defaultModel ?? "").trim() || String(source.model_name ?? "");
    const id = `sub-${randomUUID()}`;
    const subsessionId = `subsession-${randomUUID()}`;
    const title = String(input.title ?? "").trim() || taskText.slice(0, Math.max(1, Number(cfg.defaultTitleMaxChars) || 80));

    const record: SubagentTaskRecord = {
      id,
      user_id: userId,
      session_id: sessionId,
      subsession_id: subsessionId,
      parent_run_id: parentRunId,
      title,
      task: taskText,
      context,
      model,
      status: "queued",
      result: "",
      error: "",
      continuation_started: false,
      created_at: now,
      updated_at: now,
      finished_at: null,
    };

    await db.create("advanced_chat_subagent_tasks", record as any);
    runTask(userId, source, record, false);
    return { record, reused: false };
  };

  // Register tools on advanced-chat so main agent can delegate, reuse, and inspect sub-agents
  chat.registerTool({
    name: "delegate_subagent",
    description:
      "Run an independent background sub-agent with full tool access for a focused task, or reuse an existing sub-agent by passing subagent_id to continue its conversation. Returns immediately; results are injected into the main chat once finished.",
    parameters: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "The focused task or follow-up instruction for the sub-agent." },
        subagent_id: { type: "string", description: "Optional existing sub-agent id to reuse its conversation history." },
        title: { type: "string", description: "Optional short title for a new sub-agent task." },
        context: { type: "string", description: "Optional preset or additional context." },
        model: { type: "string", description: "Optional model name override." },
      },
    },
    execute: async (input, context) => {
      const { record, reused } = await createOrReuse(
        context.userId,
        String(context.sessionId ?? ""),
        String(context.runId ?? ""),
        input as Record<string, unknown>,
      );
      return {
        id: record.id,
        title: record.title,
        model: record.model,
        reused,
        task_status: record.status,
        message: reused
          ? "Follow-up dispatched to existing sub-agent. Result will be injected into the main chat once finished."
          : "Sub-agent dispatched in background. Its result will be injected into the main chat once finished.",
      };
    },
  });

  chat.registerTool({
    name: "list_subagents",
    description: "List sub-agent tasks in the current chat session with their status and summary.",
    parameters: { type: "object", properties: {} },
    execute: async (_input, context) => {
      const rows: any[] = await db.select("advanced_chat_subagent_tasks", {
        user_id: context.userId,
        session_id: String(context.sessionId ?? ""),
      });
      return {
        tasks: rows.map((row) => ({
          id: row.id,
          title: row.title,
          model: row.model || "",
          task_status: row.status,
          created_at: row.created_at,
          finished_at: row.finished_at ?? null,
        })),
      };
    },
  });

  chat.registerTool({
    name: "get_subagent_result",
    description: "Get the full status, result, or error of a specific sub-agent task by id.",
    parameters: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "The sub-agent task id." },
      },
    },
    execute: async (input, context) => {
      const id = String((input as Record<string, unknown>).id ?? "").trim();
      const row: any = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: context.userId });
      if (!row) throw Error("Sub-agent not found");
      return {
        id: row.id,
        title: row.title,
        model: row.model || "",
        task_status: row.status,
        result: row.result,
        error: row.error,
        created_at: row.created_at,
        finished_at: row.finished_at ?? null,
      };
    },
  });

  const owner = (session: Session) => session.properties.user as { id?: number } | undefined;

  // List sub-agent tasks (optionally filtered by session_id)
  ctx.route("/api/user/chat-subagents").methods("GET").action(async (session: Session, query: URLSearchParams) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const sessionId = String(query.get("session_id") ?? "").trim();
    const rows: any[] = await db.select("advanced_chat_subagent_tasks", {
      user_id: current.id,
      ...(sessionId ? { session_id: sessionId } : {}),
    });
    rows.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    session.respond(rows, "json");
  });

  // Manually create or reuse a sub-agent task
  ctx.route("/api/user/chat-subagents").methods("POST").action(async (session: Session) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const body = (await session.parseRequestBody().catch(() => ({}))) as Record<string, unknown>;
    const sessionId = String(body.session_id ?? "").trim();
    if (!sessionId) {
      session.status = 400;
      session.respond({ error: "session_id is required" }, "json");
      return;
    }
    try {
      const { record } = await createOrReuse(current.id, sessionId, "", body);
      session.status = 201;
      session.respond(record, "json");
    } catch (error) {
      session.status = 400;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });

  // Send a follow-up message to an existing sub-agent
  ctx.route("/api/user/chat-subagents/:id/message").methods("POST").action(async (session, _params, id) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const row: any = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    if (!row) {
      session.status = 404;
      session.respond({ error: "Sub-agent not found" }, "json");
      return;
    }
    const body = (await session.parseRequestBody().catch(() => ({}))) as Record<string, unknown>;
    try {
      const { record } = await createOrReuse(current.id, row.session_id, "", { ...body, subagent_id: id });
      session.respond(record, "json");
    } catch (error) {
      session.status = 400;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });

  // Get a single sub-agent task
  ctx.route("/api/user/chat-subagents/:id").methods("GET").action(async (session, _params, id) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const row = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    if (!row) {
      session.status = 404;
      session.respond({ error: "Sub-agent not found" }, "json");
      return;
    }
    session.respond(row, "json");
  });

  // Cancel a running/queued sub-agent task
  ctx.route("/api/user/chat-subagents/:id/cancel").methods("POST").action(async (session, _params, id) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const row: any = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    if (!row) {
      session.status = 404;
      session.respond({ error: "Sub-agent not found" }, "json");
      return;
    }
    const ctrl = controllers.get(id);
    if (ctrl) ctrl.abort("cancelled");
    await db.update(
      "advanced_chat_subagent_tasks",
      { id, user_id: current.id },
      { status: "cancelled", error: "Cancelled by user", updated_at: new Date().toISOString(), finished_at: new Date().toISOString() },
    );
    const updated = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    session.respond(updated, "json");
  });

  // Retry a failed/cancelled sub-agent task
  ctx.route("/api/user/chat-subagents/:id/retry").methods("POST").action(async (session, _params, id) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const row: any = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    if (!row) {
      session.status = 404;
      session.respond({ error: "Sub-agent not found" }, "json");
      return;
    }
    const source: any = await db.selectOne("advanced_chat_sessions", { id: row.session_id, user_id: current.id });
    if (!source) {
      session.status = 404;
      session.respond({ error: "Chat session not found" }, "json");
      return;
    }
    const subsessionId = String(row.subsession_id || `subsession-${randomUUID()}`);
    await db.update(
      "advanced_chat_subagent_tasks",
      { id, user_id: current.id },
      { subsession_id: subsessionId, status: "queued", result: "", error: "", continuation_started: false, updated_at: new Date().toISOString(), finished_at: null },
    );
    runTask(
      current.id,
      source,
      {
        id: row.id,
        session_id: row.session_id,
        subsession_id: subsessionId,
        parent_run_id: row.parent_run_id || "",
        task: row.task,
        context: row.context || "",
        model: row.model || "",
      },
      false,
    );
    const updated = await db.selectOne("advanced_chat_subagent_tasks", { id, user_id: current.id });
    session.respond(updated, "json");
  });

  // Delete a sub-agent task
  ctx.route("/api/user/chat-subagents/:id").methods("DELETE").action(async (session, _params, id) => {
    const current = owner(session);
    if (current?.id === undefined) return;
    const ctrl = controllers.get(id);
    if (ctrl) ctrl.abort("cancelled");
    await db.remove("advanced_chat_subagent_tasks", { id, user_id: current.id });
    session.respond({ ok: true }, "json");
  });
}
