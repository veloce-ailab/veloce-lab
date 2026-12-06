import path from "node:path";

export type RemoteSandboxBackend = "bwrap";

export interface RemoteExecOptions {
  signal?: AbortSignal;
  cwd?: string;
  timeout_ms?: number;
  source?: "ai" | "user";
}

export interface RemoteExecOutcome {
  command: string;
  cwd: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out?: boolean;
}

export type RemoteExecFn = (
  userId: number,
  connectionId: string,
  command: string,
  options?: RemoteExecOptions,
) => Promise<RemoteExecOutcome>;

export interface RemoteSandboxRunRequest {
  signal?: AbortSignal;
  workspace: string;
  cwd?: string;
  command: string;
  timeoutMs?: number;
}

export interface RemoteSandboxRunOutcome {
  backend?: RemoteSandboxBackend;
  command: string;
  cwd: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
}

export interface RemoteSshSandboxOptions {
  allowUnsandboxed?: boolean;
  writableRoots?: string[];
}

const REMOTE_REFUSAL_MARKERS =
  /read-only file system|operation not permitted|permission denied|eperm|erofs|只读文件系统|权限不够|不允许的操作/i;

export const REMOTE_SANDBOX_HINT =
  "Sandbox: the remote command may only write inside its workspace; the remote kernel refused everything else.";

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function assertRemoteWorkspaceRoot(workspace: string): string {
  const requested = String(workspace ?? "").trim();
  if (!requested) {
    throw Error("Sandboxed remote commands require a workspace folder; none is set for this session");
  }
  if (!requested.startsWith("/")) {
    throw Error(`Sandboxed remote commands require an absolute workspace path, got "${requested}"`);
  }
  const normalized = path.posix.normalize(requested);
  if (normalized === "/") {
    throw Error(`Sandboxed remote commands need a workspace below the filesystem root, not "/"`);
  }
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function resolveRemoteCwd(workspace: string, requestedCwd?: string): string {
  const raw = String(requestedCwd ?? "").trim();
  if (!raw) return workspace;
  const resolved = raw.startsWith("/")
    ? path.posix.normalize(raw)
    : path.posix.resolve(workspace, raw);
  const rel = path.posix.relative(workspace, resolved);
  if (rel !== "" && (rel.startsWith("..") || path.posix.isAbsolute(rel))) {
    throw Error(`Working directory "${raw}" is outside the workspace "${workspace}"`);
  }
  return resolved;
}

export function buildRemoteBwrapCommand(options: {
  workspace: string;
  cwd?: string;
  command: string;
  writableRoots?: string[];
}): string {
  const workspace = assertRemoteWorkspaceRoot(options.workspace);
  const cwd = resolveRemoteCwd(workspace, options.cwd);
  const extra = (options.writableRoots ?? [])
    .map((entry) => String(entry ?? "").trim())
    .filter((entry) => entry.startsWith("/") && entry !== "/");

  const lines = [
    `VELOCE_TMP=$(mktemp -d "\${TMPDIR:-/tmp}/veloce-sbx.XXXXXX") || exit 125`,
    `trap 'rm -rf "$VELOCE_TMP"' EXIT`,
    `set -- --ro-bind / / --dev-bind /dev /dev --proc /proc --tmpfs "$VELOCE_TMP" --bind ${shellQuote(workspace)} ${shellQuote(workspace)}`,
    `if [ -n "\${HOME:-}" ] && [ -d "$HOME/.cache" ]; then set -- "$@" --bind "$HOME/.cache" "$HOME/.cache"; fi`,
  ];

  for (const root of extra) {
    const quoted = shellQuote(root);
    lines.push(`if [ -e ${quoted} ]; then set -- "$@" --bind ${quoted} ${quoted}; fi`);
  }

  lines.push(
    `bwrap "$@" --unshare-pid --die-with-parent --chdir ${shellQuote(cwd)} --setenv TMPDIR "$VELOCE_TMP" -- /bin/sh -c ${shellQuote(options.command)}`,
  );

  return lines.join("; ");
}

export function withRemoteSandboxHint(
  output: string,
  exitCode: number | null,
  backend: RemoteSandboxBackend | undefined,
): string {
  if (!backend || exitCode === 0) return output;
  if (!REMOTE_SANDBOX_HINT || !REMOTE_REFUSAL_MARKERS.test(output)) return output;
  return output ? `${output.trimEnd()}\n${REMOTE_SANDBOX_HINT}` : REMOTE_SANDBOX_HINT;
}

const BWRAP_PROBE_COMMAND =
  "command -v bwrap >/dev/null 2>&1 && bwrap --ro-bind / / --dev-bind /dev /dev --proc /proc --unshare-pid --die-with-parent -- /bin/true";

export class RemoteSshSandbox {
  private readonly allowUnsandboxed: boolean;
  private readonly writableRoots: string[];
  private readonly probes = new Map<
    string,
    Promise<{ backend?: RemoteSandboxBackend; reason?: string }>
  >();

  constructor(options: RemoteSshSandboxOptions = {}) {
    this.allowUnsandboxed = options.allowUnsandboxed === true;
    this.writableRoots = options.writableRoots ?? [];
  }

  forget(connectionId: string): void {
    this.probes.delete(connectionId);
  }

  probe(
    userId: number,
    connectionId: string,
    exec: RemoteExecFn,
  ): Promise<{ backend?: RemoteSandboxBackend; reason?: string }> {
    const existing = this.probes.get(connectionId);
    if (existing) return existing;
    const promise = (async (): Promise<{ backend?: RemoteSandboxBackend; reason?: string }> => {
      try {
        const res = await exec(userId, connectionId, BWRAP_PROBE_COMMAND, {
          timeout_ms: 10_000,
          source: "ai",
        });
        if (res.exit_code === 0) {
          return { backend: "bwrap" };
        }
        const detail = res.stderr.trim() || res.stdout.trim() || `exited ${res.exit_code ?? -1}`;
        return { reason: `bwrap unavailable on remote host: ${detail}` };
      } catch (error) {
        return {
          reason: `bwrap probe failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    })();
    this.probes.set(connectionId, promise);
    return promise;
  }

  async run(
    userId: number,
    connectionId: string,
    request: RemoteSandboxRunRequest,
    exec: RemoteExecFn,
  ): Promise<RemoteSandboxRunOutcome> {
    const command = String(request.command ?? "");
    if (!command.trim()) throw Error("command is required");
    const workspace = assertRemoteWorkspaceRoot(request.workspace);
    const cwd = resolveRemoteCwd(workspace, request.cwd);
    const timeoutMs = request.timeoutMs ?? 60_000;

    request.signal?.throwIfAborted();
    const probed = await this.probe(userId, connectionId, exec);
    request.signal?.throwIfAborted();
    if (probed.backend === "bwrap") {
      const wrapped = buildRemoteBwrapCommand({
        workspace,
        cwd,
        command,
        writableRoots: this.writableRoots,
      });
      const outcome = await exec(userId, connectionId, wrapped, {
        cwd,
        timeout_ms: timeoutMs,
        source: "ai",
        signal: request.signal,
      });
      const combined = `${outcome.stdout}\n${outcome.stderr}`;
      const hintedStderr = withRemoteSandboxHint(
        outcome.stderr,
        outcome.exit_code,
        "bwrap",
      );
      const stderr =
        hintedStderr === outcome.stderr &&
        outcome.exit_code !== 0 &&
        REMOTE_REFUSAL_MARKERS.test(combined)
          ? outcome.stderr
            ? `${outcome.stderr.trimEnd()}\n${REMOTE_SANDBOX_HINT}`
            : REMOTE_SANDBOX_HINT
          : hintedStderr;
      return {
        backend: "bwrap",
        command,
        cwd: outcome.cwd || cwd,
        exit_code: outcome.exit_code,
        stdout: outcome.stdout,
        stderr,
        timed_out: outcome.timed_out === true,
      };
    }

    if (this.allowUnsandboxed) {
      const outcome = await exec(userId, connectionId, command, {
        cwd,
        timeout_ms: timeoutMs,
        source: "ai",
        signal: request.signal,
      });
      return {
        command,
        cwd: outcome.cwd || cwd,
        exit_code: outcome.exit_code,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        timed_out: outcome.timed_out === true,
      };
    }

    throw Error(
      `Permission denied: no remote kernel sandbox (bwrap) could confine this command on the SSH host. ${
        probed.reason || "bwrap is not available"
      }.`,
    );
  }
}
