import { randomBytes } from "node:crypto";
import path from "node:path";
import { Client, type ClientChannel, type SFTPWrapper } from "ssh2";

export interface SSHCommandLog {
  id: string;
  command: string;
  cwd: string;
  exit_code: number | null;
  duration_ms: number;
  stdout_preview: string;
  stderr_preview: string;
  source: "user" | "ai";
  executed_at: string;
}

export interface SSHConnectionInfo {
  id: string;
  user_id: number;
  label: string;
  host: string;
  port: number;
  username: string;
  auth_method: "password" | "privateKey";
  cwd: string;
  status: "connected" | "disconnected" | "error";
  connected_at: string;
  last_active_at: string;
  command_count: number;
  last_error?: string;
  recent_logs: SSHCommandLog[];
}

export interface SSHConnectOptions {
  host: string;
  port?: number;
  username: string;
  password?: string;
  private_key?: string;
  passphrase?: string;
  label?: string;
  cwd?: string;
  ready_timeout_ms?: number;
}

export interface PersistedSSHConnection {
  id: string;
  user_id: number;
  label: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  private_key?: string;
  passphrase?: string;
  cwd: string;
  created_at: string;
}

export interface SSHConnectionStore {
  loadAll(): Promise<PersistedSSHConnection[]>;
  upsert(record: PersistedSSHConnection): Promise<void>;
  remove(id: string): Promise<void>;
}

