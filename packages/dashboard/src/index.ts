import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import { Context, Core, Schema, Service, Session, Logger } from "yumeri";
import { startDashboardDevServer, type DashboardDevServer } from "./dev.js";
import { dashboardAssetPath } from "./asset-path.js";

const logger = new Logger("dashboard");
export const depend: string[] = [];
export const provide = ["dashboard"];

export interface DashboardConfig {
  /**
   * Serve the frontend from source through an embedded Vite server. Defaults to
   * on when running from TypeScript sources or when `NODE_ENV=development`, and
   * off in compiled production runs (`dist/index.js` or `NODE_ENV=production`).
   */
  dev?: boolean;
}
/** Stable URL every built plugin bundle imports the shared runtime from. */
const runtimePath = "/dashboard-client.js";
export const config: Schema<DashboardConfig> = Schema.object<DashboardConfig>({
  dev: Schema.boolean("从源码提供前端，而不是使用构建产物").key("dashboard.config.dev"),
});

export interface DashboardAsset { id: string; file: string; mime?: string; plugin?: string; data?: Record<string, unknown>; dev?: boolean; }
export interface DashboardEntry { id?: string; dev?: string | string[]; prod: string | string[]; plugin?: string; data?: Record<string, unknown>; }
export interface DashboardEntryHandle { id: string; remove(): void; }
export interface DashboardManifestFile { id: string; url: string; mime?: string; }
export interface DashboardManifestEntry { id: string; plugin?: string; data?: Record<string, unknown>; files: DashboardManifestFile[]; }
export interface DashboardManifest {
  revision: string;
  entries: DashboardManifestEntry[];
  /** Legacy flat asset view kept for older dashboard clients. */
  assets: Array<DashboardManifestFile & { plugin?: string; data?: Record<string, unknown> }>;
  i18n: Record<string, Record<string, string>>;
}
export interface DashboardService {
  addEntry(entry: DashboardEntry): DashboardEntryHandle;
  removeEntry(id: string): boolean;
}

interface DashboardEntryState {
  id: string;
  plugin?: string;
  data?: Record<string, unknown>;
  assets: DashboardAsset[];
  prodAssets: DashboardAsset[];
  handle: DashboardEntryHandle;
}
interface DashboardState { assets: DashboardAsset[]; entries: Map<string, DashboardEntryState>; revision: number; development: boolean; }
const states = new WeakMap<Core, DashboardState>();
/** The development server this application of the plugin started, if any. */
const devServers = new WeakMap<Core, Promise<DashboardDevServer | undefined>>();
// Source reloads replace this module. Keep the listening server with the core
// so the next Dashboard can reattach before Vite's WebSocket reconnects.
const devHttpServer = Symbol.for("@velocelab/dashboard/dev-http-server");

const runningFromSource = /\.tsx?$/i.test(fileURLToPath(import.meta.url));
function defaultDevelopmentMode(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (process.env.NODE_ENV === "development") return true;
  return runningFromSource;
}

function stateFor(context: Context): DashboardState {
  const core = context.getCore();
  const existing = states.get(core);
  if (existing) return existing;
  const state: DashboardState = { assets: [], entries: new Map(), revision: 0, development: defaultDevelopmentMode() };
  states.set(core, state);
  return state;
}

function absoluteFile(file: string) {
  return dashboardAssetPath(file);
}

function anyExists(files: string[]) {
  return files.some((file) => existsSync(absoluteFile(file)));
}

/** Expand a built entry that was emitted as a directory into its files. */
function expandBuild(files: string[]) {
  return files.flatMap((file) => {
    const absolute = absoluteFile(file);
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) return [file];
    return ["index.js", "style.css"].map((name) => path.join(file, name)).filter((name) => existsSync(name));
  });
}

function mimeFor(file: string): string | undefined {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };
  return types[path.extname(file).toLowerCase()];
}

export class Dashboard extends Service implements DashboardService {
  private readonly state: DashboardState;
  private readonly context: Context;

  constructor(context: Context) {
    super(context);
    this.context = context;
    this.state = stateFor(context);
  }

  private registerAsset(asset: DashboardAsset): DashboardAsset {
    const file = absoluteFile(asset.file);
    const value: DashboardAsset = { ...asset, file, mime: asset.mime ?? mimeFor(file), id: asset.id || createHash("md5").update(file).digest("hex") };
    this.state.assets.push(value);
    return value;
  }

