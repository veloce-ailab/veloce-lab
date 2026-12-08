import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { ClientChannel } from "ssh2";
import type { SSHConnectionManager } from "@velocelab/ssh";

const PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = 300_000;

type Server = { id?: string; name?: string; command?: string; args?: unknown; env?: unknown; cwd?: string };
type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: NodeJS.Timeout };
type ProcessRecord = {
  key: string;
  connectionId: string;
  server: Required<Pick<Server, "name" | "command">> & Server;
  channel: ClientChannel;
  alive: boolean;
  startedAt: string;
  initialized: boolean;
  nextID: number;
  pending: Map<number, Pending>;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
function serverFrom(input: Record<string, unknown>): Required<Pick<Server, "name" | "command">> & Server {
  const source = object(input.server ?? input);
  const command = String(source.command ?? "").trim();
  if (!command) throw Error("MCP command is required");
  return {
    ...source,
    command,
    name: String(source.name ?? source.id ?? command).trim() || command,
    args: strings(source.args),
    env: object(source.env),
    cwd: String(source.cwd ?? input.workspace_path ?? input.connector_workspace_path ?? "").trim() || undefined,
  };
}
function keyFor(connectionId: string, server: Server): string {
  return createHash("sha1")
    .update(JSON.stringify({ connectionId, command: server.command, args: strings(server.args), env: object(server.env), cwd: server.cwd ?? "" }))
    .digest("hex");
}

/** Remote stdio MCP processes over SSH channels, matching LocalMCPManager's contract. */
export class SSHMCPManager {
  private processes = new Map<string, ProcessRecord>();

  constructor(private readonly sshManager: SSHConnectionManager) {}

  async listTools(userId: number, connectionId: string, input: Record<string, unknown>) {
    const process = await this.get(userId, connectionId, serverFrom(input));
    await this.initialize(process);
    return this.call(process, "tools/list", {});
  }

  async callTool(userId: number, connectionId: string, input: Record<string, unknown>) {
    const name = String(input.name ?? "").trim();
    if (!name) throw Error("MCP tool name is required");
    const process = await this.get(userId, connectionId, serverFrom(input));
    await this.initialize(process);
    return this.call(process, "tools/call", { name, arguments: object(input.arguments) });
  }

  listProcesses(connectionId?: string) {
    this.clean();
    return {
      processes: [...this.processes.values()]
        .filter((p) => !connectionId || p.connectionId === connectionId)
        .map((process) => ({
          key: process.key,
          id: process.server.id ?? "",
          name: process.server.name,
          command: process.server.command,
          args: strings(process.server.args),
          cwd: process.server.cwd ?? "",
          pid: 0,
          initialized: process.initialized,
          pending_requests: process.pending.size,
          started_at: process.startedAt,
        })),
    };
  }

  stop(key: string) {
    const process = this.processes.get(String(key ?? "").trim());
    if (!process) throw Error("MCP process not found");
    this.close(process);
    return { ok: true, key: process.key };
  }

  dispose() {
    for (const process of this.processes.values()) this.close(process);
  }

  private async get(userId: number, connectionId: string, server: Required<Pick<Server, "name" | "command">> & Server) {
    const key = keyFor(connectionId, server);
    const existing = this.processes.get(key);
    if (existing && existing.alive) return existing;
    if (existing) this.close(existing);

    const envEntries = Object.entries(object(server.env))
      .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      .map(([k, v]) => `${k}=${shellQuote(String(v))}`);
    const cmdParts = [
      ...(envEntries.length > 0 ? ["env", ...envEntries] : []),
      shellQuote(server.command),
      ...strings(server.args).map(shellQuote),
    ];
    const remoteCmd = server.cwd
      ? `cd ${shellQuote(server.cwd)} && exec ${cmdParts.join(" ")}`
      : `exec ${cmdParts.join(" ")}`;

    const channel = await this.sshManager.openExecStream(userId, connectionId, remoteCmd);
    const process: ProcessRecord = {
      key,
      connectionId,
      server,
      channel,
      alive: true,
      startedAt: new Date().toISOString(),
      initialized: false,
      nextID: 0,
      pending: new Map(),
    };
    this.processes.set(key, process);
    createInterface({ input: channel }).on("line", (line) => this.receive(process, line));
    channel.stderr?.on("data", () => undefined);
    channel.once("close", () => this.close(process));
    channel.once("exit", () => this.close(process));
    return process;
  }

  private receive(process: ProcessRecord, line: string) {
    try {
      const message = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
      const id = Number(message.id);
      const pending = process.pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      process.pending.delete(id);
      if (message.error) pending.reject(Error(message.error.message || "MCP request failed"));
      else pending.resolve(message.result);
    } catch {
      /* ignore non-JSON stdout */
    }
  }

  private async initialize(process: ProcessRecord) {
    if (process.initialized) return;
    await this.call(process, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "veloce-ssh-connector", version: "1" },
    });
    this.notify(process, "notifications/initialized");
    process.initialized = true;
  }

  private call(process: ProcessRecord, method: string, params: unknown): Promise<unknown> {
    if (!process.alive) return Promise.reject(Error("MCP process exited"));
    const id = ++process.nextID;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        process.pending.delete(id);
        reject(Error(`MCP request timed out: ${method}`));
      }, TIMEOUT_MS);
      process.pending.set(id, { resolve, reject, timer });
      this.write(process, { jsonrpc: "2.0", id, method, params }).catch((error) => {
        clearTimeout(timer);
        process.pending.delete(id);
        reject(error);
      });
    });
  }

  private notify(process: ProcessRecord, method: string) {
    void this.write(process, { jsonrpc: "2.0", method });
  }

  private async write(process: ProcessRecord, message: unknown) {
    await new Promise<void>((resolve, reject) =>
      process.channel.write(`${JSON.stringify(message)}\n`, (error) => (error ? reject(error) : resolve())),
    );
  }

  private close(process: ProcessRecord) {
    process.alive = false;
    if (this.processes.get(process.key) === process) this.processes.delete(process.key);
    for (const pending of process.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(Error("MCP process exited"));
    }
    process.pending.clear();
    try { process.channel.close(); } catch { /* ignore */ }
  }

  private clean() {
    for (const process of this.processes.values()) {
      if (!process.alive) this.close(process);
    }
  }
}
