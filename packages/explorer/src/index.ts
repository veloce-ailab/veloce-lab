import { Context, Session } from "yumeri"
import "@velocelab/dashboard"
import "@velocelab/sidebar"
import "@velocelab/connector"
import type { ConnectorService } from "@velocelab/connector"

export const depend = ["dashboard", "sidebar", "connector"]
export const provide = ["explorer"]

export function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({ dev: new URL("../frontend/index.tsx", import.meta.url).pathname, prod: new URL("./frontend/explorer.js", import.meta.url).pathname, plugin: "explorer" })
  const connector = ctx.component.connector as ConnectorService
  const requireUid = (session: Session): number => {
    const id = (session.properties.user as { id?: number } | undefined)?.id
    if (typeof id !== "number" || !Number.isFinite(id)) throw Error("Unauthorized")
    return id
  }
  const body = async (session: Session) => await session.parseRequestBody() as Record<string, unknown>
  const respond = async (session: Session, action: () => Promise<unknown>) => {
    try {
      session.respond(await action(), "json")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      session.status = /^unauthorized$/i.test(message)
        ? 401
        : /outside the workspace|unsupported open action|absolute workspace and path|required|filesystem root|invalid path/i.test(message)
          ? 400
          : /permission denied/i.test(message)
            ? 403
            : 500
      session.respond({ error: message }, "json")
    }
  }
  const validateWorkspaceRoot = (raw: unknown) => {
    const root = String(raw ?? "").trim()
    if (!root) throw Error("A workspace and path are required")
    if (root.includes("\0")) throw Error("Invalid path")
    const normalized = root.replace(/\\/g, "/").replace(/\/+$/, "")
    if (!normalized || /^[a-zA-Z]:$/.test(normalized)) {
      throw Error("Workspace cannot be the filesystem root")
    }
    return root
  }
  const input = (value: Record<string, unknown>) => {
    const root = validateWorkspaceRoot(value.workspace_path)
    const target = String(value.path ?? root).trim()
    if (!target || target.includes("\0")) throw Error("A workspace and path are required")
    return { device_id: String(value.device_id ?? ""), workspace_path: root, path: target }
  }
  ctx.route("/api/explorer/list").methods("GET").action(async (session: Session, query: URLSearchParams) => respond(session, () => connector.execute(requireUid(session), "list_directory", input({ device_id: query.get("device_id"), workspace_path: query.get("workspace_path"), path: query.get("path") }))))
  ctx.route("/api/explorer/search").methods("GET").action(async (session: Session, query: URLSearchParams) => respond(session, async () => {
    const userId = requireUid(session);
    const base = input({ device_id: query.get("device_id"), workspace_path: query.get("workspace_path"), path: query.get("workspace_path") });
    const needle = String(query.get("query") || "").trim().toLowerCase();
    if (needle.length < 2) return { entries: [], truncated: false };
    const queue = [base.path];
    const entries: Array<{ name: string; path: string; type: string; size: number }> = [];
    let visited = 0;
    while (queue.length && visited < 3000 && entries.length < 500) {
      const path = queue.shift()!;
      visited += 1;
      let result: { entries?: Array<{ name: string; path: string; type: string; size: number }> };
      try { result = await connector.execute(userId, "list_directory", { ...base, path }) as typeof result; }
      catch { continue; }
      for (const entry of result.entries ?? []) {
        if (entry.type === "directory") {
          if (!new Set([".git", "node_modules", "dist", ".next", ".cache"]).has(entry.name)) queue.push(entry.path);
        }
        if (entry.name.toLowerCase().includes(needle) || entry.path.toLowerCase().includes(needle)) entries.push(entry);
      }
    }
    return { entries, truncated: queue.length > 0 || visited >= 3000 };
  }))
  ctx.route("/api/explorer/read").methods("GET").action(async (session: Session, query: URLSearchParams) => respond(session, () => connector.execute(requireUid(session), "read_file", input({ device_id: query.get("device_id"), workspace_path: query.get("workspace_path"), path: query.get("path") }))))
  ctx.route("/api/explorer/write").methods("POST").action(async (session: Session) => respond(session, async () => { const userId = requireUid(session); const value = await body(session); return connector.execute(userId, "write_file", { ...input(value), content: String(value.content ?? "") }) }))
  ctx.route("/api/explorer/mkdir").methods("POST").action(async (session: Session) => respond(session, async () => { const userId = requireUid(session); const value = await body(session); return connector.execute(userId, "create_directory", input(value)) }))
  ctx.route("/api/explorer/copy").methods("POST").action(async (session: Session) => respond(session, async () => {
    const userId = requireUid(session);
    const value = await body(session);
    const root = validateWorkspaceRoot(value.workspace_path);
    const sourcePath = String(value.source_path ?? "").trim();
    const targetPath = String(value.target_path ?? "").trim();
    if (!sourcePath || !targetPath || sourcePath.includes("\0") || targetPath.includes("\0")) throw Error("workspace_path, source_path, and target_path are required");
    return connector.execute(userId, "copy_path", {
      device_id: String(value.device_id ?? ""),
      workspace_path: root,
      source_path: sourcePath,
      target_path: targetPath,
      move: value.move === true,
    });
  }))
  ctx.route("/api/explorer/open").methods("POST").action(async (session: Session) => respond(session, async () => { const userId = requireUid(session); const value = await body(session); const action = ["open_file_manager", "open_terminal", "open_vscode"].includes(String(value.action)) ? String(value.action) : ""; if (!action) throw Error("Unsupported open action"); return connector.execute(userId, action, input(value)) }))
}
