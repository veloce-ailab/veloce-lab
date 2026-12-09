// Makes the machine running this Yumeri instance a connector.
//
// Every other connector is a separate agent that holds a token and polls for
// work. This one is already there: the process that would dispatch the work is
// the process that can do it, so its device is online whenever the instance is
// — that is the "auto connect" — and it executes its own task queue instead of
// waiting for an agent to collect it.
//
// The connector plugin owns the device table and the action routing; all this
// plugin does is register a connector type with the actions this host can serve
// and the way it lets the user pick a folder.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { normalize } from "node:path";
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  connectorTaskIsSandboxed,
  connectorTaskNeedsApproval,
  sandboxEscalation,
  sandboxEscalationRequest,
} from "@velocelab/connector";
import { Sandbox, type SandboxService } from "./sandbox/index.js";
export * from "./sandbox/index.js";
import type {
  ConnectorDeviceRecord,
  ConnectorService,
  ConnectorTaskRecord,
  ConnectorType,
} from "@velocelab/connector";
import { Context, Database, Schema } from "yumeri";
import {
  fileSha256,
  gitAction,
  gitStatus,
  hostInfo,
  listDirectories,
  listDirectory,
  listWindowsDrives,
  readTextFile,
  replaceText,
  runCommand,
  copyPath,
  createDirectory,
  writeTextFile,
} from "./actions.js";
import { pickFolder } from "./dialog.js";
import { LocalMCPManager } from "./mcp.js";
import { LocalTerminalManager } from "./terminal.js";
import { resolveInsideWorkspace } from "./actions.js";
import { spawn } from "node:child_process";
import { platform } from "node:os";
const runExternal = (command: string, args: string[]) => new Promise<void>((resolve, reject) => {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.once("error", reject);
  child.once("spawn", () => { child.unref(); resolve() });
});

async function openLocalPath(input: Record<string, unknown>, kind: "file-manager" | "terminal" | "vscode") {
  const root = String(input.workspace_path ?? "").trim();
  const requested = String(input.path ?? root).trim();
  if (!root || !requested) throw Error("A workspace path is required");
  const target = resolveInsideWorkspace(requested, root);
  if (!(await stat(target)).isDirectory()) throw Error("Path is not a directory");
  const os = platform();
  if (kind === "file-manager") {
    if (os === "win32") await runExternal("explorer.exe", [target]);
    else if (os === "darwin") await runExternal("open", [target]);
    else await runExternal("xdg-open", [target]);
  } else if (kind === "vscode") {
    await runExternal("code", [target]);
  } else if (os === "win32") {
    await runExternal("wt.exe", ["-d", target]);
  } else if (os === "darwin") {
    await runExternal("open", ["-a", "Terminal", target]);
  } else {
    await runExternal("x-terminal-emulator", ["--working-directory", target]);
  }
  return { ok: true, path: target };
}

// `advanced-chat` owns the device and task tables, so it has to have run first.
export const depend = ["database", "advanced-chat", "connector"];
export const provide = ["device-local"];
export interface LocalDeviceConfig {
  commandWaitMs: string;
  allowCommandExecution: boolean;
  allowFileWrite: boolean;
  allowMcpProcesses: boolean;
  adminOnly: boolean;
  allowUnsandboxedCommands: boolean;
  sandboxWritablePaths: string;
}
export const config: Schema<LocalDeviceConfig> = Schema.object({
  commandWaitMs: Schema.string("Maximum time waiting for a local command").key("device-local.config.commandWaitMs").default("60000"),
  allowCommandExecution: Schema.boolean("Allow local command execution").key("device-local.config.allowCommandExecution").default(true),
  allowFileWrite: Schema.boolean("Allow local file writes").key("device-local.config.allowFileWrite").default(true),
  allowMcpProcesses: Schema.boolean("Allow local MCP processes").key("device-local.config.allowMcpProcesses").default(true),
  adminOnly: Schema.boolean("Restrict local host connector to administrators").key("device-local.config.adminOnly").default(true),
  allowUnsandboxedCommands: Schema.boolean("Run local commands unconfined on hosts that provide no kernel sandbox").key("device-local.config.allowUnsandboxedCommands").default(false),
  sandboxWritablePaths: Schema.string("Extra directories a confined local command may write, one absolute path per line").key("device-local.config.sandboxWritablePaths").default(""),
});
/** The connector type id, which is also the device's `kind`. */
export const LOCAL_TYPE = "local";
declare module "yumeri" {
  interface Components {
    "device-local": { type(): ConnectorType; sandbox: SandboxService };
  }
}

