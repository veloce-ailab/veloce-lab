import { Context, Database, Session } from "yumeri";
import type { AdapterRegistry, ChannelBalanceResult } from "@velocelab/adapters";
import "@velocelab/database-core";
import "@velocelab/dashboard";
import "@velocelab/statusbar";

export const depend = ["database", "dashboard", "statusbar", "adapters"];
export const provide = ["quota-monitor"];

export interface ChannelQuotaEntry extends ChannelBalanceResult {
  id: number;
  name: string;
  type: string;
  enabled: boolean;
}

interface ChannelRow {
  id?: number;
  name?: string;
  type?: string;
  base_url?: string;
  api_key?: string;
  plugin_config?: string;
  enabled?: boolean | number;
  priority?: number;
}

declare module "@yumerijs/types" {
  interface Tables {
    channels: ChannelRow;
  }
}

const CACHE_TTL_MS = 30_000;

function parsePluginConfig(raw: unknown): Record<string, unknown> {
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

export function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    id: "quota-monitor",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/quota-monitor.js", import.meta.url).pathname,
    plugin: "quota-monitor",
  });

  const db = ctx.component.database as Database;
  const adapters = ctx.component.adapters as AdapterRegistry;

  let cached: { updatedAt: number; updated_at: string; channels: ChannelQuotaEntry[] } | null = null;

  const queryAllChannelBalances = async (forceRefresh: boolean) => {
    const now = Date.now();
    if (!forceRefresh && cached && now - cached.updatedAt < CACHE_TTL_MS) {
      return { channels: cached.channels, updated_at: cached.updated_at };
    }
    let rows: ChannelRow[] = [];
    try {
      rows = (await db.select("channels", {})) as ChannelRow[];
    } catch {
      rows = [];
    }
    const enabledRows = rows
      .filter((ch) => ch.enabled !== false && Number(ch.enabled ?? 1) !== 0)
      .sort((a, b) => Number(b.priority ?? 0) - Number(a.priority ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0));

    const results: ChannelQuotaEntry[] = await Promise.all(
      enabledRows.map(async (ch) => {
        const result = await adapters.fetchBalance({
          channelType: String(ch.type ?? ""),
          baseUrl: String(ch.base_url ?? ""),
          apiKey: String(ch.api_key ?? ""),
          pluginConfig: parsePluginConfig(ch.plugin_config),
        });
        return {
          id: Number(ch.id ?? 0),
          name: String(ch.name || `#${ch.id}`),
          type: String(ch.type || "unknown"),
          enabled: true,
          ...result,
        };
      }),
    );

    const updated_at = new Date().toISOString();
    cached = { updatedAt: now, updated_at, channels: results };
    return { channels: results, updated_at };
  };

  ctx.registerComponent("quota-monitor", {
    queryBalances: (forceRefresh = false) => queryAllChannelBalances(forceRefresh),
  });

  ctx.route("/api/user/quota-monitor/balances").methods("GET").action(async (session: Session, query: URLSearchParams) => {
    const current = session.properties.user as { id?: number } | undefined;
    if (current?.id === undefined) {
      session.status = 401;
      session.respond({ error: "unauthorized" }, "json");
      return;
    }
    const forceRefresh = query.get("refresh") === "1" || query.get("refresh") === "true";
    const data = await queryAllChannelBalances(forceRefresh);
    session.respond(data, "json");
  });
}
