import path from "node:path";

export type RemoteSandboxBackend = "bwrap" | "landlock";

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

const LANDLOCK_PROBE_SCRIPT = [
  "import ctypes, sys",
  "if sys.platform != 'linux': sys.exit(1)",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "v = libc.syscall(444, 0, 0, 1)",
  "sys.exit(0 if v >= 1 else 1)",
].join("; ");

const LANDLOCK_PROBE_COMMAND =
  `command -v python3 >/dev/null 2>&1 && python3 -c ${shellQuote(LANDLOCK_PROBE_SCRIPT)}`;

const LANDLOCK_EXEC_SCRIPT = [
  "import ctypes, os, sys",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "class RulesetAttr(ctypes.Structure):",
  "    _fields_ = [('handled_access_fs', ctypes.c_uint64)]",
  "class PathBeneathAttr(ctypes.Structure):",
  "    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]",
  "    _pack_ = 1",
  "ALL_FS = 0x1fff",
  "RO_FS = 0x0001 | 0x0004 | 0x0008",
  "attr = RulesetAttr(ALL_FS)",
  "fd = libc.syscall(444, ctypes.byref(attr), ctypes.sizeof(attr), 0)",
  "if fd < 0: sys.exit(125)",
  "def add_rule(p, access):",
  "    if not p or not os.path.exists(p): return",
  "    try: pfd = os.open(p, os.O_PATH | os.O_CLOEXEC)",
  "    except OSError: return",
  "    try:",
  "        pa = PathBeneathAttr(access, pfd)",
  "        libc.syscall(445, fd, 1, ctypes.byref(pa), 0)",
  "    finally: os.close(pfd)",
  "add_rule('/', RO_FS)",
  "cwd = sys.argv[1]",
  "cmd = sys.argv[2]",
  "for root in sys.argv[3:]: add_rule(root, ALL_FS)",
  "if libc.prctl(38, 1, 0, 0, 0) != 0: sys.exit(125)",
  "if libc.syscall(446, fd, 0) != 0: sys.exit(125)",
  "os.close(fd)",
  "os.chdir(cwd)",
  "os.execv('/bin/sh', ['/bin/sh', '-c', cmd])",
].join("\n");

export function buildRemoteLandlockCommand(options: {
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
    `set -- ${shellQuote(cwd)} ${shellQuote(options.command)} ${shellQuote(workspace)} "$VELOCE_TMP" /dev/null`,
    `if [ -n "\${HOME:-}" ] && [ -d "$HOME/.cache" ]; then set -- "$@" "$HOME/.cache"; fi`,
  ];

  for (const root of extra) {
    const quoted = shellQuote(root);
    lines.push(`if [ -e ${quoted} ]; then set -- "$@" ${quoted}; fi`);
  }

  lines.push(
    `TMPDIR="$VELOCE_TMP" python3 -c ${shellQuote(LANDLOCK_EXEC_SCRIPT)} "$@"`,
  );

  return lines.join("; ");
}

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
      const reasons: string[] = [];
      try {
        const res = await exec(userId, connectionId, BWRAP_PROBE_COMMAND, {
          timeout_ms: 10_000,
          source: "ai",
        });
        if (res.exit_code === 0) {
          return { backend: "bwrap" };
        }
        const detail = res.stderr.trim() || res.stdout.trim() || `exited ${res.exit_code ?? -1}`;
        reasons.push(`bwrap unavailable: ${detail}`);
      } catch (error) {
        reasons.push(`bwrap probe failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        const res = await exec(userId, connectionId, LANDLOCK_PROBE_COMMAND, {
          timeout_ms: 10_000,
          source: "ai",
        });
        if (res.exit_code === 0) {
          return { backend: "landlock" };
        }
        const detail = res.stderr.trim() || res.stdout.trim() || `exited ${res.exit_code ?? -1}`;
        reasons.push(`landlock unavailable: ${detail}`);
      } catch (error) {
        reasons.push(`landlock probe failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { reason: reasons.join("; ") };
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
    if (probed.backend === "bwrap" || probed.backend === "landlock") {
      const wrapped =
        probed.backend === "bwrap"
          ? buildRemoteBwrapCommand({
              workspace,
              cwd,
              command,
              writableRoots: this.writableRoots,
            })
          : buildRemoteLandlockCommand({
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
        probed.backend,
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
        backend: probed.backend,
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
      `Permission denied: no remote kernel sandbox (bwrap or landlock) could confine this command on the SSH host. ${
        probed.reason || "neither bwrap nor landlock is available"
      }.`,
    );
  }
}
