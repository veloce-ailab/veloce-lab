import { Context, Schema, Session } from "yumeri";
import { randomUUID, timingSafeEqual } from "node:crypto";
import "@velocelab/dashboard";
import "@velocelab/advanced-chat";
import "@velocelab/database-core";

export const depend = ["database", "dashboard", "advanced-chat"];
export const provide = ["channel"];
interface ChannelIntegration { id?: number; user_id: number; name: string; provider: string; bot_token: string; webhook_secret: string; enabled: boolean; default_model: string; default_device_id?: string | null; default_workspace_path?: string | null; default_workspace_unrestricted?: boolean; default_connector_auto_approve?: boolean; default_connector_command_prefixes?: string; default_agent_key?: string; default_agent_group_id?: string; default_skill_ids?: string; default_context_message_count?: number; reply_mode?: string; trigger_mode?: string; system_prompt?: string; group_configs?: string; advanced_options?: string; last_event_at?: string | null; created_at?: string; updated_at?: string }
interface ChannelMessage { id?: number; integration_id: number; user_id: number; provider: string; external_chat_id: string; external_user_id: string; external_user_name: string; external_message_id: string; direction: string; status: string; content: string; payload: string; error: string; created_at: string }
declare module "@yumerijs/types" { interface Tables { message_channel_integrations: ChannelIntegration; message_channel_messages: ChannelMessage } }

export interface ChannelConfig {
  contextMessageCount: string;
  webhookPayloadMaxBytes: string;
}

export interface ProviderDefinition {
  id: string;
  name: string;
  description?: string;
  plugin_id?: string;
  config?: unknown;
}

export interface WebhookSummary {
  external_chat_id: string;
  external_user_id: string;
  external_user_name: string;
  external_message_id: string;
  content: string;
}

export interface ChannelService {
  enabled(): boolean;
  providers(): ProviderDefinition[];
  normalizeProvider(provider: string): string;
  webhookSummary(provider: string, payload: unknown): WebhookSummary;
}

export const config: Schema<ChannelConfig> = Schema.object({
  contextMessageCount: Schema.string("Default context message count").key("channel.config.contextMessageCount").default(
    "12",
  ),
  webhookPayloadMaxBytes: Schema.string(
    "Maximum webhook payload bytes",
  ).key("channel.config.webhookPayloadMaxBytes").default("1048576"),
});

declare module "yumeri" {
  interface Components {
    channel: ChannelService;
  }
}

const providers: ProviderDefinition[] = [
  { id: "telegram", name: "Telegram" },
  { id: "discord", name: "Discord" },
  { id: "qq", name: "QQ Official Bot" },
  { id: "onebot", name: "OneBot" },
  { id: "weixin", name: "Weixin Bot" },
  { id: "tencent_channel", name: "Tencent Channel Gateway" },
];

function object(value: unknown): Record<string, any> {
  return value && typeof value === "object"
    ? (value as Record<string, any>)
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";
}

function first(...values: unknown[]) {
  for (const value of values) {
    const result = text(value);
    if (result) return result;
  }
  return "";
}

function summary(provider: string, payload: unknown): WebhookSummary {
  const body = object(payload);
  const message = object(body.message ?? body.event ?? body.data);
  const chat = object(message.chat ?? body.chat ?? body.group);
  const sender = object(
    message.from ?? body.sender ?? body.author ?? body.user,
  );
  return {
    external_chat_id: first(
      chat.id,
      body.chat_id,
      body.group_id,
      body.channel_id,
    ),
    external_user_id: first(sender.id, body.user_id, body.sender_id),
    external_user_name: first(
      sender.username,
      sender.nickname,
      sender.name,
      body.username,
    ),
    external_message_id: first(
      message.message_id,
      message.id,
      body.message_id,
      body.id,
    ),
    content: first(message.text, message.content, body.text, body.content),
  };
}

