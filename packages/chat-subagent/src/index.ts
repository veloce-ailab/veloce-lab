import { randomUUID } from "node:crypto";
import { Context, Database, Schema, Session } from "yumeri";
import "@velocelab/advanced-chat";
import type { AdvancedChatService, ChatInput } from "@velocelab/advanced-chat";

export const depend = ["database", "dashboard", "advanced-chat"];
export const provide = ["chat-subagent"];

export interface ChatSubagentConfig {
  maxConcurrentPerUser: string;
  maxTasksPerRun: string;
  taskTimeoutMs: string;
  autoContinueMainChat: boolean;
  disabledToolGroups: string[];
  resultMaxChars: string;
  defaultTitleMaxChars: string;
}

export const config: Schema<ChatSubagentConfig> = Schema.object({
  maxConcurrentPerUser: Schema.string("Maximum concurrent subagents per user").key("chat-subagent.config.maxConcurrentPerUser").default("3"),
  maxTasksPerRun: Schema.string("Maximum subagents per main run").key("chat-subagent.config.maxTasksPerRun").default("6"),
  taskTimeoutMs: Schema.string("Subagent timeout milliseconds").key("chat-subagent.config.taskTimeoutMs").default("600000"),
  autoContinueMainChat: Schema.boolean("Continue the main chat after subagents finish").key("chat-subagent.config.autoContinueMainChat").default(true),
  disabledToolGroups: Schema.array(Schema.string("Tool group")).key("chat-subagent.config.disabledToolGroups").default(["workspace", "web"]),
  resultMaxChars: Schema.string("Maximum stored subagent result characters").key("chat-subagent.config.resultMaxChars").default("20000"),
  defaultTitleMaxChars: Schema.string("Default subagent title length").key("chat-subagent.config.defaultTitleMaxChars").default("80"),
});

export interface SubagentTaskRecord {
  id: string;
  user_id: number;
  session_id: string;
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