interface ActiveSSHConnection {
  info: SSHConnectionInfo;
  credentials: {
    password?: string;
    private_key?: string;
    passphrase?: string;
    ready_timeout_ms?: number;
  };
  client?: Client;
  sftp?: SFTPWrapper;
  sftpPromise?: Promise<SFTPWrapper>;
  connectPromise?: Promise<void>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

const MAX_OUTPUT_CHARS = 200_000;
const MAX_LOGS_PER_CONNECTION = 30;
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n... (truncated ${value.length - maxChars} chars)`;
}

function resolveRemotePath(requested: string, cwd: string): string {
  const trimmed = requested.trim();
  if (!trimmed) return cwd || ".";
  if (trimmed.startsWith("/")) return path.posix.normalize(trimmed);
  if (trimmed === "~" || trimmed.startsWith("~/")) return trimmed;
  return cwd ? path.posix.resolve(cwd, trimmed) : trimmed;
}

export class SSHConnectionManager {
  private readonly connections = new Map<string, ActiveSSHConnection>();
  private readonly store?: SSHConnectionStore;
  private readonly idleTimeoutMs: number;

  constructor(options?: { store?: SSHConnectionStore; idleTimeoutMs?: number }) {
    this.store = options?.store;
    this.idleTimeoutMs = Math.max(10_000, Number(options?.idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
  }

  async loadFromStore(): Promise<void> {
    if (!this.store) return;
    try {
      const records = await this.store.loadAll();
      for (const item of records) {
        if (!item?.id || !item?.host || !item?.username || !Number.isFinite(Number(item.user_id))) continue;
        const authMethod: "password" | "privateKey" = item.private_key ? "privateKey" : "password";
        const now = item.created_at || new Date().toISOString();
        const info: SSHConnectionInfo = {
          id: String(item.id),
          user_id: Number(item.user_id),
          label: String(item.label || `${item.username}@${item.host}`),
          host: String(item.host),
          port: Number(item.port) || 22,
          username: String(item.username),
          auth_method: authMethod,
          cwd: String(item.cwd ?? ""),
          status: "connected",
          connected_at: now,
          last_active_at: now,
          command_count: 0,
          recent_logs: [],
        };
        this.connections.set(info.id, {
          info,
          credentials: {
            ...(item.password ? { password: String(item.password) } : {}),
            ...(item.private_key ? { private_key: String(item.private_key) } : {}),
            ...(item.passphrase ? { passphrase: String(item.passphrase) } : {}),
          },
        });
      }
    } catch {
      // Ignore unreadable store on startup
    }
  }

  private persistEntry(entry: ActiveSSHConnection): void {
    if (!this.store) return;
    void this.store.upsert({
      id: entry.info.id,
      user_id: entry.info.user_id,
      label: entry.info.label,
      host: entry.info.host,
      port: entry.info.port,
      username: entry.info.username,
      password: entry.credentials.password || "",
      private_key: entry.credentials.private_key || "",
      passphrase: entry.credentials.passphrase || "",
      cwd: entry.info.cwd,
      created_at: entry.info.connected_at,
    }).catch(() => undefined);
  }

  private touchIdleTimer(entry: ActiveSSHConnection): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    if (!entry.client) return;
    const timer = setTimeout(() => {
      this.closeTransport(entry);
    }, this.idleTimeoutMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  private closeTransport(entry: ActiveSSHConnection): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    const client = entry.client;
    entry.client = undefined;
    entry.sftp = undefined;
    entry.sftpPromise = undefined;
    if (client) {
      try { client.end(); } catch { /* ignore */ }
    }
  }

  private async openTransport(entry: ActiveSSHConnection): Promise<void> {
    if (entry.client) {
      this.touchIdleTimer(entry);
      return;
    }
    if (entry.connectPromise) {
      await entry.connectPromise;
      this.touchIdleTimer(entry);
      return;
    }
    const promise = (async () => {
      const client = new Client();
      const { password, private_key: privateKey, passphrase, ready_timeout_ms } = entry.credentials;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          if (err) {
            try { client.end(); } catch { /* ignore */ }
            reject(err);
          } else {
            resolve();
          }
        };

        client.once("ready", () => done());
        client.once("error", (err) => done(err instanceof Error ? err : new Error(String(err))));
        client.once("close", () => {
          if (!settled) done(new Error("SSH connection closed before ready"));
        });

        client.connect({
          host: entry.info.host,
          port: entry.info.port,
          username: entry.info.username,
          ...(privateKey ? { privateKey, ...(passphrase ? { passphrase } : {}) } : { password }),
          readyTimeout: Math.max(3000, Math.min(60_000, Number(ready_timeout_ms) || 15_000)),
          keepaliveInterval: 15_000,
          keepaliveCountMax: 4,
        });
      });

      entry.client = client;
      entry.info.last_error = undefined;
      entry.info.last_active_at = new Date().toISOString();
      this.touchIdleTimer(entry);

      client.on("error", (err) => {
        entry.info.last_error = err instanceof Error ? err.message : String(err);
        if (entry.client === client) this.closeTransport(entry);
      });
      client.on("close", () => {
        if (entry.client === client) this.closeTransport(entry);
      });
      client.on("end", () => {
        if (entry.client === client) this.closeTransport(entry);
      });
    })();

    entry.connectPromise = promise;
    try {
      await promise;
    } finally {
      if (entry.connectPromise === promise) {
        entry.connectPromise = undefined;
      }
    }
  }

  list(userId: number): SSHConnectionInfo[] {
    return [...this.connections.values()]
      .filter((entry) => entry.info.user_id === userId)
      .map((entry) => ({
        ...entry.info,
        recent_logs: [...entry.info.recent_logs],
      }))
      .sort((a, b) => b.connected_at.localeCompare(a.connected_at));
  }

  get(userId: number, connectionId: string): SSHConnectionInfo | undefined {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.info.user_id !== userId) return undefined;
    return {
      ...entry.info,
      recent_logs: [...entry.info.recent_logs],
    };
  }

  private async ensureConnected(userId: number, connectionId: string): Promise<ActiveSSHConnection> {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.info.user_id !== userId) {
      throw new Error(`SSH connection "${connectionId}" not found`);
    }
    await this.openTransport(entry);
    this.touchIdleTimer(entry);
    return entry;
  }

  async testConnection(userId: number, connectionId: string): Promise<{ ok: boolean; latency_ms: number; cwd?: string; error?: string }> {
    const startedAt = Date.now();
    try {
      const entry = await this.ensureConnected(userId, connectionId);
      let cwd = entry.info.cwd;
      try {
        const res = await this.rawExec(entry, "pwd", 10_000);
        const detected = res.stdout.trim().split(/\r?\n/)[0]?.trim();
        if (detected) {
          cwd = detected;
          if (!entry.info.cwd) {
            entry.info.cwd = detected;
            this.persistEntry(entry);
          }
        }
      } catch {
        // Non-POSIX shells might not support pwd; connection itself succeeded
      }
      return { ok: true, latency_ms: Date.now() - startedAt, cwd };
    } catch (err) {
      return {
        ok: false,
        latency_ms: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async connect(userId: number, options: SSHConnectOptions): Promise<SSHConnectionInfo> {
    const host = String(options.host ?? "").trim();
    const username = String(options.username ?? "").trim();
    const port = Number(options.port ?? 22) || 22;
    const password = options.password !== undefined ? String(options.password) : "";
    const privateKey = options.private_key !== undefined ? String(options.private_key) : "";
    const passphrase = options.passphrase !== undefined ? String(options.passphrase) : "";

    if (!host) throw new Error("host is required");
    if (!username) throw new Error("username is required");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("port must be between 1 and 65535");
    }
    if (!password && !privateKey) {
      throw new Error("Either password or private_key is required");
    }

    const id = `ssh_${randomBytes(6).toString("hex")}`;
    const label = String(options.label ?? "").trim() || `${username}@${host}${port === 22 ? "" : `:${port}`}`;
    const authMethod: "password" | "privateKey" = privateKey ? "privateKey" : "password";
    const now = new Date().toISOString();
    const info: SSHConnectionInfo = {
      id,
      user_id: userId,
      label,
      host,
      port,
      username,
      auth_method: authMethod,
      cwd: String(options.cwd ?? "").trim(),
      status: "connected",
      connected_at: now,
      last_active_at: now,
      command_count: 0,
      recent_logs: [],
    };
    const entry: ActiveSSHConnection = {
      info,
      credentials: {
        ...(password ? { password } : {}),
        ...(privateKey ? { private_key: privateKey } : {}),
        ...(passphrase ? { passphrase } : {}),
        ...(options.ready_timeout_ms ? { ready_timeout_ms: options.ready_timeout_ms } : {}),
      },
    };

    await this.openTransport(entry);
    this.connections.set(id, entry);

    // Resolve initial working directory if not specified
    if (!entry.info.cwd) {
      try {
        const res = await this.rawExec(entry, "pwd", 10_000);
        const detected = res.stdout.trim().split(/\r?\n/)[0]?.trim();
        if (detected) entry.info.cwd = detected;
      } catch {
        // Non-POSIX shells might not support pwd; leave cwd empty
      }
    }

    this.persistEntry(entry);
    return { ...entry.info, recent_logs: [] };
  }

  private rawExec(
    entry: ActiveSSHConnection,
    command: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr: string; exit_code: number | null; timed_out: boolean }> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const client = entry.client;
      if (!client) {
        reject(new Error(`SSH transport for "${entry.info.id}" is not open`));
        return;
      }
      client.exec(command, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        let stdout = "";
        let stderr = "";
        let exitCode: number | null = null;
        let timedOut = false;
        let finished = false;

        const timer = setTimeout(() => {
          if (finished) return;
          timedOut = true;
          try { stream.close(); } catch { /* ignore */ }
        }, Math.max(1000, Math.min(300_000, timeoutMs)));

        const abort = () => {
          try { stream.signal("KILL"); } catch { /* peer already closed the channel */ }
          try { stream.close(); } catch { /* peer already closed the channel */ }
          finish();
        };
        const finish = (streamError?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          if (signal?.aborted) { reject(signal.reason); return; }
          if (streamError) { reject(streamError); return; }
          resolve({
            stdout: truncate(stdout, MAX_OUTPUT_CHARS),
            stderr: truncate(stderr, MAX_OUTPUT_CHARS),
            exit_code: exitCode,
            timed_out: timedOut,
          });
        };

        stream.on("data", (chunk: Buffer) => {
          if (stdout.length < MAX_OUTPUT_CHARS + 1024) {
            stdout += chunk.toString("utf8");
          }
        });
        stream.stderr.on("data", (chunk: Buffer) => {
          if (stderr.length < MAX_OUTPUT_CHARS + 1024) {
            stderr += chunk.toString("utf8");
          }
        });
        stream.on("exit", (code: number | null) => {
          exitCode = code;
        });
        stream.on("close", (code: number | null) => {
          if (exitCode === null && typeof code === "number") exitCode = code;
          finish();
        });
        stream.on("error", finish);
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    });
  }

  async exec(
    userId: number,
    connectionId: string,
    command: string,
    options?: { cwd?: string; timeout_ms?: number; source?: "user" | "ai"; signal?: AbortSignal },
  ): Promise<{
    connection_id: string;
    command: string;
    cwd: string;
    exit_code: number | null;
    stdout: string;
    stderr: string;
    duration_ms: number;
    timed_out: boolean;
  }> {
    const entry = await this.ensureConnected(userId, connectionId);
    const trimmed = String(command ?? "").trim();
    if (!trimmed) throw new Error("command is required");

    const effectiveCwd = String(options?.cwd ?? "").trim() || entry.info.cwd;
    const timeoutMs = Number(options?.timeout_ms) || DEFAULT_EXEC_TIMEOUT_MS;
    const fullCommand = effectiveCwd
      ? `cd ${shellQuote(effectiveCwd)} && ${trimmed}`
      : trimmed;

    const startedAt = Date.now();
    const res = await this.rawExec(entry, fullCommand, timeoutMs, options?.signal);
    const durationMs = Date.now() - startedAt;

    entry.info.last_active_at = new Date().toISOString();
    entry.info.command_count += 1;
    if (options?.cwd && String(options.cwd).trim()) {
      entry.info.cwd = String(options.cwd).trim();
    }

    const log: SSHCommandLog = {
      id: `cmd_${randomBytes(4).toString("hex")}`,
      command: trimmed,
      cwd: effectiveCwd,
      exit_code: res.exit_code,
      duration_ms: durationMs,
      stdout_preview: truncate(res.stdout.trim(), 500),
      stderr_preview: truncate(res.stderr.trim(), 500),
      source: options?.source ?? "ai",
      executed_at: entry.info.last_active_at,
    };
    entry.info.recent_logs.unshift(log);
    if (entry.info.recent_logs.length > MAX_LOGS_PER_CONNECTION) {
      entry.info.recent_logs.length = MAX_LOGS_PER_CONNECTION;
    }

    return {
      connection_id: connectionId,
      command: trimmed,
      cwd: effectiveCwd,
      exit_code: res.exit_code,
      stdout: res.stdout,
      stderr: res.stderr,
      duration_ms: durationMs,
      timed_out: res.timed_out,
    };
  }

  private async getSftp(entry: ActiveSSHConnection): Promise<SFTPWrapper> {
    if (entry.sftp) return entry.sftp;
    if (!entry.sftpPromise) {
      entry.sftpPromise = new Promise<SFTPWrapper>((resolve, reject) => {
        const client = entry.client;
      if (!client) {
        reject(new Error(`SSH transport for "${entry.info.id}" is not open`));
        return;
      }
      client.sftp((err, sftp) => {
          if (err) {
            entry.sftpPromise = undefined;
            reject(err);
            return;
          }
          entry.sftp = sftp;
          sftp.once("close", () => {
            entry.sftp = undefined;
            entry.sftpPromise = undefined;
          });
          resolve(sftp);
        });
      });
    }
    return entry.sftpPromise;
  }

  private async ensureRemoteDir(sftp: SFTPWrapper, dirPath: string): Promise<void> {
    const normalized = path.posix.normalize(dirPath);
    if (!normalized || normalized === "/" || normalized === ".") return;
    const exists = await new Promise<boolean>((resolve) => {
      sftp.stat(normalized, (err) => resolve(!err));
    });
    if (exists) return;
    await this.ensureRemoteDir(sftp, path.posix.dirname(normalized));
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(normalized, (err) => {
        if (!err) resolve();
        else {
          // Directory may have been created concurrently
          sftp.stat(normalized, (statErr) => (statErr ? reject(err) : resolve()));
        }
      });
    });
  }

  async readFile(
    userId: number,
    connectionId: string,
    remotePath: string,
    options?: { start_line?: number; end_line?: number },
  ): Promise<{ path: string; content: string; total_lines: number }> {
    const entry = await this.ensureConnected(userId, connectionId);
    const sftp = await this.getSftp(entry);
    const resolved = resolveRemotePath(remotePath, entry.info.cwd);

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(resolved, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
    if (buffer.byteLength > MAX_FILE_BYTES) {
      throw new Error(`File "${resolved}" exceeds ${MAX_FILE_BYTES} bytes limit`);
    }
    entry.info.last_active_at = new Date().toISOString();

    const text = buffer.toString("utf8");
    const lines = text.split("\n");
    const start = options?.start_line ? Math.max(1, Math.floor(options.start_line)) : 1;
    const end = options?.end_line ? Math.min(lines.length, Math.floor(options.end_line)) : lines.length;
    const sliced = start === 1 && end === lines.length ? text : lines.slice(start - 1, end).join("\n");
    return {
      path: resolved,
      content: truncate(sliced, MAX_OUTPUT_CHARS),
      total_lines: lines.length,
    };
  }

  async writeFile(
    userId: number,
    connectionId: string,
    remotePath: string,
    content: string,
  ): Promise<{ path: string; bytes: number }> {
    const entry = await this.ensureConnected(userId, connectionId);
    const sftp = await this.getSftp(entry);
    const resolved = resolveRemotePath(remotePath, entry.info.cwd);
    const data = Buffer.from(content, "utf8");
    if (data.byteLength > MAX_FILE_BYTES) {
      throw new Error(`Content exceeds ${MAX_FILE_BYTES} bytes limit`);
    }
    await this.ensureRemoteDir(sftp, path.posix.dirname(resolved));
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(resolved, data, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    entry.info.last_active_at = new Date().toISOString();
    return { path: resolved, bytes: data.byteLength };
  }

  async replaceText(
    userId: number,
    connectionId: string,
    remotePath: string,
    oldText: string,
    newText: string,
    replaceAll = false,
  ): Promise<{ path: string; replacements: number }> {
    if (!oldText) throw new Error("old_text is required");
    const entry = await this.ensureConnected(userId, connectionId);
    const sftp = await this.getSftp(entry);
    const resolved = resolveRemotePath(remotePath, entry.info.cwd);

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      sftp.readFile(resolved, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    });
    const original = buffer.toString("utf8");
    if (!original.includes(oldText)) {
      throw new Error(`old_text not found in "${resolved}"`);
    }
    let replacements = 0;
    let updated: string;
    if (replaceAll) {
      const parts = original.split(oldText);
      replacements = parts.length - 1;
      updated = parts.join(newText);
    } else {
      replacements = 1;
      updated = original.replace(oldText, newText);
    }
    await new Promise<void>((resolve, reject) => {
      sftp.writeFile(resolved, Buffer.from(updated, "utf8"), (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    entry.info.last_active_at = new Date().toISOString();
    return { path: resolved, replacements };
  }

  async listDirectory(
    userId: number,
    connectionId: string,
    remotePath = "",
  ): Promise<{ path: string; entries: Array<{ name: string; path: string; type: "directory" | "file" | "symlink"; size: number; modified_at: string }> }> {
    const entry = await this.ensureConnected(userId, connectionId);
    const sftp = await this.getSftp(entry);
    const resolved = resolveRemotePath(remotePath, entry.info.cwd);
    const raw = await new Promise<Array<{ filename: string; longname: string; attrs: { size: number; mtime: number; isDirectory(): boolean; isSymbolicLink(): boolean } }>>((resolve, reject) => {
      sftp.readdir(resolved, (err, list) => {
        if (err) reject(err);
        else resolve(list as any);
      });
    });
    entry.info.last_active_at = new Date().toISOString();
    const entries = raw
      .map((item) => {
        const type: "directory" | "file" | "symlink" = item.attrs.isDirectory()
          ? "directory"
          : item.attrs.isSymbolicLink()
            ? "symlink"
            : "file";
        return {
          name: item.filename,
          path: path.posix.join(resolved, item.filename),
          type,
          size: Number(item.attrs.size ?? 0),
          modified_at: item.attrs.mtime ? new Date(item.attrs.mtime * 1000).toISOString() : "",
        };
      })
      .sort((a, b) => {
        if (a.type === "directory" && b.type !== "directory") return -1;
        if (a.type !== "directory" && b.type === "directory") return 1;
        return a.name.localeCompare(b.name);
      });
    return { path: resolved, entries };
  }

  async openShell(
    userId: number,
    connectionId: string,
    options?: { cols?: number; rows?: number; cwd?: string },
  ): Promise<ClientChannel> {
    const entry = await this.ensureConnected(userId, connectionId);
    const client = entry.client;
    if (!client) throw new Error(`SSH transport for "${entry.info.id}" is not open`);
    const cols = Math.max(20, Math.min(500, Number(options?.cols) || 120));
    const rows = Math.max(5, Math.min(200, Number(options?.rows) || 30));
    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      client.shell({ term: "xterm-256color", cols, rows }, (err, stream) => {
        if (err) reject(err);
        else resolve(stream);
      });
    });
    const cwd = String(options?.cwd ?? "").trim();
    if (cwd) {
      channel.write(`cd ${shellQuote(cwd)}\n`);
    }
    return channel;
  }

  async openExecStream(
    userId: number,
    connectionId: string,
    command: string,
  ): Promise<ClientChannel> {
    const entry = await this.ensureConnected(userId, connectionId);
    const client = entry.client;
    if (!client) throw new Error(`SSH transport for "${entry.info.id}" is not open`);
    return new Promise<ClientChannel>((resolve, reject) => {
      client.exec(command, (err, stream) => {
        if (err) reject(err);
        else resolve(stream);
      });
    });
  }

  disconnect(userId: number, connectionId: string): boolean {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.info.user_id !== userId) return false;
    try { entry.sftp?.end(); } catch { /* ignore */ }
    this.closeTransport(entry);
    this.connections.delete(connectionId);
    if (this.store) {
      void this.store.remove(connectionId).catch(() => undefined);
    }
    return true;
  }

  disposeAll(): void {
    for (const entry of this.connections.values()) {
      try { entry.sftp?.end(); } catch { /* ignore */ }
      this.closeTransport(entry);
    }
    this.connections.clear();
  }
}
