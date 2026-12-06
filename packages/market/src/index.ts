import { Context, Schema, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/user";
import { createRegistryClient, RegistryError, type MarketConfig } from "./registry.js";
import { translations } from "./i18n.js";
import { createPackageOperations, type MarketLoader } from "./package-operations.js";
import { isInstanceAction, packageActions, type PackageAction, type RegistryPackage } from "./types.js";

export const depend = ["dashboard", "user"];
export const provide = ["market"];
export const config: Schema<MarketConfig> = Schema.object({
  registryBaseUrl: Schema.string("Plugin registry base URL").key("market.config.registry").default("https://registry.veloce.flweb.cn"),
  requestTimeoutMs: Schema.number("Request timeout in milliseconds").key("market.config.timeout").default(12_000),
  maxResponseBytes: Schema.number("Maximum registry response bytes").key("market.config.maxBytes").default(2 * 1024 * 1024),
});

export function apply(ctx: Context, cfg: MarketConfig) {
  const registry = createRegistryClient(cfg);
  const packages = createPackageOperations(() => ctx.getCore().loader as unknown as MarketLoader | undefined);
  ctx.affect(() => { registry.dispose(); packages.dispose(); });
  ctx.i18n(translations);
  ctx.component.dashboard.addEntry({
    id: "market",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/market.js", import.meta.url).pathname,
    plugin: "market",
  });

  const respond = async (session: Session, level: number, load: (canManage: boolean) => Promise<unknown>) => {
    const user = ctx.component.user.require(session, level);
    if (!user) return;
    try {
      session.respond(await load(ctx.component.user.canAccess(user, 100)), "json");
    } catch (error) {
      session.status = error instanceof RegistryError ? error.status : 502;
      session.respond({ error: error instanceof RegistryError ? error.message : "Registry request failed" }, "json");
    }
  };
  ctx.route("/api/market/packages").methods("GET").action((session: Session) => respond(session, 10, async (admin) => {
    const inspection = packages.inspect();
    const locals = inspection.localPackages();
    let remote;
    try { remote = await registry.list(); } catch (error) {
      if (!locals.length) throw error;
    }
    const items = new Map(locals.map((item) => [item.name, item]));
    for (const item of remote?.packages ?? []) items.set(item.name, { ...item, ...inspection.state(item.name, item) });
    const access = packages.availability();
    const configAccess = packages.availability(true);
    return {
      version: 1, registry: remote?.registry ?? cfg.registryBaseUrl, updatedAt: remote?.updatedAt ?? "",
      count: items.size, packages: [...items.values()], registryUnavailable: !remote,
      canManage: admin && access.available, canConfigure: admin && configAccess.available,
      managementReason: !admin ? "Administrator permission is required" : configAccess.reason ?? access.reason,
    };
  }));
  ctx.route("/api/market/package").methods("GET").action((session: Session, query: URLSearchParams) => respond(session, 10, async () => {
    const name = query.get("name") ?? "";
    const inspection = packages.inspect();
    let item: RegistryPackage;
    try { item = await registry.detail(name); } catch (error) {
      item = inspection.localPackage(name);
      if (!item) throw error;
    }
    if (!item.localOnly) Object.assign(item, inspection.state(name, item));
    return { ...item, installedDependencies: inspection.installedDependencies(name) };
  }));
  ctx.route("/api/market/package/action").methods("POST").action((session: Session) => respond(session, 100, async () => {
    let body: { name?: unknown; action?: unknown; version?: unknown; instanceId?: unknown };
    try { body = await session.parseRequestBody() as typeof body; } catch { throw new RegistryError(400, "Invalid request body"); }
    const action = body?.action as PackageAction;
    if (typeof body?.name !== "string" || !packageActions.includes(action) || body.version !== undefined) throw new RegistryError(400, "Invalid package action");
    if (body.instanceId !== undefined && (typeof body.instanceId !== "string" || !body.instanceId || !isInstanceAction(action))) throw new RegistryError(400, "Invalid instance ID for this action");
    const name = body.name;
    const result = await packages.execute(action, name, () => registry.detail(name), body.instanceId as string | undefined);
    // Match Yumeri's managed-worker restart convention. Active package operations
    // finish even if this plugin is unloaded; interrupting npm is not a rollback.
    setTimeout(() => process.exit(10), 500);
    return result;
  }));
}
