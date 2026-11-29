import { Context, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/database-core";

export const depend = ["database", "dashboard"];
export const optional = ["statusbar"];
export const provide = ["uptime"];
interface StatusMonitor { id?: number; name: string; target_url: string; check_type: string; method: string; interval_seconds: number; retention_hours: number; enabled: boolean; last_status: string; last_latency_ms: number; last_status_code: number; last_message: string; last_checked_at?: string | null; created_at: string; updated_at: string }
interface StatusCheck { monitor_id: number; status: string; latency_ms: number; status_code: number; message: string; checked_at: string; created_at: string }
declare module "@yumerijs/types" { interface Tables { status_monitors: StatusMonitor; status_checks: StatusCheck } }

export interface StatisticsContribution {
  summary?: Record<string, number | string>;
  series?: Array<Record<string, number | string>>;
}
export interface StatisticsProvider {
  id: string;
  get(userId: number, from: string, to: string): Promise<StatisticsContribution>;
}
export interface StatisticsService {
  register(provider: StatisticsProvider): () => void;
  collect(userId: number, from: string, to: string): Promise<{ from: string; to: string; summary: Record<string, number | string>; series: Array<Record<string, number | string>>; components: string[] }>;
}

export interface UptimeService {
  list(): Promise<Record<string, unknown>[]>;
  statistics: StatisticsService;
}

declare module "yumeri" {
  interface Components { uptime: UptimeService; }
}

export async function apply(ctx: Context) {
  ctx.i18n("uptime.settings", { zh: "统计信息", en: "Statistics", ja: "統計" });
  const statusbar = (ctx.getComponent?.("statusbar") ?? (ctx.component as Record<string, unknown>)?.statusbar) as {
    register(item: Record<string, unknown>): () => void;
    update(id: string, patch: Record<string, unknown>): void;
  } | undefined;
  if (statusbar) {
    const startedAt = Date.now();
    const formatUptime = () => {
      const mins = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
      if (mins < 60) return `运行 ${mins}m`;
      return `运行 ${Math.floor(mins / 60)}h${mins % 60}m`;
    };
    const dispose = statusbar.register({
      id: "uptime.runtime",
      align: "right",
      order: 40,
      icon: "clock",
      text: formatUptime(),
      tooltip: "服务运行时长",
    });
    ctx.affect(dispose);
    ctx.setInterval(() => statusbar.update("uptime.runtime", { text: formatUptime() }), 30_000);
  }
  const db = ctx.component.database;
  await db.extend("status_monitors", {
    id: { type: "integer", autoIncrement: true },
    name: { type: "string", nullable: false },
    target_url: { type: "string", nullable: false },
    check_type: { type: "string", initial: "http" },
    method: { type: "string", initial: "GET" },
    interval_seconds: { type: "integer", initial: 60 },
    retention_hours: { type: "integer", initial: 168 },
    enabled: { type: "boolean", initial: true },
    last_status: { type: "string", initial: "pending" },
    last_latency_ms: "integer",
    last_status_code: "integer",
    last_message: "string",
    last_checked_at: "timestamp",
    created_at: "timestamp",
    updated_at: "timestamp",
  });
  await db.extend("status_checks", {
    id: { type: "integer", autoIncrement: true },
    monitor_id: { type: "integer", nullable: false },
    status: { type: "string", nullable: false },
    latency_ms: "integer",
    status_code: "integer",
    message: "string",
    checked_at: "timestamp",
    created_at: "timestamp",
  });
  ctx.component.dashboard.addEntry({ dev: new URL("../frontend/index.tsx", import.meta.url).pathname, prod: new URL("./frontend/uptime.js", import.meta.url).pathname, plugin: "uptime" });
  const statisticsProviders = new Map<string, StatisticsProvider>();
  const statistics: StatisticsService = {
    register(provider) {
      statisticsProviders.set(provider.id, provider);
      return () => statisticsProviders.delete(provider.id);
    },
    async collect(userId, from, to) {
      const contributions = await Promise.all([...statisticsProviders.values()].map(async (provider) => ({ id: provider.id, value: await provider.get(userId, from, to) })));
      const summary: Record<string, number | string> = { request_count: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0 };
      const series = new Map<string, Record<string, number | string>>();
      for (const contribution of contributions) {
        for (const [key, value] of Object.entries(contribution.value.summary ?? {})) summary[key] = (Number(summary[key] ?? 0) + Number(value ?? 0));
        for (const point of contribution.value.series ?? []) {
          const date = String(point.date ?? "");
          const current = series.get(date) ?? { date };
          for (const [key, value] of Object.entries(point)) if (key !== "date") current[key] = Number(current[key] ?? 0) + Number(value ?? 0);
          series.set(date, current);
        }
      }
      return { from, to, summary, series: [...series.values()].sort((a, b) => String(a.date).localeCompare(String(b.date))), components: contributions.map((item) => item.id) };
    },
  };
  ctx.registerComponent("statistics", statistics);
  ctx.on("statistics.register", async (provider: StatisticsProvider) => { statistics.register(provider); });
  const statisticsUser = (session: Session) => session.properties.user as { id?: number } | undefined;
  ctx.route("/api/user/usage/statistics").methods("GET").action(async (session, query) => {
    const current = statisticsUser(session);
    if (current?.id === undefined) { session.status = 401; session.respond({ error: "unauthorized" }, "json"); return; }
    const from = String(query.get("from") ?? "").slice(0, 10);
    const to = String(query.get("to") ?? "").slice(0, 10);
    session.respond(await statistics.collect(current.id, from, to), "json");
  });

  const service: UptimeService = {
    list: () => db.select("status_monitors", {} as any),
    statistics,
  };
  ctx.registerComponent("uptime", service);

  const requireAdmin = (session: Session) => {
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
  const readBody = async (session: Session) =>
    (await session.parseRequestBody()) as Record<string, unknown>;

  ctx.route("/api/status").methods("GET").action(async (session) => {
    const monitors = await db.select("status_monitors", { enabled: true } as any);
    const checks = await db.select("status_checks", {} as any);
    session.respond({
      enabled: monitors.length > 0,
      generated_at: new Date().toISOString(),
      monitors: monitors.map((monitor: any) => ({
        id: monitor.id,
        name: monitor.name,
        status: monitor.last_status || "pending",
        latency_ms: Number(monitor.last_latency_ms || 0),
        last_checked_at: monitor.last_checked_at || null,
        uptime: (() => {
          const recent = checks.filter((check: any) => check.monitor_id === monitor.id).slice(-60);
          return recent.length
            ? (recent.filter((check: any) => check.status === "up").length / recent.length) * 100
            : monitor.last_status === "up" ? 100 : 0;
        })(),
        recent_checks: checks.filter((check: any) => check.monitor_id === monitor.id).slice(-60),
      })),
    }, "json");
  });

  ctx.route("/api/admin/status-monitors").methods("GET").action(async (session) => {
    if (!requireAdmin(session)) return;
    const monitors = await service.list();
    const result = await Promise.all(monitors.map(async (monitor: any) => ({
      ...monitor,
      recent_checks: await db.select("status_checks", { monitor_id: monitor.id } as any),
    })));
    session.respond(result, "json");
  });
  ctx.route("/api/admin/status-monitors").methods("POST").action(async (session) => {
    if (!requireAdmin(session)) return;
    const input = await readBody(session);
    const now = new Date().toISOString();
    const monitor = await db.create("status_monitors", {
      name: String(input.name ?? "").trim(),
      target_url: String(input.target_url ?? "").trim(),
      check_type: String(input.check_type ?? "http"),
      method: String(input.method ?? "GET"),
      interval_seconds: Math.max(30, Number(input.interval_seconds ?? 60)),
      retention_hours: Math.max(1, Number(input.retention_hours ?? 168)),
      enabled: input.enabled !== false,
      last_status: "pending",
      last_latency_ms: 0,
      last_status_code: 0,
      last_message: "",
      created_at: now,
      updated_at: now,
    } as any);
    session.status = 201;
    session.respond(monitor, "json");
  });
  ctx.route("/api/admin/status-monitors/:id").methods("PUT").action(async (session, _params, id) => {
    if (!requireAdmin(session)) return;
    const input = await readBody(session);
    const updates = Object.fromEntries(
      ["name", "target_url", "check_type", "method", "interval_seconds", "retention_hours", "enabled"]
        .filter((key) => input[key] !== undefined)
        .map((key) => [key, input[key]]),
    );
    await db.update("status_monitors", { id: Number(id) } as any, { ...updates, updated_at: new Date().toISOString() } as any);
    session.respond(await db.selectOne("status_monitors", { id: Number(id) } as any), "json");
  });
  ctx.route("/api/admin/status-monitors/:id").methods("DELETE").action(async (session, _params, id) => {
    if (!requireAdmin(session)) return;
    await db.remove("status_checks", { monitor_id: Number(id) } as any);
    await db.remove("status_monitors", { id: Number(id) } as any);
    session.respond({ success: true }, "json");
  });
  ctx.route("/api/admin/status-monitors/:id/check").methods("POST").action(async (session, _params, id) => {
    if (!requireAdmin(session)) return;
    const monitor = await db.selectOne("status_monitors", { id: Number(id) } as any) as any;
    if (!monitor) {
      session.status = 404;
      session.respond({ error: "Status monitor not found" }, "json");
      return;
    }
    const started = Date.now();
    let status = "down";
    let statusCode = 0;
    let message = "Request failed";
    try {
      const targetUrl = assertHttpUrl(String(monitor.target_url));
      const response = await fetch(targetUrl, {
        method: String(monitor.method || "GET").toUpperCase() === "HEAD" ? "HEAD" : "GET",
        signal: AbortSignal.timeout(15_000),
      });
      statusCode = response.status;
      status = response.ok ? "up" : "down";
      message = `HTTP ${response.status}`;
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    const now = new Date().toISOString();
    const latency = Date.now() - started;
    await db.update("status_monitors", { id: Number(id) } as any, {
      last_status: status,
      last_latency_ms: latency,
      last_status_code: statusCode,
      last_message: message,
      last_checked_at: now,
      updated_at: now,
    } as any);
    const check = await db.create("status_checks", {
      monitor_id: Number(id),
      status,
      latency_ms: latency,
      status_code: statusCode,
      message,
      checked_at: now,
      created_at: now,
    } as any);
    session.respond(check, "json");
  });
}
