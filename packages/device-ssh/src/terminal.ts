import { randomUUID } from "node:crypto";
import type { ClientChannel } from "ssh2";
import type { SSHConnectionManager } from "@velocelab/ssh";

const MAX_BUFFER = 512 * 1024;
const IDLE_MS = 15 * 60_000;
const ACTIONS = new Set([
  "terminal_open",
  "terminal_input",
  "terminal_read",
  "terminal_resize",
  "terminal_close",
]);

interface TerminalSession {
  owner: string;
  channel: ClientChannel;
  buffer: Buffer;
  offset: number;
  alive: boolean;
  exitCode?: number;
  touched: number;
  wake: Set<() => void>;
}

function dimension(value: unknown, fallback: number, max: number) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 10 && n <= max ? n : fallback;
}

/** Persistent remote PTYs over SSH, matching LocalTerminalManager's contract. */
export class SSHTerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private pending = new Map<string, number>();
  private disposed = false;
  private timer = setInterval(() => {
    for (const [id, session] of this.sessions) {
      if (Date.now() - session.touched > IDLE_MS) this.close(id, session);
    }
  }, 60_000).unref();

  constructor(private readonly sshManager: SSHConnectionManager) {}

  supports(action: string) {
    return ACTIONS.has(action);
  }

  async execute(
    userId: number,
    connectionId: string,
    owner: string,
    action: string,
    input: Record<string, unknown>,
  ) {
    if (this.disposed) throw Error("Terminal manager is closed");
    if (!this.supports(action)) throw Error("Unsupported connector action");
    if (action === "terminal_open") return this.open(userId, connectionId, owner, input);
    const id = String(input.terminal_id ?? "");
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner) throw Error("Terminal is not open");
    session.touched = Date.now();
    if (action === "terminal_close") {
      this.close(id, session);
      return { ok: true, terminal_id: id };
    }
    if (action === "terminal_resize") {
      const cols = dimension(input.cols, 120, 500);
      const rows = dimension(input.rows, 30, 200);
      session.channel.setWindow(rows, cols, 0, 0);
      return { ok: true, terminal_id: id, cols, rows };
    }
    if (action === "terminal_input") {
      if (!session.alive) throw Error("Terminal has exited");
      const data = String(input.data ?? "");
      if (!/^[A-Za-z0-9+/=_-]*$/.test(data)) throw Error("Invalid terminal input");
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > 8192) throw Error("Terminal input is too large");
      session.channel.write(bytes);
      return { ok: true, terminal_id: id };
    }
    const offset = Number(input.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error("Invalid terminal offset");
    if (session.alive && offset >= session.offset) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          session.wake.delete(done);
          resolve();
        };
        const timer = setTimeout(done, 900);
        session.wake.add(done);
      });
    }
    const start = session.offset - session.buffer.length;
    const data = session.buffer.subarray(Math.max(0, Math.min(offset - start, session.buffer.length)));
    const result = {
      terminal_id: id,
      data: data.toString("base64"),
      offset: session.offset,
      truncated: offset < start,
      alive: session.alive,
      exit_code: session.exitCode,
    };
    if (!session.alive) this.close(id, session);
    return result;
  }

  private async open(
    userId: number,
    connectionId: string,
    owner: string,
    input: Record<string, unknown>,
  ) {
    const count = [...this.sessions.values()].filter((s) => s.owner === owner).length;
    if (count + (this.pending.get(owner) ?? 0) >= 32) {
      throw Error("Too many open terminals (limit 32)");
    }
    this.pending.set(owner, (this.pending.get(owner) ?? 0) + 1);
    try {
      const connInfo = this.sshManager.get(userId, connectionId);
      const cwd = String(input.workspace_path || input.connector_workspace_path || connInfo?.cwd || "").trim();
      const cols = dimension(input.cols, 120, 500);
      const rows = dimension(input.rows, 30, 200);
      const channel = await this.sshManager.openShell(userId, connectionId, { cols, rows, cwd });
      if (this.disposed) {
        try { channel.close(); } catch { /* ignore */ }
        throw Error("Terminal manager is closed");
      }
      const id = randomUUID();
      const session: TerminalSession = {
        owner,
        channel,
        buffer: Buffer.alloc(0),
        offset: 0,
        alive: true,
        touched: Date.now(),
        wake: new Set(),
      };
      this.sessions.set(id, session);
      const pushBytes = (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        session.offset += bytes.length;
        session.buffer = Buffer.concat([session.buffer, bytes]).subarray(-MAX_BUFFER);
        for (const wake of session.wake) wake();
      };
      channel.on("data", pushBytes);
      channel.stderr?.on("data", pushBytes);
      channel.on("exit", (code: number | null) => {
        session.alive = false;
        session.exitCode = typeof code === "number" ? code : 0;
        for (const wake of session.wake) wake();
      });
      channel.on("close", () => {
        session.alive = false;
        if (session.exitCode === undefined) session.exitCode = 0;
        for (const wake of session.wake) wake();
      });
      return {
        terminal_id: id,
        shell: "ssh",
        cwd: cwd || "~",
        os: "linux",
        cols,
        rows,
        offset: 0,
      };
    } finally {
      this.pending.set(owner, Math.max(0, (this.pending.get(owner) ?? 1) - 1));
    }
  }

  private close(id: string, session: TerminalSession) {
    this.sessions.delete(id);
    session.alive = false;
    try { session.channel.close(); } catch { /* ignore */ }
    for (const wake of session.wake) wake();
    session.wake.clear();
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    for (const [id, session] of this.sessions) this.close(id, session);
  }
}
