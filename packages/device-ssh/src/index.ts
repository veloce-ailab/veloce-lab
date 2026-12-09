import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { Context, Database, Schema } from "yumeri";
import {
  connectorTaskIsSandboxed,
  connectorTaskNeedsApproval,
  sandboxEscalation,
  sandboxEscalationRequest,
  type ConnectorDeviceRecord,
  type ConnectorService,
  type ConnectorTaskRecord,
  type ConnectorType,
} from "@velocelab/connector";
import type { SSHService } from "@velocelab/ssh";
import "@velocelab/advanced-chat";
import { SSHTerminalManager } from "./terminal.js";
import { SSHMCPManager } from "./mcp.js";
import { RemoteSshSandbox, shellQuote } from "./sandbox.js";
export * from "./sandbox.js";

export const depend = ["database", "dashboard", "advanced-chat", "connector", "ssh"];
export const provide = ["device-ssh"];
export const SSH_TYPE = "ssh";

export interface SshDeviceConfig {
  commandWaitMs: string;
  allowCommandExecution: boolean;
  allowFileWrite: boolean;
  allowUnsandboxedCommands: boolean;
  sandboxWritablePaths: string;
}

export const config: Schema<SshDeviceConfig> = Schema.object({
  commandWaitMs: Schema.string("Maximum time waiting for a remote SSH command").key("device-ssh.config.commandWaitMs").default("60000"),
  allowCommandExecution: Schema.boolean("Allow remote command execution on SSH devices").key("device-ssh.config.allowCommandExecution").default(true),
  allowFileWrite: Schema.boolean("Allow remote file writes on SSH devices").key("device-ssh.config.allowFileWrite").default(true),
  allowUnsandboxedCommands: Schema.boolean("Run remote SSH commands unconfined when the remote host provides no kernel sandbox (bwrap)").key("device-ssh.config.allowUnsandboxedCommands").default(false),
  sandboxWritablePaths: Schema.string("Extra directories a confined remote SSH command may write, one absolute path per line").key("device-ssh.config.sandboxWritablePaths").default(""),
});

declare module "yumeri" {
  interface Components {
    "device-ssh": { type(): ConnectorType; syncUserDevices(userId: number): Promise<ConnectorDeviceRecord[]> };
  }
}

const CAPABILITIES = [
  "list_directories",
  "list_directory",
  "list_files",
  "read_file",
  "write_file",
  "copy_path",
  "create_directory",
  "replace_text",
  "file_sha256",
  "git_status",
  "git_action",
  "run_command",
  "terminal_open",
  "terminal_input",
  "terminal_read",
  "terminal_resize",
  "terminal_close",
  "mcp_list_tools",
  "mcp_call_tool",
  "list_mcp_processes",
  "stop_mcp_process",
];

function resolveScopedRemotePath(requested: string, workspacePath: string): string {
  const root = workspacePath.trim();
  const req = requested.trim();
  if (root.includes("\0") || req.includes("\0")) {
    throw Error("Invalid path containing null byte");
  }
  if (!root) return req || "/";
  const normRoot = path.posix.normalize(root);
  if (!req) return normRoot;
  const target = req.startsWith("/")
    ? path.posix.normalize(req)
    : path.posix.resolve(normRoot, req);
  const rel = path.posix.relative(normRoot, target);
  if (rel !== "" && (rel.startsWith("..") || path.posix.isAbsolute(rel))) {
    throw Error(`Path "${requested}" is outside the workspace "${workspacePath}"`);
  }
  return target;
}

function assertSafeGitRef(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw Error(`A ${label} is required`);
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.includes("..") ||
    trimmed.includes("@{") ||
    /[\x00-\x1f\x7f\s~^:?*\[\\]/.test(trimmed)
  ) {
    throw Error(`Invalid ${label}: "${trimmed}"`);
  }
  return trimmed;
}

function assertSafeCommitHash(value: string): string {
  const trimmed = value.trim();
  if (!/^[0-9a-f]{4,64}$/i.test(trimmed)) {
    throw Error(`Invalid commit hash: "${trimmed}"`);
  }
  return trimmed;
}

