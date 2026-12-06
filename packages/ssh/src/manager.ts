import { randomBytes } from "node:crypto";
import path from "node:path";
import { Client, type SFTPWrapper } from "ssh2";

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

interface ActiveSSHConnection {
  info: SSHConnectionInfo;
  client: Client;
  sftp?: SFTPWrapper;
  sftpPromise?: Promise<SFTPWrapper>;
}

const MAX_OUTPUT_CHARS = 200_000;
const MAX_LOGS_PER_CONNECTION = 30;
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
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

  private requireActive(userId: number, connectionId: string): ActiveSSHConnection {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.info.user_id !== userId) {
      throw new Error(`SSH connection "${connectionId}" not found`);
    }
    if (entry.info.status !== "connected") {
      throw new Error(`SSH connection "${connectionId}" is ${entry.info.status}`);
    }
    return entry;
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
    const client = new Client();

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
        host,
        port,
        username,
        ...(privateKey ? { privateKey, ...(passphrase ? { passphrase } : {}) } : { password }),
        readyTimeout: Math.max(3000, Math.min(60_000, Number(options.ready_timeout_ms) || 15_000)),
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
      });
    });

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
    const entry: ActiveSSHConnection = { info, client };
    this.connections.set(id, entry);

    client.on("error", (err) => {
      entry.info.status = "error";
      entry.info.last_error = err instanceof Error ? err.message : String(err);
      entry.sftp = undefined;
      entry.sftpPromise = undefined;
    });
    client.on("close", () => {
      if (entry.info.status === "connected") {
        entry.info.status = "disconnected";
      }
      entry.sftp = undefined;
      entry.sftpPromise = undefined;
    });
    client.on("end", () => {
      if (entry.info.status === "connected") {
        entry.info.status = "disconnected";
      }
      entry.sftp = undefined;
      entry.sftpPromise = undefined;
    });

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
      entry.client.exec(command, (err, stream) => {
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
    const entry = this.requireActive(userId, connectionId);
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
        entry.client.sftp((err, sftp) => {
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
    const entry = this.requireActive(userId, connectionId);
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
    const entry = this.requireActive(userId, connectionId);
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
    const entry = this.requireActive(userId, connectionId);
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
    const entry = this.requireActive(userId, connectionId);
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

  disconnect(userId: number, connectionId: string): boolean {
    const entry = this.connections.get(connectionId);
    if (!entry || entry.info.user_id !== userId) return false;
    entry.info.status = "disconnected";
    try { entry.sftp?.end(); } catch { /* ignore */ }
    try { entry.client.end(); } catch { /* ignore */ }
    this.connections.delete(connectionId);
    return true;
  }

  disposeAll(): void {
    for (const entry of this.connections.values()) {
      entry.info.status = "disconnected";
      try { entry.sftp?.end(); } catch { /* ignore */ }
      try { entry.client.end(); } catch { /* ignore */ }
    }
    this.connections.clear();
  }
}
