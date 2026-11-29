import { Context, Database, Session } from "yumeri";
import type { Channel, Model, ModelConfig } from "./types.js";
interface TokenLog { channel_id?: number; input_tokens?: number; output_tokens?: number; cost?: string | number; }
import "@velocelab/dashboard";
import "@velocelab/database-core";
import type { AdapterRegistry } from "@velocelab/adapters";
import { ensureTables } from "./tables.js";
import { applyChannelModels, buildPreview, fetchUpstreamModelNames, parseModelNames, resolveSyncTargets, toSyncChannel } from "./sync.js";

declare module "@yumerijs/types" {
  interface Tables { channels: Channel; models: Model; model_configs: ModelConfig; token_logs: TokenLog; }
}

export const depend = ["database", "dashboard", "adapters"];
export const provide = ["channel-admin"];

export async function apply(ctx: Context) {
  ctx.i18n("channelAdmin.settings", { zh: "AI 服务商与模型", en: "AI providers and models", ja: "AIサービスとモデル" });
  ctx.i18n("channelAdmin.settingsGroup", { zh: "智能体", en: "Agents", ja: "エージェント" });
  ctx.component.dashboard.addEntry({ dev: new URL("../frontend/index.tsx", import.meta.url).pathname, prod: new URL("./frontend/channel-admin.js", import.meta.url).pathname, plugin: "channel-admin" });
  const db = ctx.component.database as Database;
  await ensureTables(db);
  const adapters = ctx.component.adapters as AdapterRegistry;
  const channels = {
    list: async () => db.select("channels", {}),
    findById: (id: number) => db.selectOne("channels", { id }),
    create: (data: Omit<Channel, "id" | "created_at" | "updated_at">) => db.create("channels", { ...data, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    update: async (id: number, data: Partial<Channel>) => { await db.update("channels", { id }, { ...data, updated_at: new Date().toISOString() }); return db.selectOne("channels", { id }); },
    delete: (id: number) => db.remove("channels", { id }),
  };
  const models = { list: () => db.select("models", {}) };
  const admin = (session: Session) => {
    const user = session.properties.user as { id?: number; is_admin?: boolean } | undefined;
    if (!user) {
      session.status = 401;
      session.respond({ error: "Authorization is required" }, "json");
      return false;
    }
    if (!user.is_admin) {
      session.status = 403;
      session.respond({ error: "Forbidden" }, "json");
      return false;
    }
    return true;
  };
  const assertHttpUrl = (raw: string) => {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw Error("Only http and https URLs are allowed");
    }
    return parsed.toString();
  };
  const userID = (session: Session) =>
    (session.properties.user as { id?: number } | undefined)?.id;
  const body = async (session: Session) =>
    (await session.parseRequestBody()) as Record<string, unknown>;
  ctx.registerComponent("channel-admin", {
    list: () => channels.list(),
  });
  ctx.route("/api/channel-adapters").methods("GET").action(async (session) => {
    if (!admin(session)) return;
    session.respond(adapters.names(), "json");
  });
  ctx.route("/api/channel-adapter-configurations").methods("GET").action(async (session) => {
    if (!admin(session)) return;
    session.respond(adapters.configurations(), "json");
  });
  ctx.route("/api/channel-usage").methods("GET").action(async (session) => {
    if (!admin(session)) return;
    const channelRows = await channels.list();
     let logs: TokenLog[] = [];
     try { logs = await db.select("token_logs", {}) as TokenLog[]; } catch { /* billing is optional */ }
    session.respond({ upstream_channels: channelRows.map((channel) => {
      const rows = logs.filter((row: TokenLog) => row.channel_id === channel.id);
      const input = rows.reduce((sum: number, row: TokenLog) => sum + Number(row.input_tokens || 0), 0);
      const output = rows.reduce((sum: number, row: TokenLog) => sum + Number(row.output_tokens || 0), 0);
      return { id: channel.id, name: channel.name, request_count: rows.length, input_tokens: input, output_tokens: output, total_tokens: input + output, total_cost: rows.reduce((sum: number, row: TokenLog) => sum + Number(row.cost || 0), 0).toString() };
    }) }, "json");
  });
  ctx.route("/api/channels/:id/health").methods("POST").action(async (session, _params, id) => {
    if (!admin(session)) return;
    const channel = await channels.findById(Number(id));
    if (!channel) { session.status = 404; session.respond({ error: "Channel not found" }, "json"); return; }
    const checkedAt = new Date().toISOString();
    try {
      const targetUrl = assertHttpUrl(channel.base_url.replace(/\/$/, ""));
      const response = await fetch(targetUrl, {
        headers: channel.api_key ? { Authorization: `Bearer ${channel.api_key}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      const status = response.ok ? "up" : "down";
      await channels.update(channel.id!, {
        last_health_checked_at: checkedAt,
        last_health_status: status,
        consecutive_failures: response.ok ? 0 : (channel.consecutive_failures ?? 0) + 1,
        last_failure_at: response.ok ? null : checkedAt,
        last_failure_reason: response.ok ? "" : `health check returned HTTP ${response.status}`,
      } as any);
      session.respond({ ok: response.ok, status: response.status, health_status: status }, "json");
    } catch (error) {
      await channels.update(channel.id!, {
        last_health_checked_at: checkedAt,
        last_health_status: "down",
        consecutive_failures: (channel.consecutive_failures ?? 0) + 1,
        last_failure_at: checkedAt,
        last_failure_reason: error instanceof Error ? error.message : String(error),
      } as any);
      session.status = 502;
      session.respond({ error: "Health check failed", health_status: "down" }, "json");
    }
  });
  ctx.route("/api/channels").methods("GET").action(async (session) => {
    if (!admin(session)) return;
    session.respond(await channels.list(), "json");
  });
  ctx.route("/api/channels").methods("POST").action(async (session) => {
    if (!admin(session)) return;
    const input = await body(session);
    const channel = await channels.create({
      user_channel_id: Number(input.user_channel_id ?? 0) || null,
      name: String(input.name ?? "").trim(),
      type: String(input.type ?? "openai").trim(),
      base_url: String(input.base_url ?? "").trim(),
      api_key: String(input.api_key ?? ""),
      plugin_config: String(input.plugin_config ?? "{}"),
      multiplier: String(input.multiplier ?? "1"),
      priority: Number(input.priority ?? 1),
      weight: Number(input.weight ?? 1),
      enabled: input.enabled !== false,
      price_sync_enabled: input.price_sync_enabled === true,
      price_sync_cron: String(input.price_sync_cron ?? ""),
      consecutive_failures: 0,
      last_failure_reason: "",
      auto_disabled_reason: "",
      last_health_status: "unknown",
    } as any);
    session.status = 201;
    session.respond(channel, "json");
  });
  ctx.route("/api/channels/:id").methods("PUT").action(async (session, _params, id) => {
    if (!admin(session)) return;
    const input = await body(session);
    const updates = Object.fromEntries(
      ["name", "type", "base_url", "api_key", "plugin_config", "multiplier", "priority", "weight", "enabled", "price_sync_enabled", "price_sync_cron"]
        .filter((key) => input[key] !== undefined)
        .map((key) => [key, input[key]]),
    );
    session.respond(await channels.update(Number(id), updates as Partial<Channel>), "json");
  });
  ctx.route("/api/channels/:id").methods("DELETE").action(async (session, _params, id) => {
    if (!admin(session)) return;
    await channels.delete(Number(id));
    session.respond({ success: true }, "json");
  });
  ctx.route("/api/channels/:id/models").methods("GET").action(async (session, _params, id) => {
    if (!admin(session)) return;
    const rows = await db.select("model_configs", { channel_id: Number(id) });
    const modelRows = await models.list();
    session.respond(rows.map((row) => ({
      ...row,
      model_name: modelRows.find((item) => item.id === row.model_id)?.model_name ?? row.upstream_model_name,
      provider: modelRows.find((item) => item.id === row.model_id)?.provider ?? "",
    })), "json");
  });
  ctx.route("/api/channels/:id/models").methods("POST").action(async (session, _params, id) => {
    if (!admin(session)) return;
    const input = await body(session);
    const now = new Date().toISOString();
    const row = await db.create("model_configs", {
      channel_id: Number(id), model_id: Number(input.model_id ?? 0),
      upstream_model_name: String(input.upstream_model_name ?? input.model_name ?? ""),
      max_context_tokens: Math.max(1, Number(input.max_context_tokens ?? 1000000) || 1000000),
      input_price: String(input.input_price ?? "0"), output_price: String(input.output_price ?? "0"),
      enabled: input.enabled !== false, created_at: now, updated_at: now,
    } as any);
    session.status = 201;
    session.respond(row, "json");
  });
  ctx.route("/api/channel-models/:id").methods("PUT").action(async (session, _params, id) => {
    if (!admin(session)) return;
    const input = await body(session);
    const updates = Object.fromEntries(["upstream_model_name", "input_price", "output_price", "enabled", "max_context_tokens"].filter((key) => input[key] !== undefined).map((key) => [key, key === "max_context_tokens" ? Math.max(1, Number(input[key]) || 1000000) : input[key]]));
    await db.update("model_configs", { id: Number(id) }, { ...updates, updated_at: new Date().toISOString() } as any);
    session.respond(await db.selectOne("model_configs", { id: Number(id) }), "json");
  });
  ctx.route("/api/channel-models/:id").methods("DELETE").action(async (session, _params, id) => {
    if (!admin(session)) return;
    await db.remove("model_configs", { id: Number(id) });
    session.respond({ success: true }, "json");
  });
  // Model list sync: preview the upstream list, then bind what was selected.
  ctx.route("/api/models/sync/preview").methods("POST").action(async (session) => {
    if (!admin(session)) return;
    const input = await body(session);
    const channel = toSyncChannel(await channels.findById(Number(input.channel_id ?? 0)));
    if (!channel) { session.status = 404; session.respond({ error: "Channel not found" }, "json"); return; }
    const targets = resolveSyncTargets(String(input.format ?? "auto"), String(input.path ?? ""), channel.type, String(input.auth_format ?? ""));
    if ("error" in targets) { session.status = 400; session.respond({ error: targets.error }, "json"); return; }
    try {
      const { names, source } = await fetchUpstreamModelNames(channel, targets);
      session.respond(await buildPreview(db, channel, source, names), "json");
    } catch (error) {
      session.status = 502;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });
  // Same preview from a payload the browser fetched: the server may be unable
  // to reach the upstream (or the upstream may refuse requests from it).
  ctx.route("/api/models/sync/preview/browser").methods("POST").action(async (session) => {
    if (!admin(session)) return;
    const input = await body(session);
    const channel = toSyncChannel(await channels.findById(Number(input.channel_id ?? 0)));
    if (!channel) { session.status = 404; session.respond({ error: "Channel not found" }, "json"); return; }
    const names = parseModelNames(input.payload);
    if (!names.length) { session.status = 400; session.respond({ error: "payload did not contain a model list" }, "json"); return; }
    const source = String(input.source ?? "").trim() || "browser";
    session.respond(await buildPreview(db, channel, source, names), "json");
  });
  ctx.route("/api/models/sync/apply").methods("POST").action(async (session) => {
    if (!admin(session)) return;
    const input = await body(session);
    const channel = toSyncChannel(await channels.findById(Number(input.channel_id ?? 0)));
    if (!channel) { session.status = 404; session.respond({ error: "Channel not found" }, "json"); return; }
    const items = Array.isArray(input.models) ? (input.models as Array<Record<string, unknown>>) : [];
    if (!items.length) { session.status = 400; session.respond({ error: "no models selected" }, "json"); return; }
    const result = await applyChannelModels(db, channel, items);
    if (result.error) { session.status = 500; session.respond({ error: result.error, results: [result] }, "json"); return; }
    session.respond({ results: [result] }, "json");
  });
  // The upstream catalog the chat model picker and the agent editors read:
  // enabled channels with the models they may serve. Ported from
  // old/internal/api/admin.go `ChannelAPI.Catalog`, which was registered at
  // `GET /api/user/catalog`; without it the picker had nothing to offer even
  // though the channels had models.
  ctx.route("/api/user/catalog").methods("GET").action(async (session) => {
    if (userID(session) === undefined) {
      session.status = 401;
      session.respond({ error: "Authorization is required" }, "json");
      return;
    }
    const [channelRows, configs, catalogModels] = await Promise.all([
      channels.list(),
      db.select("model_configs", {}),
      models.list(),
    ]);
    const enabledChannels = (channelRows as Channel[])
      .filter((channel) => channel.enabled !== false)
      // Byte order, matching the old `ORDER BY name ASC`.
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    const byID = new Map((catalogModels as Model[]).map((model) => [Number(model.id), model]));
    session.respond(enabledChannels.map((channel) => {
      const names = new Set<string>();
      const icons: Record<string, string> = {};
      for (const config of configs as ModelConfig[]) {
        if (Number(config.channel_id) !== Number(channel.id) || config.enabled === false) continue;
        const model = byID.get(Number(config.model_id));
        if (!model || model.enabled === false) continue;
        const name = String(model.model_name ?? "").trim();
        if (!name) continue;
        names.add(name);
        const icon = String(model.provider_icon_url ?? "").trim();
        if (icon) icons[name] = icon;
      }
      return {
        id: channel.id,
        name: channel.name,
        enabled: true,
        models: [...names].sort(),
        model_icons: icons,
        // The old API also returned per-model video billing configs. This build's
        // `models` table has no such column (billing is out of scope), so the map
        // stays empty rather than inventing entries.
        video_billing_configs: {},
      };
    }), "json");
  });
}