function taskPayloadOf(row: { payload?: unknown }): Record<string, unknown> {
  const value = row?.payload;
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function apply(ctx: Context, cfg: SshDeviceConfig) {
  (ctx.component as any).dashboard?.addEntry({
    id: "device-ssh",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/device-ssh.js", import.meta.url).pathname,
    plugin: "device-ssh",
  });

  ctx.i18n({
    "device-ssh": {
      settings: { zh: "SSH 远程设备", en: "SSH remote devices", ja: "SSH リモートデバイス" },
    },
  });

  const db = ctx.component.database as Database;
  const connector = ctx.component.connector as ConnectorService;
  const ssh = ctx.component.ssh as SSHService;
  const terminals = new SSHTerminalManager(ssh.manager);
  const mcp = new SSHMCPManager(ssh.manager);
  ctx.affect(() => {
    terminals.dispose();
    mcp.dispose();
  });
  const remoteSandbox = new RemoteSshSandbox({
    allowUnsandboxed: cfg.allowUnsandboxedCommands === true,
    writableRoots: String(cfg.sandboxWritablePaths ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  });

  const connectionIdFor = (device: ConnectorDeviceRecord): string => {
    const id = String(device.desktop_instance_id ?? "").trim();
    if (!id) throw Error(`SSH device "${device.name || device.id}" is missing its SSH connection ID`);
    return id;
  };

  /**
   * Synchronize all active SSH connections of `userId` into
   * `advanced_chat_connector_devices` (`kind: "ssh"`), marking closed
   * connections offline so workspaces remain traceable.
   */
  const syncUserDevices = async (userId: number): Promise<ConnectorDeviceRecord[]> => {
    const activeConns = ssh.manager.list(userId).filter((c) => c.status === "connected");
    const activeByConnId = new Map(activeConns.map((c) => [c.id, c]));
    const existingRows = (await db.select("advanced_chat_connector_devices", {
      user_id: userId,
      kind: SSH_TYPE,
    })) as any[];

    const now = new Date().toISOString();
    const result: ConnectorDeviceRecord[] = [];
    const seenConnIds = new Set<string>();

    for (const row of existingRows) {
      const connId = String(row.desktop_instance_id ?? "");
      const active = activeByConnId.get(connId);
      if (active) {
        seenConnIds.add(connId);
        const values = {
          kind: SSH_TYPE,
          name: `${active.label} (SSH)`,
          hostname: active.host,
          os: "linux",
          arch: "ssh",
          version: "ssh2",
          mode: "platform",
          status: "online",
          remark: `${active.username}@${active.host}:${active.port}`,
          last_seen_at: now,
          updated_at: now,
        };
        await db.update("advanced_chat_connector_devices", { id: row.id }, values);
        const updated = await db.selectOne("advanced_chat_connector_devices", { id: row.id }) as any;
        if (updated) {
          const { token_hash: _hash, ...clean } = updated;
          result.push(clean as ConnectorDeviceRecord);
        }
      } else if (String(row.status ?? "") !== "offline") {
        await db.update("advanced_chat_connector_devices", { id: row.id }, {
          status: "offline",
          updated_at: now,
        });
      }
    }

    for (const conn of activeConns) {
      if (seenConnIds.has(conn.id)) continue;
      const created = await db.create("advanced_chat_connector_devices", {
        id: `sshdev_${conn.id}`,
        user_id: userId,
        token_hash: createHash("sha256")
          .update(randomBytes(32).toString("base64url"))
          .digest("hex"),
        kind: SSH_TYPE,
        name: `${conn.label} (SSH)`,
        hostname: conn.host,
        os: "linux",
        arch: "ssh",
        version: "ssh2",
        mode: "platform",
        status: "online",
        remark: `${conn.username}@${conn.host}:${conn.port}`,
        desktop_instance_id: conn.id,
        last_seen_at: now,
        created_at: now,
        updated_at: now,
      } as any);
      const { token_hash: _hash, ...clean } = created as any;
      result.push(clean as ConnectorDeviceRecord);
    }

    return result;
  };

  const remoteGit = async (userId: number, connId: string, cwd: string, args: string[], signal?: AbortSignal) => {
    const cmd = `git ${args.map(shellQuote).join(" ")}`;
    const res = await ssh.manager.exec(userId, connId, cmd, { cwd, timeout_ms: 60_000, source: "ai", signal });
    if (res.exit_code !== 0) {
      throw Error(res.stderr.trim() || res.stdout.trim() || `git ${args[0] ?? ""} failed (${res.exit_code})`);
    }
    return res.stdout;
  };

  const remoteGitStatus = async (userId: number, connId: string, input: Record<string, unknown>) => {
    const cwd = String(input.connector_workspace_path ?? input.workspace_path ?? input.path ?? "").trim() || "/";
    const compareBranch = String(input.compare_branch ?? "").trim();
    const currentBranch = (await remoteGit(userId, connId, cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim() || "HEAD";
    const branchesRaw = await remoteGit(userId, connId, cwd, ["branch", "--format=%(refname:short)"]).catch(() => "");
    const branches = branchesRaw.split(/\r?\n/).map((b) => b.trim()).filter(Boolean);
    let ahead = 0;
    let behind = 0;
    const ab = (await remoteGit(userId, connId, cwd, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]).catch(() => "")).trim();
    if (ab) {
      const [a, b] = ab.split(/\s+/).map(Number);
      if (Number.isFinite(a)) ahead = a;
      if (Number.isFinite(b)) behind = b;
    }
    const base = compareBranch ? assertSafeGitRef(compareBranch, "branch name") : "HEAD";
    const numstat = await remoteGit(userId, connId, cwd, ["-c", "core.quotepath=false", "diff", "--numstat", base, "--"]).catch(() => "");
    const counts = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [added, removed, ...rest] = line.split("\t");
      const file = rest.join("\t").trim();
      if (!file) continue;
      counts.set(file, {
        additions: Number.isFinite(Number(added)) ? Number(added) : 0,
        deletions: Number.isFinite(Number(removed)) ? Number(removed) : 0,
      });
    }
    const files: Array<Record<string, unknown>> = [];
    const porcelain = await remoteGit(userId, connId, cwd, ["-c", "core.quotepath=false", "status", "--porcelain"]).catch(() => "");
    for (const line of porcelain.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const x = line[0] ?? " ";
      const y = line[1] ?? " ";
      const status = line.slice(0, 2).trim() || "??";
      const staged = x !== " " && x !== "?";
      const unstaged = y !== " " || status === "??";
      const rest = line.slice(3).trim();
      const file = rest.includes(" -> ") ? rest.split(" -> ").pop()!.trim() : rest;
      const count = counts.get(file) ?? { additions: 0, deletions: 0 };
      const entry: Record<string, unknown> = {
        path: file,
        status,
        staged_status: staged ? x : "",
        worktree_status: status === "??" ? "U" : y !== " " ? y : "",
        staged,
        unstaged,
        ...count,
      };
      if (!status.includes("?")) {
        if (staged) {
          const sd = await remoteGit(userId, connId, cwd, ["-c", "core.quotepath=false", "diff", "--cached", "--", file]).catch(() => "");
          if (sd.trim()) entry.staged_diff = sd.trim();
        }
        if (unstaged) {
          const wd = await remoteGit(userId, connId, cwd, ["-c", "core.quotepath=false", "diff", "--", file]).catch(() => "");
          if (wd.trim()) entry.diff = wd.trim();
        }
        if (!entry.diff && entry.staged_diff) entry.diff = entry.staged_diff;
      }
      files.push(entry);
    }

    const headHash = (await remoteGit(userId, connId, cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    const logRaw = await remoteGit(userId, connId, cwd, [
      "-c", "core.quotepath=false", "log", "--topo-order", "-n", "40",
      "--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%aI%x1f%D",
    ]).catch(() => "");
    const commits = logRaw.split(/\r?\n/).filter((l) => l.trim()).map((line) => {
      const [hash = "", short_hash = "", parentsRaw = "", subject = "", author = "", date = "", refsRaw = ""] = line.split("\x1f");
      return {
        hash,
        short_hash,
        parents: parentsRaw.split(" ").filter(Boolean),
        subject,
        author,
        date,
        refs: refsRaw.split(",").map((r) => r.trim().replace(/^HEAD -> /, "")).filter(Boolean),
        is_head: Boolean(headHash && hash === headHash),
        is_outgoing: false,
      };
    });

    return {
      current_branch: currentBranch,
      compare_branch: compareBranch,
      branches,
      ahead,
      behind,
      changed_files: files.length,
      additions: files.reduce((s, f) => s + Number(f.additions ?? 0), 0),
      deletions: files.reduce((s, f) => s + Number(f.deletions ?? 0), 0),
      clean: files.length === 0,
      files,
      commits,
    };
  };

  const remoteGitAction = async (userId: number, connId: string, cwd: string, action: string, message: string, filePath: string, signal?: AbortSignal) => {
    const runGit = (args: string[]) => remoteGit(userId, connId, cwd, args, signal);
    const target = filePath.trim();
    switch (action) {
      case "stage":
        return { success: true, result: (await runGit(target ? ["add", "--", target] : ["add", "-A"])).trim() || "staged" };
      case "unstage":
        return { success: true, result: (await runGit(target ? ["reset", "HEAD", "--", target] : ["reset", "HEAD"])).trim() || "unstaged" };
      case "discard":
        if (target) {
          const tracked = await runGit(["ls-files", "--error-unmatch", "--", target]).then(() => true).catch(() => false);
          const out = tracked
            ? await runGit(["checkout", "--", target])
            : await runGit(["clean", "-fd", "--", target]);
          return { success: true, result: out.trim() || "discarded" };
        }
        return { success: true, result: (await runGit(["checkout", "--", "."])).trim() || "discarded" };
      case "commit": {
        const msg = message.trim();
        if (!msg) throw Error("A commit message is required");
        const stagedNames = (await runGit(["diff", "--cached", "--name-only"])).trim();
        if (!stagedNames) await runGit(["add", "-A"]);
        return { success: true, result: (await runGit(["commit", "-m", msg])).trim() || "committed" };
      }
      case "commit_push": {
        const msg = message.trim();
        if (!msg) throw Error("A commit message is required");
        const stagedNames = (await runGit(["diff", "--cached", "--name-only"])).trim();
        if (!stagedNames) await runGit(["add", "-A"]);
        const commitOut = await runGit(["commit", "-m", msg]);
        const branch = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
        const upstream = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "");
        const pushOut = upstream.trim()
          ? await runGit(["push"])
          : await runGit(["push", "--set-upstream", "origin", branch]);
        return { success: true, result: [commitOut.trim(), pushOut.trim()].filter(Boolean).join("\n") || "committed & pushed" };
      }
      case "fetch":
        return { success: true, result: (await runGit(["fetch", "--all", "--prune"])).trim() || "fetched" };
      case "pull":
        return { success: true, result: (await runGit(["pull"])).trim() || "pulled" };
      case "push":
        return { success: true, result: (await runGit(["push"])).trim() || "pushed" };
      case "checkout": {
        const branch = assertSafeGitRef(target, "branch name");
        return { success: true, result: (await runGit(["checkout", branch])).trim() || `switched to ${branch}` };
      }
      case "create_branch": {
        const branch = assertSafeGitRef(target, "branch name");
        return { success: true, result: (await runGit(["checkout", "-b", branch])).trim() || `created ${branch}` };
      }
      case "stash": {
        const args = message.trim() ? ["stash", "push", "-m", message.trim()] : ["stash", "push"];
        return { success: true, result: (await runGit(args)).trim() || "stashed" };
      }
      case "stash_pop":
        return { success: true, result: (await runGit(["stash", "pop"])).trim() || "popped stash" };
      case "rollback":
        return { success: true, result: (await runGit(["checkout", "--", "."])).trim() || "rolled back" };
      case "commit_files": {
        const commitHash = assertSafeCommitHash(target);
        const raw = await runGit(["-c", "core.quotepath=false", "show", "--name-status", "--format=", commitHash, "--"]);
        const files: Array<{ path: string; status: string; diff?: string }> = [];
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const [status = "M", ...rest] = line.split("\t");
          const fp = rest.join("\t").trim();
          if (!fp) continue;
          const diff = await runGit(["-c", "core.quotepath=false", "show", "--format=", commitHash, "--", fp]).catch(() => "");
          files.push({ path: fp, status: status.trim(), ...(diff.trim() ? { diff: diff.trim() } : {}) });
        }
        return { success: true, result: JSON.stringify({ hash: commitHash, files }) };
      }
      default:
        throw Error(`Unsupported git action: ${action}`);
    }
  };

  const runTask = async (
    task: ConnectorTaskRecord,
    device: ConnectorDeviceRecord,
    signal?: AbortSignal,
  ): Promise<{ success: boolean; result?: string; error_message?: string }> => {
    const payload = taskPayloadOf(task);
    const workspacePath = String(payload.connector_workspace_path ?? payload.workspace_path ?? task.workspace_path ?? "").trim();
    const userId = Number(task.user_id);
    const connId = connectionIdFor(device);
    try {
      if (String(task.action) === "git_action") {
        const outcome = await remoteGitAction(
          userId,
          connId,
          workspacePath || "/",
          String(payload.action ?? ""),
          String(payload.message ?? ""),
          String(payload.path ?? ""),
          signal,
        );
        return { success: true, result: outcome.result };
      }
      if (String(task.action) === "run_command") {
        if (!cfg.allowCommandExecution) return { success: false, error_message: "Remote SSH command execution is disabled" };
        const escalation = sandboxEscalation(payload);
        if (escalation && escalation.approved !== true) {
          return {
            success: false,
            error_message:
              "This command asked to run outside the sandbox and the request was not approved, so it did not run",
          };
        }
        if (escalation && !workspacePath) {
          return {
            success: false,
            error_message:
              "A command that runs outside the sandbox still needs a workspace folder; none is set for this session",
          };
        }
        const confined = !escalation && connectorTaskIsSandboxed(payload);
        const timeoutMs = Math.max(1000, Number(cfg.commandWaitMs) || 60_000);
        const commandText = String(payload.command ?? "");
        const outcome = confined
          ? await remoteSandbox.run(
              userId,
              connId,
              {
                workspace: workspacePath,
                cwd: workspacePath,
                command: commandText,
                timeoutMs,
                signal,
              },
              ssh.manager.exec.bind(ssh.manager),
            )
          : await ssh.manager.exec(userId, connId, commandText, {
              cwd: workspacePath || undefined,
              timeout_ms: timeoutMs,
              source: "ai",
              signal,
            });
        return {
          success: outcome.exit_code === 0,
          result: [
            `$ ${outcome.command}`,
            `cwd: ${outcome.cwd || "~"}`,
            `ssh: ${device.name}`,
            ...("backend" in outcome && outcome.backend
              ? [`sandbox: ${outcome.backend}`]
              : []),
            ...(escalation
              ? [
                  `sandbox: none (the user approved running outside the workspace${
                    escalation.reason ? `: ${escalation.reason}` : ""
                  })`,
                ]
              : []),
            `exit_code: ${outcome.exit_code ?? -1}`,
            ...(outcome.stdout ? [`stdout:\n${outcome.stdout}`] : []),
            ...(outcome.stderr ? [`stderr:\n${outcome.stderr}`] : []),
          ].join("\n"),
          ...(outcome.exit_code === 0 ? {} : { error_message: outcome.stderr.trim() || `exit code ${outcome.exit_code}` }),
        };
      }
      return { success: false, error_message: `Unsupported SSH device task: ${task.action}` };
    } catch (error) {
      return { success: false, error_message: error instanceof Error ? error.message : String(error) };
    }
  };

  const waitForTask = async (userId: number, taskId: string) => {
    const deadline = Date.now() + Math.max(1000, Number(cfg.commandWaitMs) || 60_000);
    for (;;) {
      const row: any = await db.selectOne("advanced_chat_connector_tasks", { id: taskId, user_id: userId });
      if (!row) return { task_id: taskId, status: "unknown" };
      const status = String(row.status ?? "");
      if (status === "completed" || status === "failed" || status === "rejected" || status === "cancelled") {
        return {
          task_id: taskId,
          status,
          output: String(row.result ?? "").trim(),
          error: String(row.error_message ?? "").trim() || undefined,
        };
      }
      if (Date.now() >= deadline) {
        return { task_id: taskId, status, message: "The remote SSH command is still running." };
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  };

  const resolveVerifiedRemotePath = async (
    userId: number,
    connId: string,
    requested: string,
    workspacePath: string,
  ): Promise<string> => {
    const target = resolveScopedRemotePath(requested, workspacePath);
    const root = workspacePath.trim();
    if (!root) return target;
    const normRoot = path.posix.normalize(root);
    const script = [
      "resolve_p() {",
      '  p="$1"',
      '  if command -v realpath >/dev/null 2>&1; then realpath -m -- "$p" 2>/dev/null && return; fi',
      '  if command -v readlink >/dev/null 2>&1; then readlink -f -- "$p" 2>/dev/null && return; fi',
      '  printf "%s\\n" "$p"',
      "}",
      `resolve_p ${shellQuote(normRoot)}`,
      `resolve_p ${shellQuote(target)}`,
    ].join("\n");
    const res = await ssh.manager.exec(userId, connId, script, { timeout_ms: 5_000 });
    const lines = String(res.stdout ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      const realRoot = path.posix.normalize(lines[0]);
      const realTarget = path.posix.normalize(lines[1]);
      const rel = path.posix.relative(realRoot, realTarget);
      if (rel !== "" && (rel.startsWith("..") || path.posix.isAbsolute(rel))) {
        throw Error(`Path "${requested}" resolves outside the workspace "${workspacePath}"`);
      }
    }
    return target;
  };

  const type: ConnectorType = {
    id: SSH_TYPE,
    label: { zh: "SSH 远程主机", en: "SSH Remote Host", ja: "SSH リモートホスト" },
    description: {
      zh: "由活跃 SSH 连接驱动的远程设备，支持浏览远程目录、读写代码、Git 与命令执行。",
      en: "Remote device powered by an active SSH connection for browsing, editing, Git, and commands.",
      ja: "アクティブな SSH 接続で駆動するリモートデバイス。",
    },
    autoConnect: true,
    creatable: true,
    removable: true,
    capabilities: CAPABILITIES,
    ensureDevice: async (userId) => {
      const synced = await syncUserDevices(userId);
      return synced[0] as ConnectorDeviceRecord;
    },
    createDevice: async (userId, input) => {
      const host = String(input.host ?? "").trim();
      const username = String(input.username ?? "").trim();
      if (!host || !username) {
        throw Error("Host and username are required");
      }
      const password = input.password !== undefined ? String(input.password) : undefined;
      const privateKey = input.private_key !== undefined ? String(input.private_key) : undefined;
      if (!password && !(privateKey && privateKey.trim())) {
        throw Error("Password or private key is required");
      }
      const info = await ssh.manager.connect(userId, {
        label: String(input.label ?? "").trim() || `${username}@${host}`,
        host,
        port: input.port !== undefined ? Number(input.port) : 22,
        username,
        password,
        private_key: privateKey,
        passphrase: input.passphrase !== undefined ? String(input.passphrase) : undefined,
        cwd: input.cwd !== undefined && String(input.cwd).trim() ? String(input.cwd).trim() : undefined,
      });
      const synced = await syncUserDevices(userId);
      const device = synced.find((entry) => entry.desktop_instance_id === info.id);
      if (!device) {
        throw Error("Failed to register connected SSH device");
      }
      return device;
    },
    onRemove: async (userId, device) => {
      const connId = String(device.desktop_instance_id ?? "").trim();
      if (connId) {
        remoteSandbox.forget(connId);
        ssh.manager.disconnect(userId, connId);
      }
    },
    actions: {
      list_directories: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        const requested = String(input.path ?? input.workspace_path ?? "").trim();
        const connInfo = ssh.manager.get(userId, connId);
        const target = requested || connInfo?.cwd || "/";
        const listed = await ssh.manager.listDirectory(userId, connId, target);
        return {
          path: listed.path,
          directories: listed.entries
            .filter((entry) => entry.type === "directory")
            .map((entry) => ({ name: entry.name, path: entry.path, kind: "folder" as const })),
        };
      },
      list_directory: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        return ssh.manager.listDirectory(userId, connId, target);
      },
      list_files: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        return ssh.manager.listDirectory(userId, connId, target);
      },
      read_file: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        return ssh.manager.readFile(userId, connId, target);
      },
      write_file: async (userId, input, device) => {
        if (!cfg.allowFileWrite) throw Error("Remote SSH file writes are disabled");
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        return ssh.manager.writeFile(userId, connId, target, String(input.content ?? ""));
      },
      create_directory: async (userId, input, device) => {
        if (!cfg.allowFileWrite) throw Error("Remote SSH file writes are disabled");
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        const res = await ssh.manager.exec(userId, connId, `mkdir -p -- ${shellQuote(target)}`, {
          cwd: root || undefined,
          timeout_ms: 30_000,
          source: "ai",
        });
        if (res.exit_code !== 0) {
          throw Error(res.stderr.trim() || res.stdout.trim() || `create_directory failed (exit ${res.exit_code})`);
        }
        return { path: target };
      },
      copy_path: async (userId, input, device) => {
        if (!cfg.allowFileWrite) throw Error("Remote SSH file writes are disabled");
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const source = await resolveVerifiedRemotePath(userId, connId, String(input.source_path ?? input.from ?? input.path ?? ""), root);
        const dest = await resolveVerifiedRemotePath(userId, connId, String(input.destination_path ?? input.to ?? input.target_path ?? ""), root);
        const destDir = path.posix.dirname(dest);
        const res = await ssh.manager.exec(
          userId,
          connId,
          `mkdir -p ${shellQuote(destDir)} && cp -a -- ${shellQuote(source)} ${shellQuote(dest)}`,
          { cwd: root || undefined, timeout_ms: 60_000, source: "ai" },
        );
        if (res.exit_code !== 0) {
          throw Error(res.stderr.trim() || res.stdout.trim() || `copy_path failed (exit ${res.exit_code})`);
        }
        return { ok: true, source_path: source, destination_path: dest };
      },
      terminal_open: (userId, input, device) =>
        terminals.execute(userId, connectionIdFor(device), `${userId}:${String(device.id)}`, "terminal_open", input),
      terminal_input: (userId, input, device) =>
        terminals.execute(userId, connectionIdFor(device), `${userId}:${String(device.id)}`, "terminal_input", input),
      terminal_read: (userId, input, device) =>
        terminals.execute(userId, connectionIdFor(device), `${userId}:${String(device.id)}`, "terminal_read", input),
      terminal_resize: (userId, input, device) =>
        terminals.execute(userId, connectionIdFor(device), `${userId}:${String(device.id)}`, "terminal_resize", input),
      terminal_close: (userId, input, device) =>
        terminals.execute(userId, connectionIdFor(device), `${userId}:${String(device.id)}`, "terminal_close", input),
      mcp_list_tools: (userId, input, device) =>
        mcp.listTools(userId, connectionIdFor(device), input),
      mcp_call_tool: (userId, input, device) =>
        mcp.callTool(userId, connectionIdFor(device), input),
      list_mcp_processes: (_userId, _input, device) =>
        mcp.listProcesses(connectionIdFor(device)),
      stop_mcp_process: (_userId, input) =>
        mcp.stop(String(input.key ?? "")),
      replace_text: async (userId, input, device) => {
        if (!cfg.allowFileWrite) throw Error("Remote SSH file writes are disabled");
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        return ssh.manager.replaceText(
          userId,
          connId,
          target,
          String(input.old_text ?? ""),
          String(input.new_text ?? ""),
          input.replace_all === true,
        );
      },
      file_sha256: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        const root = String(input.workspace_path ?? input.connector_workspace_path ?? "").trim();
        const target = await resolveVerifiedRemotePath(userId, connId, String(input.path ?? ""), root);
        const file = await ssh.manager.readFile(userId, connId, target);
        return {
          path: file.path,
          sha256: createHash("sha256").update(file.content, "utf8").digest("hex"),
        };
      },
      git_status: async (userId, input, device) => {
        const connId = connectionIdFor(device);
        return remoteGitStatus(userId, connId, input);
      },
      git_action: async (userId, input, device) => {
        return connector.createTask(userId, {
          device_id: String(device.id),
          action: "git_action",
          workspace_path: String(input.connector_workspace_path ?? input.workspace_path ?? ""),
          run_id: String(input.run_id ?? ""),
          payload: input,
          requiresApproval: connectorTaskNeedsApproval(input),
        });
      },
      run_command: async (userId, input, device) => {
        const escalation = sandboxEscalationRequest(input);
        const requiresApproval = connectorTaskNeedsApproval(input) || Boolean(escalation);
        const task = await connector.createTask(userId, {
          device_id: String(device.id),
          action: "run_command",
          workspace_path: String(input.connector_workspace_path ?? input.workspace_path ?? ""),
          run_id: String(input.run_id ?? ""),
          payload: input,
          requiresApproval,
          ...(escalation ? { escalation } : {}),
        });
        return waitForTask(userId, String(task.id));
      },
    },
    runTask,
  };

  ctx.affect(connector.registerType(type));
  ctx.registerComponent("device-ssh", { type: () => type, syncUserDevices });

  // Periodically sweep queued SSH device tasks (guarded against overlapping ticks)
  let sweeping = false;
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const devices = (await db.select("advanced_chat_connector_devices", { kind: SSH_TYPE })) as any[];
      for (const device of devices) {
        if (String(device.status ?? "") !== "online") continue;
        for (const status of ["queued", "approved"]) {
          const tasks = (await db.select("advanced_chat_connector_tasks", {
            device_id: device.id,
            status,
          })) as any[];
          for (const task of tasks) {
            await connector.executeTask(Number(device.user_id), String(task.id));
          }
        }
      }
    } finally {
      sweeping = false;
    }
  };
  ctx.setInterval(() => {
    void sweep().catch(() => undefined);
  }, 2_000);
}