  const continueAfterAll = async (userId: number, sessionId: string, parentRunId: string) => {
    if (!parentRunId || !cfg.autoContinueMainChat) return;
    const tasks: any[] = await db.select("advanced_chat_subagent_tasks", {
      user_id: userId,
      session_id: sessionId,
      parent_run_id: parentRunId,
    });
    if (!tasks.length || tasks.some((task) => ["queued", "running"].includes(String(task.status)))) return;
    const parent: any = await db.selectOne("advanced_chat_runs", { id: parentRunId, user_id: userId });
    if (!parent || parent.status !== "completed" || tasks.some((task) => task.continuation_started === true)) return;

    await db.update(
      "advanced_chat_subagent_tasks",
      { user_id: userId, session_id: sessionId, parent_run_id: parentRunId },
      { continuation_started: true, updated_at: new Date().toISOString() },
    );

    const source: any = await db.selectOne("advanced_chat_sessions", { id: sessionId, user_id: userId });
    if (!source) return;

    const summary = tasks
      .map((task) => `## ${task.title} (${task.status})\n${task.result || task.error || "No result"}`)
      .join("\n\n");
    const notification = `All delegated sub-agents have finished. Review their results and continue the conversation.\n\n${summary}`;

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
      await db.update(
        "advanced_chat_subagent_tasks",
        { user_id: userId, session_id: sessionId, parent_run_id: parentRunId },
        {
          error: `Continuation failed: ${error instanceof Error ? error.message : String(error)}`,
          updated_at: new Date().toISOString(),
        },
      );
    }
  };

  const runTask = (userId: number, source: any, taskRow: { id: string; session_id: string; parent_run_id: string; task: string; context: string; model: string }) => {
    const controller = new AbortController();
    controllers.set(taskRow.id, controller);
    const timeoutMs = Math.max(1000, Number(cfg.taskTimeoutMs) || 600000);
    const timer = setTimeout(() => controller.abort(new Error("Sub-agent timed out")), timeoutMs);

    void (async () => {
      await db.update(
        "advanced_chat_subagent_tasks",
        { id: taskRow.id, user_id: userId },
        { status: "running", error: "", updated_at: new Date().toISOString(), finished_at: null },
      );

      try {
        const prompt = [
          "You are a focused sub-agent. Do not assume a persona or retain conversation history.",
          taskRow.context ? `Preset context:\n${taskRow.context}` : "",
          `Task:\n${taskRow.task}`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const result = await chat.complete(
          userId,
          {
            sessionId: `subsession-${randomUUID()}`,
            visible: false,
            model: taskRow.model || String(source.model_name ?? ""),
            messages: [{ role: "user", content: prompt }],
            userChannelId: Number(source.user_channel_id) || undefined,
            stream: false,
            maxTokens: Number(source.max_tokens) || undefined,
            temperature: source.temperature == null ? undefined : Number(source.temperature),
            reasoningEffort: String(source.reasoning_effort ?? ""),
            mode: "chat",
            disabledToolGroups: cfg.disabledToolGroups,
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

      await continueAfterAll(userId, taskRow.session_id, taskRow.parent_run_id);
    })();
  };

  const create = async (userId: number, sessionId: string, parentRunId: string, input: Record<string, unknown>) => {
    const maxConcurrent = Math.max(1, Number(cfg.maxConcurrentPerUser) || 3);
    const maxPerRun = Math.max(1, Number(cfg.maxTasksPerRun) || 6);
    const active: any[] = await db.select("advanced_chat_subagent_tasks", { user_id: userId, status: "running" });
    if (active.length >= maxConcurrent) throw Error("Subagent concurrency limit reached");

    if (parentRunId) {
      const runTasks: any[] = await db.select("advanced_chat_subagent_tasks", {
        user_id: userId,
        session_id: sessionId,
        parent_run_id: parentRunId,
      });
      if (runTasks.length >= maxPerRun) throw Error("Subagent task limit for this run reached");
    }

    const source: any = await db.selectOne("advanced_chat_sessions", { id: sessionId, user_id: userId });
    if (!source) throw Error("Chat session not found");

    const taskText = String(input.task ?? "").trim();
    if (!taskText) throw Error("task is required");

    const context = String(input.context ?? "").trim();
    const model = String(input.model ?? "").trim() || String(source.model_name ?? "");
    const now = new Date().toISOString();
    const id = `sub-${randomUUID()}`;
    const title = String(input.title ?? "").trim() || taskText.slice(0, Math.max(1, Number(cfg.defaultTitleMaxChars) || 80));

    const record: SubagentTaskRecord = {
      id,
      user_id: userId,
      session_id: sessionId,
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
    runTask(userId, source, record);
    return record;
  };

  // Register tools on advanced-chat so main agent can delegate and inspect sub-agents
  chat.registerTool({
    name: "delegate_subagent",
    description:
      "Run an independent background sub-agent for a focused task. It has no persona or chat history; provide only needed preset context. Returns immediately with a task id; multiple calls run in parallel.",
    parameters: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "The focused task instruction for the sub-agent." },
        title: { type: "string", description: "Optional short title for the sub-agent task." },
        context: { type: "string", description: "Optional preset context needed by the sub-agent." },
        model: { type: "string", description: "Optional model name override." },
      },
    },
    execute: async (input, context) => {
      const created = await create(
        context.userId,
        String(context.sessionId ?? ""),
        String(context.runId ?? ""),
        input as Record<string, unknown>,
      );
      return { id: created.id, title: created.title, status: created.status };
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
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        created_at: row.created_at,
        finished_at: row.finished_at ?? null,
      }));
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
        status: row.status,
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

  // Manually create & start a sub-agent task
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
      const created = await create(current.id, sessionId, "", body);
      session.status = 201;
      session.respond(created, "json");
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
    if (ctrl) {
      ctrl.abort("cancelled");
    }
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
    await db.update(
      "advanced_chat_subagent_tasks",
      { id, user_id: current.id },
      { status: "queued", result: "", error: "", continuation_started: false, updated_at: new Date().toISOString(), finished_at: null },
    );
    runTask(current.id, source, {
      id: row.id,
      session_id: row.session_id,
      parent_run_id: row.parent_run_id || "",
      task: row.task,
      context: row.context || "",
      model: row.model || "",
    });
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