  addEntry(entry: DashboardEntry): DashboardEntryHandle {
    // Plugins register both forms: the sources they are written in and the
    // bundle a build produces. Which one is served follows the mode, and the
    // build is always kept as a fallback so production (or a dev run where Vite
    // is unavailable) never serves raw `.tsx` sources to the browser.
    const sources = (entry.dev ? (Array.isArray(entry.dev) ? entry.dev : [entry.dev]) : []).map(absoluteFile);
    const builds = (Array.isArray(entry.prod) ? entry.prod : [entry.prod]).map(absoluteFile);
    const hasSources = sources.length > 0 && anyExists(sources);
    const hasBuild = builds.length > 0 && anyExists(builds);
    const expandWithCss = (input: string[]) => {
      const result = [...input];
      for (const file of [...result]) {
        if (!/\.js$/i.test(file)) continue;
        const css = file.replace(/\.js$/i, ".css");
        if (existsSync(css) && !result.includes(css)) result.push(css);
      }
      return result;
    };
    const servingSources = hasSources && (this.state.development || !hasBuild);
    const prodFiles = hasBuild ? expandWithCss(expandBuild(builds)) : [];
    const devFiles = servingSources ? expandWithCss(sources) : [];
    const primaryFiles = servingSources ? devFiles : prodFiles;
    if (!primaryFiles.length) throw new Error("Dashboard entry has no files");
    const id = entry.id ?? entry.plugin ?? createHash("md5").update(primaryFiles.join("\0")).digest("hex");
    this.removeEntry(id);
    const registerFiles = (files: string[], isDev: boolean, suffix: string) =>
      files.map((file, index) => this.registerAsset({
        id: `${id}${suffix}-${index}`,
        file,
        // Every dashboard entry is a JavaScript module. Mark the primary bundle
        // explicitly so production module loading never depends on platform path
        // extension inference; companion stylesheets still use mimeFor().
        mime: index === 0 ? "application/javascript; charset=utf-8" : mimeFor(file),
        plugin: entry.plugin,
        data: entry.data,
        dev: isDev,
      }));
    const prodAssets = prodFiles.length ? registerFiles(prodFiles, false, servingSources ? "-prod" : "") : [];
    const assets = servingSources ? registerFiles(devFiles, true, "") : prodAssets;
    const ownedAssets = servingSources ? [...assets, ...prodAssets] : prodAssets;
    const handle: DashboardEntryHandle = {
      id,
      remove: () => {
        const current = this.state.entries.get(id);
        if (!current || current.handle !== handle) return;
        this.state.entries.delete(id);
        ownedAssets.forEach((asset) => {
          const index = this.state.assets.indexOf(asset);
          if (index >= 0) this.state.assets.splice(index, 1);
        });
        this.state.revision += 1;
      },
    };
    this.state.entries.set(id, { id, plugin: entry.plugin, data: entry.data, assets, prodAssets, handle });
    this.state.revision += 1;
    this.context.affect(handle.remove);
    return handle;
  }

  removeEntry(id: string): boolean {
    const entry = this.state.entries.get(id);
    if (!entry) return false;
    entry.handle.remove();
    return true;
  }
}

declare module "yumeri" { interface Components { dashboard: DashboardService; } }

