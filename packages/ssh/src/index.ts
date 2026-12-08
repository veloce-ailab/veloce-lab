import { Context, Session } from "yumeri";
import type { AdvancedChatService } from "@velocelab/advanced-chat";
import "@velocelab/dashboard";
import "@velocelab/sidebar";
import { SSHConnectionManager, type PersistedSSHConnection, type SSHConnectionInfo } from "./manager.js";

export type { PersistedSSHConnection, SSHCommandLog, SSHConnectOptions, SSHConnectionInfo, SSHConnectionStore } from "./manager.js";
export { SSHConnectionManager } from "./manager.js";

export const depend = ["database", "dashboard", "sidebar", "advanced-chat"];
export const provide = ["ssh"];

export interface SSHService {
  manager: SSHConnectionManager;
  list(userId: number): SSHConnectionInfo[];
  disconnect(userId: number, connectionId: string): boolean;
}

declare module "yumeri" {
  interface Components {
    ssh: SSHService;
  }
}

export async function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    id: "ssh",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/ssh.js", import.meta.url).pathname,
    plugin: "ssh",
  });

  const db = ctx.component.database as {
    extend(table: string, columns: Record<string, unknown>, options?: Record<string, unknown>): Promise<void>;
    select(table: string, query: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    selectOne(table: string, query: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
    create(table: string, data: Record<string, unknown>): Promise<unknown>;
    update(table: string, query: Record<string, unknown>, data: Record<string, unknown>): Promise<unknown>;
    remove(table: string, query: Record<string, unknown>): Promise<unknown>;
  };
  await db.extend("ssh_connections", {
    id: { type: "string", primary: true },
    user_id: { type: "integer", nullable: false },
    label: { type: "string", nullable: false },
    host: { type: "string", nullable: false },
    port: { type: "integer", initial: 22 },
    username: { type: "string", nullable: false },
    password: { type: "string", initial: "" },
    private_key: { type: "text", initial: "" },
    passphrase: { type: "string", initial: "" },
    cwd: { type: "string", initial: "" },
    created_at: { type: "string", nullable: false },
  });

  const chat = ctx.component["advanced-chat"] as AdvancedChatService;
  const manager = new SSHConnectionManager({
    store: {
      loadAll: async () => {
        const rows = await db.select("ssh_connections", {});
        return rows as unknown as PersistedSSHConnection[];
      },
      upsert: async (record) => {
        const existing = await db.selectOne("ssh_connections", { id: record.id });
        if (existing) {
          await db.update("ssh_connections", { id: record.id }, {
            label: record.label,
            host: record.host,
            port: record.port,
            username: record.username,
            password: record.password || "",
            private_key: record.private_key || "",
            passphrase: record.passphrase || "",
            cwd: record.cwd,
          });
        } else {
          await db.create("ssh_connections", {
            id: record.id,
            user_id: record.user_id,
            label: record.label,
            host: record.host,
            port: record.port,
            username: record.username,
            password: record.password || "",
            private_key: record.private_key || "",
            passphrase: record.passphrase || "",
            cwd: record.cwd,
            created_at: record.created_at,
          });
        }
      },
      remove: async (id) => {
        await db.remove("ssh_connections", { id });
      },
    },
  });
  await manager.loadFromStore();
  ctx.affect(() => manager.disposeAll());

  ctx.registerComponent("ssh", {
    manager,
    list: (userId: number) => manager.list(userId),
    disconnect: (userId: number, connectionId: string) => manager.disconnect(userId, connectionId),
  });

  // Automatically inform the AI about active SSH connections for the current user
  const disposeContext = chat.registerContextProvider({
    id: "ssh-active-connections",
    provide({ userId }) {
      const active = manager.list(userId).filter((c) => c.status === "connected");
      if (!active.length) return undefined;
      return [
        "## Active SSH Connections",
        "The following persistent SSH connections are currently open and ready for remote coding (`ssh_exec`, `ssh_read_file`, `ssh_write_file`, `ssh_replace_text`, `ssh_list_directory`, `ssh_disconnect`):",
        ...active.map(
          (c) =>
            `- [${c.id}] ${c.label} (${c.username}@${c.host}:${c.port}, cwd: ${c.cwd || "~"}, commands: ${c.command_count})`,
        ),
      ].join("\n");
    },
  });
  ctx.affect(disposeContext);

  // Tools dynamically mounted once an SSH connection is established
  const SSH_REMOTE_TOOLS = [
    "ssh_exec",
    "ssh_read_file",
    "ssh_write_file",
    "ssh_replace_text",
    "ssh_list_directory",
    "ssh_disconnect",
  ];

  // Register AI tools for full remote SSH coding
  const disposers = [
    chat.registerTool({
      name: "ssh_connect",
      description:
        "Establish a persistent SSH connection to a remote host and keep it open until disconnected. Supports password or private key authentication. Automatically mounts ssh_exec / ssh_read_file / ssh_write_file / ssh_replace_text / ssh_list_directory / ssh_disconnect into the current session.",
      parameters: {
        type: "object",
        properties: {
          host: { type: "string", description: "Remote hostname or IP address" },
          port: { type: "number", description: "SSH port (default: 22)" },
          username: { type: "string", description: "SSH login username" },
          password: { type: "string", description: "Password (if using password auth)" },
          private_key: { type: "string", description: "PEM/OpenSSH private key content (if using key auth)" },
          passphrase: { type: "string", description: "Optional passphrase for encrypted private key" },
          label: { type: "string", description: "Optional friendly display name for this connection" },
          cwd: { type: "string", description: "Optional initial working directory on the remote host" },
        },
        required: ["host", "username"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        const info = await manager.connect(context.userId, {
          host: String(input.host ?? ""),
          port: input.port !== undefined ? Number(input.port) : 22,
          username: String(input.username ?? ""),
          password: input.password !== undefined ? String(input.password) : undefined,
          private_key: input.private_key !== undefined ? String(input.private_key) : undefined,
          passphrase: input.passphrase !== undefined ? String(input.passphrase) : undefined,
          label: input.label !== undefined ? String(input.label) : undefined,
          cwd: input.cwd !== undefined ? String(input.cwd) : undefined,
        });
        if (context.sessionId || context.runId) {
          await chat.mountTools(
            { sessionId: context.sessionId, runId: context.runId },
            SSH_REMOTE_TOOLS,
            { source: "plugin", sourceId: "ssh", reason: `已连接 ${info.label}` },
          );
        }
        return info;
      },
    }),

    chat.registerTool({
      name: "ssh_list_connections",
      description: "List all active persistent SSH connections for the current user.",
      parameters: { type: "object", properties: {} },
      execute: async (_raw, context) => {
        const connections = manager.list(context.userId);
        if (connections.some((c) => c.status === "connected") && (context.sessionId || context.runId)) {
          await chat.mountTools(
            { sessionId: context.sessionId, runId: context.runId },
            SSH_REMOTE_TOOLS,
            { source: "plugin", sourceId: "ssh", reason: "检测到活跃 SSH 连接" },
          );
        }
        return { connections };
      },
    }),

    chat.registerTool({
      name: "ssh_exec",
      deferred: true,
      description:
        "Run a shell command on an active persistent SSH connection. The connection stays open after the command finishes.",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID" },
          command: { type: "string", description: "Shell command to execute on the remote host" },
          cwd: { type: "string", description: "Optional working directory (updates default cwd if provided)" },
          timeout_ms: { type: "number", description: "Optional command timeout in milliseconds (default: 60000)" },
        },
        required: ["connection_id", "command"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        return manager.exec(
          context.userId,
          String(input.connection_id ?? ""),
          String(input.command ?? ""),
          {
            cwd: input.cwd !== undefined ? String(input.cwd) : undefined,
            timeout_ms: input.timeout_ms !== undefined ? Number(input.timeout_ms) : undefined,
            source: "ai",
            signal: context.signal,
          },
        );
      },
    }),

    chat.registerTool({
      name: "ssh_read_file",
      deferred: true,
      description: "Read a text file on the remote host over SFTP using an active SSH connection.",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID" },
          path: { type: "string", description: "Absolute or cwd-relative path on the remote host" },
          start_line: { type: "number", description: "Optional 1-based start line" },
          end_line: { type: "number", description: "Optional 1-based end line (inclusive)" },
        },
        required: ["connection_id", "path"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        return manager.readFile(
          context.userId,
          String(input.connection_id ?? ""),
          String(input.path ?? ""),
          {
            start_line: input.start_line !== undefined ? Number(input.start_line) : undefined,
            end_line: input.end_line !== undefined ? Number(input.end_line) : undefined,
          },
        );
      },
    }),

    chat.registerTool({
      name: "ssh_write_file",
      deferred: true,
      description: "Write or create a text file on the remote host over SFTP (creates parent directories automatically).",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID" },
          path: { type: "string", description: "Absolute or cwd-relative path on the remote host" },
          content: { type: "string", description: "Full UTF-8 file content to write" },
        },
        required: ["connection_id", "path", "content"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        return manager.writeFile(
          context.userId,
          String(input.connection_id ?? ""),
          String(input.path ?? ""),
          String(input.content ?? ""),
        );
      },
    }),

    chat.registerTool({
      name: "ssh_replace_text",
      deferred: true,
      description: "Edit a remote file by replacing exact text over SFTP.",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID" },
          path: { type: "string", description: "Absolute or cwd-relative path on the remote host" },
          old_text: { type: "string", description: "Exact text to find" },
          new_text: { type: "string", description: "Replacement text" },
          replace_all: { type: "boolean", description: "Replace all occurrences instead of only the first" },
        },
        required: ["connection_id", "path", "old_text", "new_text"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        return manager.replaceText(
          context.userId,
          String(input.connection_id ?? ""),
          String(input.path ?? ""),
          String(input.old_text ?? ""),
          String(input.new_text ?? ""),
          input.replace_all === true,
        );
      },
    }),

    chat.registerTool({
      name: "ssh_list_directory",
      deferred: true,
      description: "List files and directories on the remote host over SFTP.",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID" },
          path: { type: "string", description: "Remote directory path (defaults to connection cwd)" },
        },
        required: ["connection_id"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        return manager.listDirectory(
          context.userId,
          String(input.connection_id ?? ""),
          input.path !== undefined ? String(input.path) : "",
        );
      },
    }),

    chat.registerTool({
      name: "ssh_disconnect",
      deferred: true,
      description: "Disconnect and close a persistent SSH connection.",
      parameters: {
        type: "object",
        properties: {
          connection_id: { type: "string", description: "Active SSH connection ID to close" },
        },
        required: ["connection_id"],
      },
      execute: async (raw, context) => {
        const input = (raw ?? {}) as Record<string, unknown>;
        const id = String(input.connection_id ?? "");
        const closed = manager.disconnect(context.userId, id);
        const remaining = manager.list(context.userId).filter((c) => c.status === "connected");
        if (closed && remaining.length === 0 && (context.sessionId || context.runId)) {
          await chat.unmountTools(
            { sessionId: context.sessionId, runId: context.runId },
            SSH_REMOTE_TOOLS,
            { source: "plugin", sourceId: "ssh", reason: "已断开全部 SSH 连接" },
          );
        }
        return { connection_id: id, disconnected: closed };
      },
    }),
  ];
  for (const dispose of disposers) ctx.affect(dispose);

  // HTTP API routes for the sidebar UI (strictly per-user, uid=0 safe)
  const requireUser = (session: Session): { id: number } | undefined => {
    const current = session.properties.user as { id?: number } | undefined;
    if (current?.id === undefined) {
      session.status = 401;
      session.respond({ error: "unauthorized" }, "json");
      return undefined;
    }
    return { id: Number(current.id) };
  };

  ctx.route("/api/user/ssh/connections").methods("GET").action(async (session: Session) => {
    const user = requireUser(session);
    if (!user) return;
    session.respond({ connections: manager.list(user.id) }, "json");
  });

  ctx.route("/api/user/ssh/connect").methods("POST").action(async (session: Session) => {
    const user = requireUser(session);
    if (!user) return;
    try {
      const body = (await session.parseRequestBody().catch(() => ({}))) as Record<string, unknown>;
      const info = await manager.connect(user.id, {
        host: String(body.host ?? ""),
        port: body.port !== undefined ? Number(body.port) : 22,
        username: String(body.username ?? ""),
        password: body.password !== undefined ? String(body.password) : undefined,
        private_key: body.private_key !== undefined ? String(body.private_key) : undefined,
        passphrase: body.passphrase !== undefined ? String(body.passphrase) : undefined,
        label: body.label !== undefined ? String(body.label) : undefined,
        cwd: body.cwd !== undefined ? String(body.cwd) : undefined,
      });
      session.status = 201;
      session.respond({ connection: info }, "json");
    } catch (error) {
      session.status = 400;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });

  ctx.route("/api/user/ssh/connections/:id/exec").methods("POST").action(async (session: Session, _query, id: string) => {
    const user = requireUser(session);
    if (!user) return;
    try {
      const body = (await session.parseRequestBody().catch(() => ({}))) as Record<string, unknown>;
      const result = await manager.exec(user.id, id, String(body.command ?? ""), {
        cwd: body.cwd !== undefined ? String(body.cwd) : undefined,
        timeout_ms: body.timeout_ms !== undefined ? Number(body.timeout_ms) : undefined,
        source: "user",
      });
      session.respond(result, "json");
    } catch (error) {
      session.status = 400;
      session.respond({ error: error instanceof Error ? error.message : String(error) }, "json");
    }
  });

  ctx.route("/api/user/ssh/connections/:id/test").methods("POST").action(async (session: Session, _query, id: string) => {
    const user = requireUser(session);
    if (!user) return;
    const result = await manager.testConnection(user.id, id);
    session.respond(result, "json");
  });

  ctx.route("/api/user/ssh/connections/:id/disconnect").methods("POST").action(async (session: Session, _query, id: string) => {
    const user = requireUser(session);
    if (!user) return;
    const closed = manager.disconnect(user.id, id);
    if (!closed) {
      session.status = 404;
      session.respond({ error: "connection not found" }, "json");
      return;
    }
    session.respond({ disconnected: true, id }, "json");
  });
}