/**
 * Actions this host answers. `run_command` is here, but only as a queued task:
 * running an arbitrary shell command on the host from a chat tool is exactly
 * what confinement exists for, so it is never answered inline — the session's
 * approval mode decides the terms: `sandbox` runs it under a kernel sandbox,
 * `assistant` asks the approval assistant first, `full_access` runs it as the
 * host user. A sandbox-mode command may also ask the user for one command out
 * of the sandbox (`request_full_access`), which is a decision and not a mode.
 */
const CAPABILITIES = [
  "list_directories",
  "list_windows_drives",
  "pick_directory",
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
  "open_file_manager",
  "open_terminal",
  "open_vscode",
];

/**
 * How long a chat request waits for a queued command before giving up and
 * telling the model to ask again. Long enough for an approved build, short
 * enough that a run does not look hung while the user reads the prompt.
 */
const COMMAND_WAIT_MS = 60_000;

/** How long a confined command may run before the sandbox gives up on it. */
const commandTimeoutMs = 120_000;

/**
 * A queued task's payload as an object.
 *
 * The row stores JSON; an unreadable payload means "nothing was recorded", which
 * is the safe reading for every decision this file makes from it.
 */
function taskPayloadOf(row: { payload?: unknown }): Record<string, unknown> {
  const value = row?.payload;
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function apply(ctx: Context, cfg: LocalDeviceConfig) {
  ctx.i18n({
    "device-local": {
      settings: { zh: "本机连接器", en: "Local connector", ja: "ローカル接続" },
    },
  });
  const db = ctx.component.database as Database;
  const connector = ctx.component.connector as ConnectorService;
  // Confinement is owned by device-local's built-in Sandbox.
  const sandbox = new Sandbox({
    writableRoots: String(cfg.sandboxWritablePaths ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    allowUnsandboxed: cfg.allowUnsandboxedCommands === true,
  });
  const mcp = new LocalMCPManager();
  ctx.affect(() => mcp.dispose());
  const terminals = new LocalTerminalManager();
  ctx.affect(() => terminals.dispose());
  const assertLocalAccess = async (userId: number) => {
    if (cfg.adminOnly === false || userId === 0) return;
    const account = await db.selectOne("users" as any, { id: userId } as any) as { is_admin?: boolean | number } | undefined;
    if (!account || !account.is_admin) {
      throw Error("Permission denied: local host connector requires administrator access");
    }
  };
  const terminalAction = async (userId: number, deviceId: string, action: string, input: Record<string, unknown>) => {
    await assertLocalAccess(userId);
    if (!cfg.allowCommandExecution) throw Error("Local command execution is disabled");
    return terminals.execute(`${userId}:${deviceId}`, action, input);
  };

  /**
   * The auto-connect hook: one device per user for this machine, kept online. A
   * token hash is still written because the table makes it unique and a device
   * row without one would collide with the next user's.
   */
  const ensureDevice = async (userId: number): Promise<ConnectorDeviceRecord> => {
    const info = await hostInfo();
    const existing: any = await db.selectOne(
      "advanced_chat_connector_devices",
      { user_id: userId, kind: LOCAL_TYPE },
    );
    const now = new Date().toISOString();
    const values = {
      // The kind *is* the connector type id; leaving it out would fall back to
      // the table's "cli" default and the device would look like an external
      // agent nobody started.
      kind: LOCAL_TYPE,
      name: `${info.hostname || "local"} (${LOCAL_TYPE})`,
      hostname: info.hostname,
      os: info.os,
      arch: info.arch,
      version: info.version,
      mode: "platform",
      status: "online",
      last_seen_at: now,
      updated_at: now,
    };
    let row: any;
    if (existing) {
      await db.update(
        "advanced_chat_connector_devices",
        { id: existing.id },
        values,
      );
      row = await db.selectOne("advanced_chat_connector_devices", {
        id: existing.id,
      });
    } else {
      row = await db.create("advanced_chat_connector_devices", {
        id: randomUUID(),
        user_id: userId,
        token_hash: createHash("sha256")
          .update(randomBytes(32).toString("base64url"))
          .digest("hex"),
        remark: "",
        desktop_instance_id: randomUUID(),
        created_at: now,
        ...values,
      } as any);
    }
    const { token_hash: _hash, ...device } = row;
    return device as ConnectorDeviceRecord;
  };

  /** Runs one queued task on this machine. */
  const runTask = async (
    task: ConnectorTaskRecord,
    _device?: ConnectorDeviceRecord,
    signal?: AbortSignal,
  ): Promise<{ success: boolean; result?: string; error_message?: string }> => {
    const payload = taskPayloadOf(task);
    const workspacePath = String(
      payload.connector_workspace_path ??
        payload.workspace_path ??
        task.workspace_path ??
        "",
    );
    try {
      await assertLocalAccess(Number(task.user_id));
      signal?.throwIfAborted();
      if (terminals.supports(String(task.action))) {
        const result = await terminalAction(Number(task.user_id), String(task.device_id), String(task.action), { ...payload, workspace_path: workspacePath });
        return { success: true, result: JSON.stringify(result) };
      }
      if (String(task.action) === "git_action") {
        const outcome = await gitAction(
          String(payload.action ?? ""),
          workspacePath,
          String(payload.message ?? ""),
          String(payload.path ?? ""),
          signal,
        );
        return { success: true, result: outcome.result };
      }
      if (String(task.action) === "run_command") {
        if (!cfg.allowCommandExecution) return { success: false, error_message: "Local command execution is disabled" };
        // An escalation counts only once the user approved it. A request that
        // was rejected never reaches this point, and a task carrying a request
        // nobody answered is refused rather than run: widening a command the
        // user did not agree to is the one thing this must never do.
        const escalation = sandboxEscalation(payload);
        if (escalation && escalation.approved !== true)
          return {
            success: false,
            error_message:
              "This command asked to run outside the sandbox and the request was not approved, so it did not run",
          };
        // The task's own workspace path wins over anything in the payload, so a
        // command cannot be talked into running outside the folder the session
        // works in. A sandbox-mode session gets the same boundary from the
        // kernel instead of from the task; an approved escalation is the only
        // way past it, for the one command it was granted for.
        //
        // An escalation lifts the write boundary, not the idea of a working
        // folder: a session without one keeps the sandbox's own refusal instead
        // of quietly falling back to the directory the server was started in.
        if (escalation && !workspacePath)
          return {
            success: false,
            error_message:
              "A command that runs outside the sandbox still needs a workspace folder; none is set for this session",
          };
        const confined = !escalation && connectorTaskIsSandboxed(payload);
        const outcome = confined
          ? await sandbox.run({
              workspace: workspacePath,
              cwd: workspacePath,
              command: String(payload.command ?? ""),
              windowsShell: payload.shell === "pwsh" ? "pwsh" : "cmd",
              timeoutMs: commandTimeoutMs,
              signal,
            })
          : await runCommand({ ...payload, workspace_path: workspacePath }, signal);
        return {
          success: outcome.exit_code === 0,
          result: [
            `$ ${outcome.command}`,
            `cwd: ${outcome.cwd}`,
            // Naming the backend tells the model which boundary it just hit, so
            // a refusal reads as the policy and not as a broken command. An
            // approved escalation says the opposite in the same place: the
            // command ran with the host user's own rights.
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
            `exit code: ${outcome.exit_code}`,
            outcome.output,
          ]
            .filter((line) => line !== "")
            .join("\n"),
          error_message:
            outcome.exit_code === 0
              ? undefined
              : `exit code ${outcome.exit_code}`,
        };
      }
      return {
        success: false,
        error_message: `This machine cannot run the task action "${task.action}"`,
      };
    } catch (error) {
      return {
        success: false,
        error_message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  /**
   * Whether a queued action has to be approved first. Only `assistant` waits for
   * a decision: `sandbox` runs the work itself (a command under the kernel
   * sandbox) and `full_access` asks nobody. `@velocelab/connector` owns that
   * vocabulary so the external agent and this one cannot drift apart.
   */
  const needsApproval = (input: Record<string, unknown>) =>
    connectorTaskNeedsApproval(input);



  /**
   * Waits for a queued task to settle, so a command's output reaches the model
   * in the same turn. A task that is still waiting for approval is waited for
   * too — the user may be looking at the prompt right now — but only for as long
   * as a chat request can reasonably stay open; after that the model is told to
   * ask again rather than left hanging.
   */
  const waitForTask = async (userId: number, taskId: string) => {
    const deadline = Date.now() + Math.max(1000, Number(cfg.commandWaitMs) || COMMAND_WAIT_MS);
    for (;;) {
      const row: any = await db.selectOne("advanced_chat_connector_tasks", {
        id: taskId,
        user_id: userId,
      });
      if (!row) return { task_id: taskId, status: "unknown" };
      const status = String(row.status ?? "");
      if (status === "completed" || status === "failed" || status === "rejected" || status === "cancelled")
        return {
          task_id: taskId,
          status,
          output: String(row.result ?? "").trim(),
          error: String(row.error_message ?? "").trim() || undefined,
        };
      if (Date.now() >= deadline)
        return {
          task_id: taskId,
          status,
          message:
            status === "pending_approval"
              ? `${sandboxEscalation(taskPayloadOf(row))
                  ? "The command is waiting for your approval to run outside the sandbox"
                  : "The command is waiting for your approval"}; approve it on the device page and run the tool again to see the output.`
              : "The command is still running. Check this task on the device page for its result.",
        };
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };

  const type: ConnectorType = {
    id: LOCAL_TYPE,
    label: { zh: "本机", en: "This computer", ja: "このコンピューター" },
    description: {
      zh: "运行 Yumeri 的这台计算机本身，自动连接，无需令牌或客户端。",
      en: "The machine running Yumeri, connected automatically — no token, no client.",
      ja: "Yumeri を実行しているコンピューター。トークン不要で自動接続します。",
    },
    autoConnect: true,
    // Nothing to install and nothing to authorise, so no token is minted for it.
    creatable: false,
    // Part of the installation rather than something the user set up: it would
    // come back on the next listing anyway, and a deployment without it has no
    // connector at all.
    removable: false,
    capabilities: CAPABILITIES,
    ensureDevice,
    pickDirectory: async (userId, input) => {
      await assertLocalAccess(userId);
      const result = await pickFolder({
        title:
          String(input.title ?? "").trim() ||
          "Select a workspace folder",
        initialPath: String(
          input.path ?? input.connector_workspace_path ?? "",
        ).trim(),
      });
      if (result.cancelled) return { path: "", cancelled: true };
      // The picker may return a file manager's own spelling of the folder
      // (a trailing separator, a `/` on Windows); the workspace stores a path
      // the rest of the system can resolve, so normalise it here.
      return { path: normalize(result.path), cancelled: false };
    },
    actions: Object.fromEntries(
      Object.entries({
        ...Object.fromEntries(CAPABILITIES.filter((action) => terminals.supports(action)).map((action) => [action,
          (userId: number, input: Record<string, unknown>, device: ConnectorDeviceRecord) => terminalAction(userId, String(device.id), action, input),
        ])),
        list_directories: (_userId: number, input: Record<string, unknown>) => listDirectories(input),
        list_windows_drives: () => listWindowsDrives(),
        list_directory: (_userId: number, input: Record<string, unknown>) => listDirectory(input),
        list_files: (_userId: number, input: Record<string, unknown>) => listDirectory(input),
        read_file: (_userId: number, input: Record<string, unknown>) => readTextFile(input),
        write_file: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowFileWrite) throw Error("Local file writes are disabled"); return writeTextFile(input); },
        copy_path: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowFileWrite) throw Error("Local file writes are disabled"); return copyPath(input); },
        create_directory: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowFileWrite) throw Error("Local file writes are disabled"); return createDirectory(input); },
        replace_text: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowFileWrite) throw Error("Local file writes are disabled"); return replaceText(input); },
        file_sha256: (_userId: number, input: Record<string, unknown>) => fileSha256(input),
        git_status: (_userId: number, input: Record<string, unknown>) => gitStatus(input),
        git_action: async (userId: number, input: Record<string, unknown>, device: ConnectorDeviceRecord) => {
          return connector.createTask(userId, {
            device_id: String(device.id),
            action: "git_action",
            workspace_path: String(input.connector_workspace_path ?? ""),
            run_id: String(input.run_id ?? ""),
            payload: input,
            requiresApproval: needsApproval(input),
          });
        },
        mcp_list_tools: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowMcpProcesses) throw Error("Local MCP processes are disabled"); return mcp.listTools(input); },
        mcp_call_tool: (_userId: number, input: Record<string, unknown>) => { if (!cfg.allowMcpProcesses) throw Error("Local MCP processes are disabled"); return mcp.callTool(input); },
        list_mcp_processes: () => mcp.listProcesses(),
        stop_mcp_process: (_userId: number, input: Record<string, unknown>) => mcp.stop(String(input.key ?? "")),
        open_file_manager: (_userId: number, input: Record<string, unknown>) => openLocalPath(input, "file-manager"),
        open_terminal: (_userId: number, input: Record<string, unknown>) => openLocalPath(input, "terminal"),
        open_vscode: (_userId: number, input: Record<string, unknown>) => openLocalPath(input, "vscode"),
        run_command: async (userId: number, input: Record<string, unknown>, device: ConnectorDeviceRecord) => {
          const escalation = sandboxEscalationRequest(input);
          const requiresApproval = needsApproval(input) || Boolean(escalation);
          const task = await connector.createTask(userId, {
            device_id: String(device.id),
            action: "run_command",
            workspace_path: String(input.connector_workspace_path ?? ""),
            run_id: String(input.run_id ?? ""),
            payload: input,
            requiresApproval,
            ...(escalation ? { escalation } : {}),
          });
          return await waitForTask(userId, String(task.id));
        },
      }).map(([actionName, handler]) => [
        actionName,
        async (userId: number, input: Record<string, unknown>, device: ConnectorDeviceRecord) => {
          await assertLocalAccess(userId);
          return handler(userId, input, device);
        },
      ]),
    ),
    runTask,
  };
  connector.registerType(type);
  ctx.registerComponent("device-local", { type: () => type, sandbox });

  /**
   * Tasks queued by the chat runtime go straight into the table, and this
   * machine is its own agent, so a short sweep takes them — the in-process
   * equivalent of the long poll an external connector would run. Only `queued`
   * and approved tasks are taken; one waiting for approval is left for the user.
   */
  const sweep = async () => {
    const devices: any[] = await db.select("advanced_chat_connector_devices", {
      kind: LOCAL_TYPE,
    });
    for (const device of devices) {
      if (String(device.status ?? "") !== "online") continue;
      for (const status of ["queued", "approved"]) {
        const tasks: any[] = await db.select("advanced_chat_connector_tasks", {
          device_id: device.id,
          status,
        });
        for (const task of tasks)
          await connector.executeTask(Number(device.user_id), String(task.id));
      }
    }
  };
  // The context clears this timer when the plugin is unloaded, so a reload does
  // not leave a second sweep running beside the new one.
  ctx.setInterval(() => {
    void sweep().catch(() => undefined);
  }, 2_000);
  // A restart must not strand the work that was queued before it.
  void sweep().catch(() => undefined);
}