export function apply(ctx: Context, pluginConfig?: DashboardConfig) {
  ctx.i18n({ dashboard: { config: { dev: { zh: "从源码提供前端，而不是使用构建产物", en: "Serve the frontend from source instead of the build", ja: "ビルドではなくソースからフロントエンドを配信" } } } });
  const state = stateFor(ctx);
  state.development = typeof pluginConfig?.dev === "boolean" ? pluginConfig.dev : defaultDevelopmentMode();
  ctx.registerService("dashboard", Dashboard);
  const core = ctx.getCore() as Core & { [devHttpServer]?: HttpServer };
  // The plugin runs from `dist` after a build and from `src` in development, so
  // the package root is the parent of either and the build output is under it.
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const webRoot = path.join(packageRoot, "dist", "web");
  const devServerFor = (req?: IncomingMessage) => {
    if (!state.development) return;
    const pending = devServers.get(core);
    if (pending) return pending;
    const server = (req?.socket as { server?: HttpServer } | undefined)?.server ?? core[devHttpServer];
    if (!server?.listening) return;
    core[devHttpServer] = server;
    const started = startDashboardDevServer({ packageRoot, server, runtimePath, logger });
    devServers.set(core, started);
    return started;
  };
  if (state.development) {
    void devServerFor();
    ctx.on("plugin-reloaded", async () => {
      (await devServers.get(core))?.notifyManifestChanged();
    });
  }

  /**
   * What the shell may know before anyone signs in. It describes the dashboard
   * rather than the installation, so it lives here; the authentication page and
   * the top bar read it without a session.
   */
  ctx.route("/api/public/settings").methods("GET").action((session: Session) => {
    session.respond(
      {
        backend_version: "0.1.0",
        site_name: "Veloce Lab",
        edition: "community",
        community_enabled: true,
      },
      "json",
    );
  });
  ctx.route("/api/dashboard/manifest").methods("GET").action(async (session: Session) => {
    const dev = await devServerFor(session.client.req as IncomingMessage | undefined);
    const entries = [...state.entries.values()].map((entry) => {
      // Only serve source files when Vite is actually running; otherwise fall
      // back to the prebuilt production assets so the browser never receives
      // raw `.tsx` source code.
      const chosen = dev ? entry.assets : (entry.prodAssets.length ? entry.prodAssets : entry.assets);
      return {
        id: entry.id,
        plugin: entry.plugin,
        data: entry.data,
        files: chosen.map(({ id, mime, file, dev: isSource }) => ({
          id,
          mime,
          url: isSource && dev ? dev.url(file) : `/api/static/plugin?file=${encodeURIComponent(id)}`,
        })),
      };
    });
    const assets = entries.flatMap((entry) => entry.files.map((file) => ({ ...file, plugin: entry.plugin, data: entry.data })));
    const manifest: DashboardManifest = {
      revision: String(state.revision),
      entries,
      assets,
      i18n: ctx.getCore().i18n?.all?.() ?? {},
    };
    session.respond(manifest, "json");
  });
  ctx.route("/api/static/plugin").methods("GET").action(async (session: Session, query: URLSearchParams) => {
    const id = query.get("file") ?? "";
    const asset = state.assets.find((item) => item.id === id);
    if (!asset || !existsSync(asset.file)) {
      session.status = 404;
      session.respond({ error: "Static plugin file not found" }, "json");
      return;
    }
    const dev = await devServerFor(session.client.req as IncomingMessage | undefined);
    if (asset.dev && dev) {
      // A source is only meaningful once it has been compiled.
      session.status = 302;
      session.head.Location = dev.url(asset.file);
      session.respond("", "plain");
      return;
    }
    // Browsers reject ES module imports served as text/plain. The entry manifest
    // carries an explicit module MIME, with extension inference as a fallback
    // for companion CSS and other registered static assets.
    session.setMime(asset.mime ?? mimeFor(asset.file) ?? "application/octet-stream");
    session.sendFile(asset.file);
  });
  ctx.route("root").methods("GET").action(async (session: Session) => {
    const req = session.client.req as IncomingMessage | undefined;
    const res = session.client.res;
    try {
      const dev = await devServerFor(req);
      if (dev && req && res) {
        if (await dev.handle(req, res)) {
          // The development server writes the response itself; without this the
          // core would write a second time and end the process.
          session.responseHandled = true;
          return;
        }
        // Documents are rendered from source too, so the application itself is
        // reloaded as it is edited.
        if (!path.extname(session.pathname)) {
          try {
            const document = await dev.document();
            session.setMime("text/html; charset=utf-8");
            session.head["Cache-Control"] = "no-store";
            session.respond(document, "plain");
            return;
          } catch (error) {
            logger.warn(`Dashboard development document unavailable, serving the build instead: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      const requested = session.pathname === "/" ? "index.html" : session.pathname.replace(/^\//, "");
      const safe = requested.includes("..") ? "index.html" : requested;
      const file = path.resolve(webRoot, safe);
      if (existsSync(file) && statSync(file).isFile()) {
        const mime = mimeFor(file);
        if (mime) session.setMime(mime);
        // The shared runtime is referenced by a stable URL from every plugin bundle.
        // Do not let browsers keep an incompatible runtime after an upgrade.
        const maxAge = safe === runtimePath.replace(/^\//, "") || safe === "index.html" ? 0 : 3600;
        session.file(file, { maxAge, etag: true });
      } else if (path.extname(safe)) {
        session.status = 404;
        session.respond("Not found", "plain");
      } else {
        const fallback = path.resolve(webRoot, "index.html");
        if (!existsSync(fallback)) {
          session.status = 503;
          session.respond("Dashboard build not found. Run build before starting in production mode.", "plain");
          return;
        }
        session.setMime("text/html; charset=utf-8");
        session.file(fallback, { maxAge: 0, etag: true });
      }
    } catch (error) {
      // This route is the last stop for every path. Answering is what keeps a
      // single failure from ending the process, since the core cannot write a
      // response once one has started.
      logger.error(`Dashboard could not answer ${session.pathname}: ${error instanceof Error ? error.message : String(error)}`);
      if (res && !res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Dashboard error");
        return;
      }
      session.status = 500;
      session.respond("Dashboard error", "plain");
    }
  });
}

/**
 * Yumeri unloads a plugin before applying it again, which runs the effects its
 * context recorded — the `addEntry` registrations among them. The development
 * server is not a context effect, so it is taken down here instead.
 */
export async function disable(ctx: Context) {
  const core = ctx.getCore();
  const pending = devServers.get(core);
  if (!pending) return;
  devServers.delete(core);
  try {
    const dev = await pending;
    if (!dev) return;
    await dev.close();
    logger.info("Dashboard development server detached");
  } catch (error) {
    logger.warn(`Dashboard development server did not shut down cleanly: ${error instanceof Error ? error.message : String(error)}`);
  }
}