export async function apply(ctx: Context, pluginConfig: ChannelConfig) {
  ctx.i18n({ channel: { config: {
    contextMessageCount: { zh: "默认上下文消息数", en: "Default context message count", ja: "既定のコンテキストメッセージ数" },
    webhookPayloadMaxBytes: { zh: "Webhook 最大负载字节数", en: "Maximum webhook payload bytes", ja: "Webhook 最大ペイロードバイト数" },
  } } });
  const db = ctx.component.database;
  await db.extend("message_channel_integrations", {
    id: { type: "integer", autoIncrement: true },
    user_id: { type: "integer", nullable: false },
    name: { type: "string", nullable: false },
    provider: { type: "string", nullable: false },
    bot_token: { type: "text", nullable: false },
    webhook_secret: { type: "string", nullable: false },
    enabled: { type: "boolean", initial: true },
    default_model: "string",
    default_device_id: "string",
    default_workspace_path: "string",
    default_workspace_unrestricted: { type: "boolean", initial: false },
    default_connector_auto_approve: { type: "boolean", initial: false },
    default_connector_command_prefixes: "text",
    default_agent_key: "string",
    default_agent_group_id: "string",
    default_skill_ids: "text",
    default_context_message_count: { type: "integer", initial: 12 },
    reply_mode: "string",
    trigger_mode: "string",
    system_prompt: "text",
    group_configs: "text",
    advanced_options: "text",
    last_event_at: "timestamp",
    created_at: "timestamp",
    updated_at: "timestamp",
  }, { unique: [["user_id", "name"], "webhook_secret"] });
  await db.extend("message_channel_messages", {
    id: { type: "integer", autoIncrement: true },
    integration_id: { type: "integer", nullable: false },
    user_id: { type: "integer", nullable: false },
    provider: { type: "string", nullable: false },
    external_chat_id: "string",
    external_user_id: "string",
    external_user_name: "string",
    external_message_id: "string",
    direction: "string",
    status: "string",
    content: { type: "text", nullable: false },
    payload: { type: "text", nullable: false },
    error: "text",
    created_at: "timestamp",
  });
  ctx.i18n({ channel: { settings: { zh: "消息通道", en: "Message channels", ja: "メッセージチャンネル" } } });
  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/channel.js", import.meta.url).pathname,
    plugin: "channel",
  });
  ctx.registerComponent("channel", {
    enabled: () => true,
    providers: () => providers.map((provider) => ({ ...provider })),
    normalizeProvider: (provider) =>
      provider.trim().toLowerCase().replaceAll("-", "_"),
    webhookSummary: summary,
  });

  const currentUser = (session: Session) =>
    session.properties.user as { id?: number; is_admin?: boolean } | undefined;
  const requireUser = (session: Session): { id: number; is_admin?: boolean } | null => {
    const user = currentUser(session);
    if (user?.id === undefined) {
      session.status = 401;
      session.respond({ error: "Unauthorized" }, "json");
      return null;
    }
    return { id: user.id, is_admin: user.is_admin };
  };
  const serializeIntegration = (row: ChannelIntegration) => {
    const { bot_token: _token, ...rest } = row;
    return {
      ...rest,
      webhook_path: `/api/message-channels/${encodeURIComponent(row.provider)}/${row.id}/webhook?secret=${encodeURIComponent(row.webhook_secret)}`,
    };
  };
  const secretsMatch = (provided: string, expected: string) => {
    if (!provided || !expected) return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const maxWebhookBytes = Math.max(1024, Number(pluginConfig.webhookPayloadMaxBytes) || 1_048_576);
  const body = async (session: Session) =>
    (await session.parseRequestBody()) as Record<string, unknown>;

  ctx
    .route("/api/user/message-channels/settings")
    .methods("GET")
    .action((session) => {
      session.respond({ enabled: true, providers }, "json");
    });
  ctx
    .route("/api/user/message-channels")
    .methods("GET")
    .action(async (session) => {
      const user = requireUser(session);
      if (!user) return;
      const rows = await db.select("message_channel_integrations", {
        user_id: user.id,
      });
      session.respond(rows.map(serializeIntegration), "json");
    });
  ctx
    .route("/api/user/message-channels")
    .methods("POST")
    .action(async (session) => {
      const user = requireUser(session);
      if (!user) return;
      const input = await body(session);
      const provider = (input.provider ? String(input.provider) : "")
        .trim()
        .toLowerCase();
      if (!providers.some((item) => item.id === provider)) {
        session.status = 400;
        session.respond({ error: "Unsupported provider" }, "json");
        return;
      }
      const now = new Date().toISOString();
      const row = await db.create("message_channel_integrations", {
        user_id: user.id,
        name: String(input.name ?? provider)
          .trim()
          .slice(0, 120),
        provider,
        bot_token: String(input.bot_token ?? ""),
        webhook_secret: randomUUID().replaceAll("-", ""),
        enabled: input.enabled !== false,
        default_device_id: "",
        default_workspace_path: "",
        default_workspace_unrestricted: false,
        default_connector_auto_approve: false,
        default_connector_command_prefixes: "[]",
        default_model: String(input.default_model ?? ""),
        default_agent_key: "default",
        default_agent_group_id: "",
        default_skill_ids: "[]",
        default_context_message_count:
          Number(pluginConfig.contextMessageCount) || 12,
        reply_mode: "mention",
        trigger_mode: "mention",
        system_prompt: "",
        group_configs: "[]",
        advanced_options: "{}",
        created_at: now,
        updated_at: now,
      });
      session.status = 201;
      session.respond(serializeIntegration(row), "json");
    });
  ctx
    .route("/api/user/message-channels/:id")
    .methods("PUT")
    .action(async (session, _params, id) => {
      const user = requireUser(session);
      if (!user) return;
      const existing = await db.selectOne("message_channel_integrations", {
        id: Number(id),
        user_id: user.id,
      });
      if (!existing) {
        session.status = 404;
        session.respond({ error: "Message channel not found" }, "json");
        return;
      }
      const input = await body(session);
      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      for (const key of [
        "name",
        "default_device_id",
        "default_workspace_path",
        "default_model",
        "default_agent_key",
        "default_agent_group_id",
        "reply_mode",
        "trigger_mode",
        "system_prompt",
        "group_configs",
        "advanced_options",
      ]) {
        if (input[key] !== undefined) updates[key] = String(input[key] ?? "");
      }
      if (input.bot_token !== undefined)
        updates.bot_token = String(input.bot_token ?? "");
      if (typeof input.enabled === "boolean") updates.enabled = input.enabled;
      await db.update(
        "message_channel_integrations",
        { id: Number(id), user_id: user.id },
        updates as any,
      );
      const row = await db.selectOne("message_channel_integrations", {
        id: Number(id),
        user_id: user.id,
      });
      if (!row) {
        session.status = 404;
        session.respond({ error: "Message channel not found" }, "json");
        return;
      }
      session.respond(serializeIntegration(row), "json");
    });
  for (const [method, enabled] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    ctx
      .route(`/api/user/message-channels/:id/${method}`)
      .methods("POST")
      .action(async (session, _params, id) => {
        const user = requireUser(session);
        if (!user) return;
        await db.update(
          "message_channel_integrations",
          { id: Number(id), user_id: user.id },
          { enabled, updated_at: new Date().toISOString() },
        );
        session.respond({ success: true, enabled }, "json");
      });
  }
  ctx
    .route("/api/user/message-channels/:id")
    .methods("DELETE")
    .action(async (session, _params, id) => {
      const user = requireUser(session);
      if (!user) return;
      await db.remove("message_channel_messages", {
        integration_id: Number(id),
        user_id: user.id,
      });
      const removed = await db.remove("message_channel_integrations", {
        id: Number(id),
        user_id: user.id,
      });
      if (!removed) session.status = 404;
      session.respond({ success: removed > 0 }, "json");
    });
  ctx
    .route("/api/user/message-channels/:id/messages")
    .methods("GET")
    .action(async (session, params, id) => {
      const user = requireUser(session);
      if (!user) return;
      const limit = Math.min(
        200,
        Math.max(1, Number(params.get("limit") ?? 50) || 50),
      );
      const rows = await db.select("message_channel_messages", {
        integration_id: Number(id),
        user_id: user.id,
      });
      session.respond(rows.slice(-limit), "json");
    });
  ctx
    .route("/api/message-channels/:provider/:id/webhook")
    .methods("POST")
    .action(async (session, params, provider, id) => {
      const headers = (session.client.req?.headers ?? {}) as Record<string, string | string[] | undefined>;
      const contentLength = Number(headers["content-length"] ?? 0);
      if (Number.isFinite(contentLength) && contentLength > maxWebhookBytes) {
        session.status = 413;
        session.respond({ error: "Payload too large" }, "json");
        return;
      }
      const integration = await db.selectOne("message_channel_integrations", {
        id: Number(id),
        provider,
      });
      if (!integration || !integration.enabled) {
        session.status = 404;
        session.respond({ error: "Message channel not found" }, "json");
        return;
      }
      const authHeader = String(headers["authorization"] ?? "").trim();
      const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
      const providedSecret =
        String(headers["x-webhook-secret"] ?? "").trim() ||
        String(headers["x-telegram-bot-api-secret-token"] ?? "").trim() ||
        bearer ||
        String(params.get("secret") ?? "").trim();
      if (!secretsMatch(providedSecret, String(integration.webhook_secret ?? ""))) {
        session.status = 401;
        session.respond({ error: "Invalid webhook secret" }, "json");
        return;
      }
      const payload = await body(session);
      const serializedPayload = JSON.stringify(payload ?? {});
      if (Buffer.byteLength(serializedPayload, "utf8") > maxWebhookBytes) {
        session.status = 413;
        session.respond({ error: "Payload too large" }, "json");
        return;
      }
      const item = summary(provider, payload);
      await db.create("message_channel_messages", {
        integration_id: Number(id),
        user_id: integration.user_id,
        provider,
        external_chat_id: item.external_chat_id,
        external_user_id: item.external_user_id,
        external_user_name: item.external_user_name,
        external_message_id: item.external_message_id,
        direction: "inbound",
        status: "received",
        content: item.content,
        payload: JSON.stringify(payload),
        error: "",
        created_at: new Date().toISOString(),
      });
      await db.update(
        "message_channel_integrations",
        { id: Number(id) },
        {
          last_event_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      );
      const modelName = String(integration.default_model ?? "").trim();
      if (item.content && modelName) {
        try {
          const chat = ctx.component["advanced-chat"];
          const result = await chat.complete(integration.user_id, {
            sessionId: `channel-${integration.id}-${item.external_chat_id || "direct"}`,
            model: modelName,
            userChannelId: Number(integration.id),
            messages: [
              {
                role: "user",
                content: item.content,
              },
            ],
            stream: false,
          });
          const answer = String(result.message?.content ?? "").trim();
          if (answer) {
            await db.create("message_channel_messages", {
              integration_id: Number(id),
              user_id: integration.user_id,
              provider,
              external_chat_id: item.external_chat_id,
              external_user_id: item.external_user_id,
              external_user_name: "assistant",
              external_message_id: "",
              direction: "outbound",
              status: "generated",
              content: answer,
              payload: JSON.stringify({ run_id: result.runId }),
              error: "",
              created_at: new Date().toISOString(),
            });
          }
        } catch (error) {
          await db.create("message_channel_messages", {
            integration_id: Number(id),
            user_id: integration.user_id,
            provider,
            external_chat_id: item.external_chat_id,
            external_user_id: item.external_user_id,
            external_user_name: "assistant",
            external_message_id: "",
            direction: "outbound",
            status: "failed",
            content: "",
            payload: "{}",
            error: error instanceof Error ? error.message : String(error),
            created_at: new Date().toISOString(),
          });
        }
      }
      session.respond({ ok: true }, "json");
    });
}
