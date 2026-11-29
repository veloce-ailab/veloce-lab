import { Context, Database, Session } from "yumeri";
import type { AdapterRegistry } from "@velocelab/adapters";
import { upstreamURL } from "@velocelab/advanced-chat";
import "@velocelab/database-core";
import "@velocelab/dashboard";
import "@velocelab/sidebar";

export const depend = ["database", "dashboard", "sidebar", "advanced-chat", "adapters"];
export const optional = ["statusbar"];
export const provide = ["chat-side-ask"];

interface SideAskMessage {
  role: "user" | "assistant";
  content: string;
}

interface EventSummary {
  seq: number;
  type: string;
  summary: string;
  created_at: string;
}

export interface MainSessionStatusSnapshot {
  session_id: string;
  title: string;
  model_name: string;
  run_mode: string;
  workspace_path: string;
  run_status: "idle" | "queued" | "running" | "completed" | "failed" | "cancelled";
  run_id: string;
  active_run_count: number;
  total_runs: number;
  message_count: number;
  started_at: string;
  finished_at: string;
  elapsed_ms: number;
  error_message: string;
  latest_activity: string;
  recent_events: EventSummary[];
  tasks: Array<{ title: string; status: string }>;
}

function safeJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function truncate(value: string, maxChars: number): string {
  const text = value.trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function summarizeEvent(eventType: string, payload: Record<string, unknown>): string {
  if (eventType === "status") {
    return String(payload.message ?? payload.status ?? "status");
  }
  if (eventType === "tool_call" || eventType === "tool_start") {
    const name = String(payload.name ?? payload.tool_name ?? "tool");
    const args = typeof payload.arguments === "string"
      ? truncate(payload.arguments, 160)
      : payload.arguments ? truncate(JSON.stringify(payload.arguments), 160) : "";
    return args ? `调用工具 ${name}(${args})` : `调用工具 ${name}`;
  }
  if (eventType === "tool_result") {
    const name = String(payload.name ?? payload.tool_name ?? "tool");
    const status = String(payload.status ?? "ok");
    const result = truncate(String(payload.result ?? payload.error ?? ""), 180);
    return `工具 ${name} [${status}]${result ? `: ${result}` : ""}`;
  }
  if (eventType === "operation") {
    const kind = String(payload.kind ?? payload.type ?? "operation");
    const title = String(payload.title ?? payload.name ?? "");
    const status = String(payload.status ?? "");
    return `操作 ${kind}${title ? ` (${title})` : ""}${status ? ` [${status}]` : ""}`;
  }
  if (eventType === "error") {
    return `错误: ${truncate(String(payload.error ?? payload.message ?? ""), 240)}`;
  }
  if (eventType === "done" || eventType === "completed") {
    return "本轮执行完成";
  }
  const msg = String(payload.message ?? payload.delta ?? payload.status ?? "");
  return msg ? `${eventType}: ${truncate(msg, 140)}` : eventType;
}

export async function buildMainSessionSnapshot(
  db: Database,
  userId: number,
  sessionId: string,
): Promise<{ status: MainSessionStatusSnapshot; contextText: string; userChannelId?: number } | undefined> {
  const chatSession: any = await db.selectOne("advanced_chat_sessions", {
    id: sessionId,
    user_id: userId,
  });
  if (!chatSession) return undefined;

  const [runsRaw, messagesRaw, tasksRaw] = await Promise.all([
    db.select("advanced_chat_runs", { session_id: sessionId, user_id: userId }).catch(() => [] as any[]),
    db.select("advanced_chat_messages", { session_id: sessionId, user_id: userId }).catch(() => [] as any[]),
    db.select("advanced_chat_session_tasks", { session_id: sessionId, user_id: userId }).catch(() => [] as any[]),
  ]);

  const runs = [...(runsRaw as any[])].sort((a, b) =>
    String(b.created_at || b.started_at || "").localeCompare(String(a.created_at || a.started_at || "")),
  );
  const messages = [...(messagesRaw as any[])].sort((a, b) => {
    const orderDiff = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });

  const activeRuns = runs.filter((r) => r.status === "running" || r.status === "queued");
  const latestRun = activeRuns[0] ?? runs[0];

  let events: any[] = [];
  if (latestRun?.id) {
    const rawEvents = await db.select("advanced_chat_run_events", {
      run_id: latestRun.id,
      user_id: userId,
    }).catch(() => [] as any[]);
    events = [...(rawEvents as any[])]
      .filter((e) => e.event_type !== "text" && e.event_type !== "reasoning")
      .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  }

  const recentEvents: EventSummary[] = events.slice(-20).map((e) => {
    const payload = safeJson(e.payload);
    return {
      seq: Number(e.seq ?? 0),
      type: String(e.event_type ?? "event"),
      summary: summarizeEvent(String(e.event_type ?? "event"), payload),
      created_at: String(e.created_at ?? ""),
    };
  });

  const runStatus = (latestRun?.status as MainSessionStatusSnapshot["run_status"]) || "idle";
  const startedAt = String(latestRun?.started_at || latestRun?.created_at || "");
  const finishedAt = String(latestRun?.finished_at || "");
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const endMs = finishedAt ? Date.parse(finishedAt) : (runStatus === "running" || runStatus === "queued" ? Date.now() : NaN);
  const elapsedMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;

  let modelName = String(chatSession.model_name || "").trim();
  if (!modelName && chatSession.agent_id) {
    const agent: any = await db.selectOne("advanced_chat_agents", {
      user_id: userId,
      stable_id: String(chatSession.agent_id),
    }).catch(() => undefined);
    if (agent?.default_model) modelName = String(agent.default_model).trim();
  }

  const latestActivity =
    recentEvents.length > 0
      ? recentEvents[recentEvents.length - 1].summary
      : runStatus === "running"
        ? "正在生成回复…"
        : runStatus === "queued"
          ? "排队等待执行…"
          : runStatus === "failed"
            ? truncate(String(latestRun?.error_message || "执行失败"), 160)
            : "";

  const tasks = (tasksRaw as any[]).slice(-10).map((t) => ({
    title: String(t.title || t.description || t.id || ""),
    status: String(t.status || "pending"),
  }));

  const status: MainSessionStatusSnapshot = {
    session_id: sessionId,
    title: String(chatSession.title || "Untitled session"),
    model_name: modelName,
    run_mode: String(chatSession.run_mode || "chat"),
    workspace_path: String(chatSession.connector_workspace_path || ""),
    run_status: runStatus,
    run_id: String(latestRun?.id || ""),
    active_run_count: activeRuns.length,
    total_runs: runs.length,
    message_count: messages.length,
    started_at: startedAt,
    finished_at: finishedAt,
    elapsed_ms: elapsedMs,
    error_message: truncate(String(latestRun?.error_message || ""), 500),
    latest_activity: latestActivity,
    recent_events: recentEvents.slice(-8),
    tasks,
  };

  // Build compact, rich context text for the side-ask model
  const sections: string[] = [];
  sections.push(
    [
      "## 主对话实时状态",
      `- 会话标题: ${status.title}`,
      `- 会话 ID: ${status.session_id}`,
      `- 当前模型: ${status.model_name || "(未设置)"}`,
      `- 运行模式: ${status.run_mode}`,
      ...(status.workspace_path ? [`- 工作区路径: ${status.workspace_path}`] : []),
      `- 当前执行状态: ${status.run_status}${status.elapsed_ms ? ` (耗时 ${(status.elapsed_ms / 1000).toFixed(1)}s)` : ""}`,
      `- 总运行轮次: ${status.total_runs}，活跃运行数: ${status.active_run_count}，总消息数: ${status.message_count}`,
      ...(status.error_message ? [`- 最近错误信息: ${status.error_message}`] : []),
    ].join("\n"),
  );

  if (tasks.length > 0) {
    sections.push(
      "## 主对话任务列表\n" +
        tasks.map((t) => `- [${t.status}] ${truncate(t.title, 160)}`).join("\n"),
    );
  }

  if (recentEvents.length > 0) {
    sections.push(
      "## 最近执行轨迹（最新一次运行）\n" +
        recentEvents.map((e) => `${e.seq}. [${e.type}] ${e.summary}`).join("\n"),
    );
  }

  const recentMessages = messages.slice(-12);
  if (recentMessages.length > 0) {
    const formatted = recentMessages.map((m, idx) => {
      const role = String(m.role || "user");
      const content = truncate(String(m.content || ""), 1000);
      let toolNote = "";
      try {
        const calls = JSON.parse(String(m.tool_calls || "[]"));
        if (Array.isArray(calls) && calls.length > 0) {
          const names = calls.map((c: any) => `${c.name ?? "tool"}(${c.status ?? "ok"})`).join(", ");
          toolNote = `\n  [工具调用: ${truncate(names, 240)}]`;
        }
      } catch {
        // ignore malformed tool_calls
      }
      return `[${idx + 1}] ${role}: ${content || "(空)"}${toolNote}`;
    });
    sections.push("## 主对话最近消息\n" + formatted.join("\n"));
  }

  return {
    status,
    contextText: sections.join("\n\n"),
    userChannelId: chatSession.user_channel_id ? Number(chatSession.user_channel_id) : undefined,
  };
}

export async function resolveModelChannel(
  db: Database,
  modelName: string,
  userChannelId?: number,
): Promise<{ channel: any; upstreamModel: string } | undefined> {
  const trimmed = modelName.trim();
  if (!trimmed) return undefined;
  const [channelsRaw, configsRaw, modelsRaw] = await Promise.all([
    db.select("channels", {}).catch(() => [] as any[]),
    db.select("model_configs", {}).catch(() => [] as any[]),
    db.select("models", {}).catch(() => [] as any[]),
  ]);
  const enabledChannels = (channelsRaw as any[])
    .filter((ch) => ch.enabled !== false && Number(ch.enabled ?? 1) !== 0)
    .sort((a, b) => Number(b.priority ?? 0) - Number(a.priority ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0));

  const preferredChannels = userChannelId
    ? [
        ...enabledChannels.filter((ch) => Number(ch.user_channel_id ?? 0) === userChannelId),
        ...enabledChannels.filter((ch) => Number(ch.user_channel_id ?? 0) !== userChannelId),
      ]
    : enabledChannels;

  const modelRow = (modelsRaw as any[]).find((m) => String(m.model_name || "") === trimmed);
  const channelById = new Map(preferredChannels.map((ch) => [Number(ch.id), ch]));

  const matchingConfigs = (configsRaw as any[])
    .filter((cfg) => cfg.enabled !== false && Number(cfg.enabled ?? 1) !== 0)
    .filter((cfg) =>
      String(cfg.upstream_model_name || "") === trimmed ||
      (modelRow && Number(cfg.model_id) === Number(modelRow.id)),
    )
    .filter((cfg) => channelById.has(Number(cfg.channel_id)));

  for (const ch of preferredChannels) {
    const cfg = matchingConfigs.find((c) => Number(c.channel_id) === Number(ch.id));
    if (cfg) {
      return {
        channel: ch,
        upstreamModel: String(cfg.upstream_model_name || trimmed),
      };
    }
  }
  return undefined;
}

export function buildSideAskSystemPrompt(contextText: string): string {
  return [
    "你是主对话右侧的「侧边问话」助手。",
    "规则：",
    "1. 你只进行纯文本对话与问答，不能调用任何工具，也不能修改主对话、文件或执行命令。",
    "2. 你可以实时看到主对话的执行状况、运行轨迹和最近消息。当用户询问主对话正在做什么、进展如何、为什么报错或想讨论方案时，请直接基于下方实时上下文准确回答。",
    "3. 回答保持清晰、简洁、有针对性。",
    "",
    contextText,
  ].join("\n");
}

export function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    id: "chat-side-ask",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-side-ask.js", import.meta.url).pathname,
    plugin: "chat-side-ask",
  });

  const db = ctx.component.database as Database;
  const adapters = ctx.component.adapters as AdapterRegistry;

  const statusbar = (
    (ctx.getCore() as unknown as { getComponent?: (name: string) => unknown }).getComponent?.("statusbar")
    ?? (ctx.component as unknown as Record<string, unknown>)?.statusbar
  ) as { register(item: Record<string, unknown>): () => void } | undefined;
  if (statusbar) {
    const dispose = statusbar.register({
      id: "chat-side-ask.entry",
      align: "right",
      order: 22,
      icon: "message-circle",
      text: "侧边问话",
      tooltip: "打开侧边问话标签页（纯对话，感知主对话执行状态）",
      action: { kind: "sidebar-tab", tabType: "side-ask", label: "侧边问话" },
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

  ctx.route("/api/user/chat-side-ask/status").methods("GET").action(async (session: Session, query: URLSearchParams) => {
    const user = requireUser(session);
    if (!user) return;
    const sessionId = String(query.get("session_id") ?? "").trim();
    if (!sessionId) {
      session.status = 400;
      session.respond({ error: "session_id is required" }, "json");
      return;
    }
    const snapshot = await buildMainSessionSnapshot(db, user.id, sessionId);
    if (!snapshot) {
      session.status = 404;
      session.respond({ error: "session not found" }, "json");
      return;
    }
    session.respond(snapshot.status, "json");
  });

  ctx.route("/api/user/chat-side-ask/ask").methods("POST").action(async (session: Session) => {
    const user = requireUser(session);
    if (!user) return;
    const body = (await session.parseRequestBody().catch(() => ({}))) as Record<string, unknown>;
    const sessionId = String(body.session_id ?? "").trim();
    if (!sessionId) {
      session.status = 400;
      session.respond({ error: "session_id is required" }, "json");
      return;
    }
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const sideMessages: SideAskMessage[] = rawMessages
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        role: (item.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
        content: String(item.content ?? "").trim(),
      }))
      .filter((item) => item.content.length > 0)
      .slice(-24);

    if (!sideMessages.length || sideMessages[sideMessages.length - 1].role !== "user") {
      session.status = 400;
      session.respond({ error: "A user message is required" }, "json");
      return;
    }

    const snapshot = await buildMainSessionSnapshot(db, user.id, sessionId);
    if (!snapshot) {
      session.status = 404;
      session.respond({ error: "session not found" }, "json");
      return;
    }

    const modelName = snapshot.status.model_name || String(body.model ?? "").trim();
    if (!modelName) {
      session.status = 400;
      session.respond({ error: "主对话尚未选择模型，请先在主对话中选择一个模型" }, "json");
      return;
    }

    const resolved = await resolveModelChannel(db, modelName, snapshot.userChannelId);
    if (!resolved) {
      session.status = 404;
      session.respond({ error: `未找到模型 "${modelName}" 对应的可用渠道` }, "json");
      return;
    }

    const wantStream = body.stream !== false && Boolean(session.client.res);
    const systemPrompt = buildSideAskSystemPrompt(snapshot.contextText);
    const built = adapters.build({
      channelType: resolved.channel.type,
      model: resolved.upstreamModel,
      apiKey: resolved.channel.api_key || "",
      stream: wantStream,
      messages: sideMessages,
      system: systemPrompt,
      tools: [],
    });
    if (!built) {
      session.status = 500;
      session.respond({ error: `渠道类型 "${resolved.channel.type}" 缺少适配器` }, "json");
      return;
    }

    const url = upstreamURL(resolved.channel.base_url, built.urlPath);
    const headers: Record<string, string> = {
      ...built.headers,
      ...(wantStream ? { Accept: "text/event-stream" } : {}),
    };

    if (wantStream && session.client.res) {
      const res = session.client.res;
      const controller = new AbortController();
      const onClose = () => controller.abort();
      session.client.req?.once("close", onClose);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      session.responseHandled = true;
      const writeEvent = (event: string, data: Record<string, unknown>) => {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      try {
        writeEvent("status", { status: snapshot.status, model: modelName });
        const upstream = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(built.body),
          signal: controller.signal,
        });
        if (!upstream.ok) {
          const errText = await upstream.text().catch(() => "");
          writeEvent("error", { error: truncate(errText || `Upstream HTTP ${upstream.status}`, 500) });
          res.end();
          return;
        }
        let fullText = "";
        const isSSE = upstream.headers.get("content-type")?.includes("text/event-stream") === true;
        if (isSSE) {
          await adapters.stream(resolved.channel.type, upstream, (delta) => {
            if (!delta) return;
            fullText += delta;
            writeEvent("delta", { delta });
          });
        } else {
          const text = await upstream.text();
          let data: unknown = text;
          try { data = JSON.parse(text); } catch { /* plain text */ }
          const parsed = adapters.parse(resolved.channel.type, data);
          fullText = String(parsed?.content ?? "");
          if (fullText) writeEvent("delta", { delta: fullText });
        }
        writeEvent("done", { content: fullText, model: modelName });
      } catch (error) {
        if (!controller.signal.aborted) {
          writeEvent("error", { error: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        session.client.req?.off("close", onClose);
        if (!res.writableEnded) res.end();
      }
      return;
    }

    try {
      const upstream = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(built.body),
      });
      if (!upstream.ok) {
        const errText = await upstream.text().catch(() => "");
        session.status = 502;
        session.respond({ error: truncate(errText || `Upstream HTTP ${upstream.status}`, 500) }, "json");
        return;
      }
      const text = await upstream.text();
      let data: unknown = text;
      try { data = JSON.parse(text); } catch { /* plain text */ }
      const parsed = adapters.parse(resolved.channel.type, data);
      session.respond({
        content: String(parsed?.content ?? ""),
        model: modelName,
        status: snapshot.status,
      }, "json");
    } catch (error) {
      session.status = 502;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });
}
