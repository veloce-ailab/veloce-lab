import { randomBytes, createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Context, Schema } from "yumeri";
import type {
  HarnessAgent,
  HarnessConnectorDevice,
  HarnessSession,
  AdvancedChatSessionFolder,
} from "./types.js";
import type * as ModelTypes from "./types.js";
import { registerAdvancedChatRoutes } from "./routes.js";
import { registerStudioTools } from "./studio.js";
import { registerAskUserTool } from "./ask-user.js";
import { filterToolsByDisabledGroups } from "./tool-groups.js";
import { uniqueToolsByName } from "./tool-registry.js";
import {
  conversationRecords,
  mergeConversationOperations,
  mergeConversationTools,
  readConversationRecords,
  type ConversationOperation,
  type ConversationToolCall,
} from "./conversation-records.js";
import { attachImageFiles, fileResponse, registerChatFileRoutes, storeChatFile } from "./files.js";
import { fetchCompletionWithRetry } from "./completion-runtime.js";
import type { ChatStreamEvent } from "./stream.js";
import { registerSessionTaskTools } from "./session-tasks.js";
import { registerRunTools } from "./run-tools.js";
import { registerChatMessages } from "./messages.js";
import { historyMessages } from "./history-messages.js";
import { extractTokenUsage } from "@velocelab/adapters";
import type { ChatMessage } from "@velocelab/adapters";
import "@velocelab/dashboard";
import "@velocelab/file";
import "@velocelab/database-core";
import { ensureTables } from "./tables.js";
import {
  applyContextReplacement,
  compactContextMessages,
  DEFAULT_MAX_CONTEXT_TOKENS,
  estimateMessagesTokens,
  estimateTextTokens,
} from "./context-budget.js";
import type {
  AgentModelStep,
  AgentRuntimeService,
  Operation,
  OperationIntent,
  OperationSnapshot,
  OperationTypeDefinition,
} from "@velocelab/agent-runtime";

export * from "./types.js";

export const depend = ["agent-runtime", "database", "dashboard", "file", "adapters", "message"];
export const provide = ["advanced-chat"];

declare module "@yumerijs/types" {
  interface Tables {
    channels: ModelTypes.Channel;
    models: ModelTypes.Model;
    model_configs: ModelTypes.ModelConfig;
    advanced_chat_agents: ModelTypes.HarnessAgent;
    advanced_chat_connector_devices: ModelTypes.HarnessConnectorDevice;
    advanced_chat_connector_tasks: ModelTypes.HarnessConnectorTask;
    advanced_chat_sessions: ModelTypes.HarnessSession;
    advanced_chat_messages: ModelTypes.HarnessMessage;
    advanced_chat_runs: ModelTypes.HarnessRun;
    advanced_chat_user_settings: ModelTypes.HarnessUserSettings;
    advanced_chat_mcp_servers: ModelTypes.HarnessMCPServer;
    advanced_chat_files: ModelTypes.AdvancedChatFile;
    advanced_chat_knowledge_bases: ModelTypes.AdvancedChatKnowledgeBase;
    advanced_chat_memory_documents: ModelTypes.AdvancedChatMemoryDocument;
    advanced_chat_knowledge_documents: ModelTypes.AdvancedChatKnowledgeDocument;
    advanced_chat_connector_credentials: ModelTypes.AdvancedChatConnectorCredential;
    advanced_chat_connector_credential_bindings: ModelTypes.AdvancedChatConnectorCredentialBinding;
    advanced_chat_skill_packages: ModelTypes.AdvancedChatSkillPackage;
    advanced_chat_packaged_skills: ModelTypes.AdvancedChatPackagedSkill;
    advanced_chat_skill_package_files: ModelTypes.AdvancedChatSkillPackageFile;
    advanced_chat_knowledge_chunks: ModelTypes.AdvancedChatKnowledgeChunk;
    advanced_chat_run_events: ModelTypes.AdvancedChatRunEvent;
    advanced_chat_chat_groups: ModelTypes.AdvancedChatChatGroup;
    advanced_chat_chat_group_members: ModelTypes.AdvancedChatChatGroupMember;
    advanced_chat_chat_group_messages: ModelTypes.AdvancedChatChatGroupMessage;
    advanced_chat_private_conversations: ModelTypes.AdvancedChatPrivateConversation;
    advanced_chat_private_messages: ModelTypes.AdvancedChatPrivateMessage;
    advanced_chat_scheduled_tasks: ModelTypes.AdvancedChatScheduledTask;
    advanced_chat_deliveries: ModelTypes.AdvancedChatDelivery;
    advanced_chat_workspaces: ModelTypes.AdvancedChatWorkspace;
    advanced_chat_workspace_files: ModelTypes.AdvancedChatWorkspaceFile;
    advanced_chat_session_tasks: ModelTypes.AdvancedChatSessionTask;
    advanced_chat_session_folders: ModelTypes.AdvancedChatSessionFolder;
  }
}

export interface AdvancedChatConfig {
  connectorOnlineWindowSeconds: string;
  retryAttempts: number;
  maxToolRounds: number;
  maxAssistantToolRounds: number;
  assistantRetryAttempts: number;
  retryDelayMs: number;
  retryMaxDelayMs: number;
  requestTimeoutMs: number;
}

export interface ToolMountTarget {
  sessionId?: string;
  runId?: string;
}

export interface ToolMountOptions {
  source?: string;
  sourceId?: string;
  reason?: string;
}

export interface AdvancedChatService {
  registerTool(tool: ChatToolDefinition): () => void;
  tools(): ChatToolDefinition[];
  registeredTools(): ChatToolDefinition[];
  setToolEnabled(name: string, enabled: boolean): void;
  /**
   * Dynamically mount tools (existing registered tool names or newly created
   * ephemeral `ChatToolDefinition` instances) into a session/run and emit a
   * `tools.mount` Operation. Takes effect immediately on the next LLM round.
   */
  mountTools(
    target: ToolMountTarget,
    tools: Array<string | ChatToolDefinition>,
    options?: ToolMountOptions,
  ): Promise<string[]>;
  /**
   * Dynamically unmount tools from a session/run and emit a `tools.unmount`
   * Operation. Takes effect immediately on the next LLM round.
   */
  unmountTools(
    target: ToolMountTarget,
    names: string[],
    options?: ToolMountOptions,
  ): Promise<string[]>;
  /** Resolve the live effective tool list for a session. */
  sessionTools(sessionId?: string): ChatToolDefinition[];
  registerContextProvider(provider: ChatContextProvider): () => void;
  /** Register a decoupled operation type so plugins can define custom operations. */
  registerOperation<TInput = unknown, TOutput = unknown>(
    definition: OperationTypeDefinition<TInput, TOutput>,
  ): () => void;
  /**
   * Dispatch an operation into an active run (or latest active run of a session)
   * from an external source or plugin. Queues model feedback for the next round
   * when applicable and streams the operation snapshot to the client immediately.
   */
  dispatchOperation(
    target: { runId?: string; sessionId?: string },
    opOrIntent: Operation | OperationIntent,
  ): Promise<OperationSnapshot | undefined>;
  createConnector(
    userId: number,
    name: string,
    remark: string,
  ): Promise<{ device: HarnessConnectorDevice; token: string }>;
  listConnectors(userId: number): Promise<HarnessConnectorDevice[]>;
  listAgents(userId: number): Promise<HarnessAgent[]>;
  /** Creates the agent that always exists, if this user does not have it yet. */
  ensureDefaultAgent(userId: number): Promise<HarnessAgent | undefined>;
  createAgent(userId: number, input: AgentInput): Promise<HarnessAgent>;
  updateAgent(
    userId: number,
    id: string,
    input: AgentInput,
  ): Promise<HarnessAgent | undefined>;
  /**
   * Puts generated bytes in the user's file library: the same storage and the
   * same row an upload produces, so a picture a plugin generated is an ordinary
   * library file afterwards.
   */
  saveGeneratedFile(
    userId: number,
    input: { name: string; mimeType: string; data: Buffer; source?: string; sourceKey?: string },
  ): Promise<Record<string, unknown>>;
  /** Whether this agent is the default one, which cannot be removed. */
  agentIsDefault(userId: number, id: string): Promise<boolean>;
  deleteAgent(userId: number, id: string): Promise<void>;
  listSessions(userId: number): Promise<HarnessSession[]>;
  /** Persists the user's manual order for the sessions in `ids`. */
  reorderSessions(userId: number, ids: string[]): Promise<boolean>;
  createSession(userId: number, input: SessionInput): Promise<HarnessSession>;
  getSession(
    userId: number,
    sessionId: string,
  ): Promise<Record<string, unknown> | undefined>;
  updateSession(
    userId: number,
    sessionId: string,
    input: Partial<SessionInput> & { folderId?: string },
  ): Promise<Record<string, unknown> | undefined>;
  /**
   * The frontend owns a session's id: it creates the session locally and
   * persists it with a PUT. That PUT has to create the row, or the first message
   * of every new chat fails with "session not found".
   */
  saveSessionSnapshot(
    userId: number,
    sessionId: string,
    input: SessionSnapshotInput,
  ): Promise<Record<string, unknown> | undefined>;
  deleteSession(userId: number, sessionId: string): Promise<boolean>;
  /** Deletes every message and run in a session but keeps the session itself. */
  clearSessionMessages(userId: number, sessionId: string): Promise<boolean>;
  getRun(
    userId: number,
    runId: string,
  ): Promise<Record<string, unknown> | undefined>;
  stopRun(
    userId: number,
    runId: string,
  ): Promise<Record<string, unknown> | undefined>;
  listRunEvents(
    userId: number,
    runId: string,
    after: number,
  ): Promise<Record<string, unknown>[]>;
  listSessionTasks(
    userId: number,
    sessionId: string,
  ): Promise<Record<string, unknown>[]>;
  listSessionFolders(userId: number): Promise<Record<string, unknown>[]>;
  createSessionFolder(
    userId: number,
    name: string,
  ): Promise<AdvancedChatSessionFolder>;
  getUserSettings(userId: number): Promise<Record<string, unknown>>;
  updateUserSettings(
    userId: number,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  listPendingConnectorTasks(
    userId: number,
    runId: string,
  ): Promise<Record<string, unknown>[]>;
  createConnectorTask(
    userId: number,
    deviceId: string,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<ModelTypes.HarnessConnectorTask>;
  listScheduledTasks(
    userId: number,
  ): Promise<ModelTypes.AdvancedChatScheduledTask[]>;
  createScheduledTask(
    userId: number,
    input: ScheduledTaskInput,
  ): Promise<ModelTypes.AdvancedChatScheduledTask>;
  authenticateConnector(
    token: string,
  ): Promise<HarnessConnectorDevice | undefined>;
  heartbeatConnector(
    token: string,
    input: ConnectorRegistration,
  ): Promise<HarnessConnectorDevice | undefined>;
  nextConnectorTask(
    token: string,
  ): Promise<ModelTypes.HarnessConnectorTask | undefined>;
  completeConnectorTask(
    token: string,
    taskId: string,
    success: boolean,
    result: string,
    errorMessage: string,
  ): Promise<boolean>;
  complete(
    userId: number,
    input: ChatInput,
    hooks?: ChatCompletionHooks,
  ): Promise<ChatResult>;
  compactSession(
    userId: number,
    sessionId: string,
    options?: { model?: string; instruction?: string; summary?: string },
  ): Promise<{
    success: boolean;
    run_id: string;
    message: ModelTypes.HarnessMessage;
    operations: ConversationOperation[];
    summary: string;
    replaced_message_count: number;
    previous_estimated_tokens: number;
    new_estimated_tokens: number;
    saved_tokens: number;
  }>;
}
export interface ChatToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /**
   * When true, the tool is registered globally as a lazy template and is NOT
   * advertised to models until dynamically mounted into a session via
   * `mountTools(...)`.
   */
  deferred?: boolean;
  execute?(
    input: unknown,
    context: {
      userId: number;
      sessionId?: string;
      runId?: string;
      toolCallId?: string;
      agentId?: string;
      /** Selections the run resolved, so tools can scope themselves to them. */
      skillIds?: string[];
      knowledgeBaseIds?: string[];
      mcpServerIds?: string[];
      mode?: string;
      disabledToolGroups?: string[];
      /**
       * Which machine and folder the session works in, and how strictly its
       * commands are gated. Tools that reach out to a device need all three:
       * without the workspace a relative path lands in the server's own working
       * directory, and without the mode nothing can tell whether an action has
       * to be approved first.
       */
      connectorDeviceId?: string;
      connectorWorkspacePath?: string;
      workspaceId?: string;
      connectorWindowsShell?: "cmd" | "pwsh";
      connectorApprovalMode?: string;
      connectorAutoApprove?: boolean;
    },
  ): Promise<unknown>;
}
/**
 * A run that ended on its own, as published on the `advanced-chat.run-completed`
 * event.
 *
 * A plugin that wants the conversation to carry on — a goal that is not finished
 * yet, an approved plan waiting to be executed — listens for this and starts the
 * next run itself. A cancelled run never reaches it: stopping is the user's
 * decision, and answering a stop with another request would overrule it.
 */
export interface ChatRunCompletion {
  userId: number;
  sessionId: string;
  runId: string;
  mode: string;
  finishReason: string;
  /** The assistant text the run ended with. */
  content: string;
  /**
   * The user message that started the run. A listener that continues the
   * conversation can recognize its own follow-up by it.
   */
  userMessage: string;
  /** The run ended asking the user something, so it is not a turn to continue. */
  awaitingUser: boolean;
}

export interface ChatContextProvider {
  id: string;
  provide(input: {
    userId: number;
    sessionId?: string;
    agentId?: string;
    skillIds?: string[];
    knowledgeBaseIds?: string[];
    mcpServerIds?: string[];
    mode?: string;
  }): Promise<string | undefined> | string | undefined;
}

export interface ChatInput {
  sessionId?: string;
  /** Defaults to visible when this completion creates its session. */
  visible?: boolean;
  title?: string;
  model: string;
  /** New messages for this turn only. Persisted session history is loaded by the service. */
  messages: Array<{
    role: string;
    content: string;
    display_content?: string;
    records?: unknown[];
    tool_calls?: unknown[];
    tool_call_id?: string;
  }>;
  userChannelId?: number;
  stream?: boolean;
  /** Keeps tool progress live even when the model response itself is non-streaming. */
  progressStream?: boolean;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
  disabledToolGroups?: string[];
  /**
   * A bare utility call (title generation): no tools, no system prompt and no
   * skill/memory/MCP context, so the model answers one self-contained question.
   * `disabledToolGroups` cannot stand in for this: it only knows the groups in
   * `tool-groups.ts` and leaves ungrouped tools (`report_generated_file`,
   * `query_sub_agent_status`, …) in the payload.
   */
  noTools?: boolean;
  mode?: string;
  agentId?: string;
  agentGroupId?: string;
  skillIds?: string[];
  knowledgeBaseIds?: string[];
  mcpServerIds?: string[];
  connectorDeviceId?: string;
  connectorWorkspacePath?: string;
  workspaceId?: string;
  connectorAutoApprove?: boolean;
  connectorWindowsShell?: "cmd" | "pwsh";
  connectorApprovalMode?: string;
  connectorCommandPrefixes?: string[];
  autoCompressContext?: boolean;
}

export interface ChatResult {
  sessionId: string;
  runId: string;
  message: {
    id: string;
    role: string;
    content: string;
    tool_calls?: unknown[];
  };
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Set when the run was stopped or the caller went away mid-flight. */
  cancelled?: boolean;
}

export interface ChatCompletionHooks {
  /** Aborted when the caller (or the browser) goes away. */
  signal?: AbortSignal;
  /** Receives the events of the `text/event-stream` contract, in order. */
  onEvent?: (event: ChatStreamEvent) => void;
}

/**
 * A request the caller got wrong, as opposed to an upstream that failed.
 *
 * The route used to guess the status from the message text, which misfiled a
 * real upstream failure: `Invalid URL (POST /v1/v1/chat/completions)` matched
 * `/invalid/` and the browser was told "400 Bad Request" for what was actually a
 * channel misconfiguration.
 */
export class ChatInputError extends Error {}

/**
 * Joins a channel's base URL with an upstream path.
 *
 * Channels are configured either as a bare host (`https://api.deepseek.com`) or
 * with the API version already in the base (`https://api.deepseek.com/v1`), and
 * appending blindly turned the second shape into `/v1/v1/chat/completions`,
 * which the upstream answered with `Invalid URL (POST /v1/v1/chat/completions)`.
 * A version the base already carries is not repeated.
 */
export function upstreamURL(baseURL: unknown, urlPath: unknown): string {
  const base = String(baseURL ?? "")
    .trim()
    .replace(/\/+$/, "");
  const suffix = String(urlPath ?? "").trim();
  const version = suffix.match(/^\/(v\d+)\//)?.[1];
  if (version && new RegExp(`/${version}$`).test(base))
    return `${base}${suffix.slice(version.length + 1)}`;
  return `${base}${suffix}`;
}

/**
 * Whether a finished run is waiting for the user: a tool that needs approval, or
 * a question. A run that ends this way is not unfinished work, so anything that
 * would continue the conversation has to stay quiet until the user answers.
 */
export function runAwaitsUser(
  calls: Array<{ name?: string; status?: string; result?: string }>,
): boolean {
  return calls.some((call) => {
    if (call.status === "approval_required") return true;
    if (call.status !== "ok") return false;
    if (call.name === "ask_user") return true;
    try {
      return JSON.parse(call.result || "null")?.status === "pending_approval";
    } catch {
      return false;
    }
  });
}

export interface AgentInput {
  name: string;
  prompt: string;
  defaultModel: string;
  userChannelId?: number;
  stream: boolean;
  skillIds?: string[];
  mcpServerIds?: string[];
}

export interface SessionInput {
  /** Hidden sessions keep internal agent work out of the user conversation list. */
  visible?: boolean;
  /** Archived sessions stay readable but are hidden from the default list. */
  archived?: boolean;
  agentId?: string;
  title?: string;
  modelName?: string;
  userChannelId?: number;
  workspaceId?: string;
}

/**
 * A whole session as the frontend owns it. The client generates the id and
 * persists everything it knows with one PUT, which is why every field is
 * optional: what it omits is meant to fall back to a default.
 */
export interface SessionSnapshotInput {
  /** Defaults to visible; internal callers may create an invisible session. */
  visible?: boolean;
  title?: string;
  runMode?: string;
  agentId?: string;
  agentGroupId?: string;
  skillIds?: unknown[];
  mcpServerIds?: unknown[];
  knowledgeBaseIds?: unknown[];
  connectorDeviceId?: string;
  connectorWorkspacePath?: string;
  workspaceId?: string;
  connectorAutoApprove?: boolean;
  connectorWindowsShell?: "cmd" | "pwsh";
  connectorApprovalMode?: string;
  connectorCommandPrefixes?: unknown[];
  modelName?: string;
  userChannelId?: number;
  maxTokens?: number;
  temperature?: number | null;
  reasoningEffort?: string;
  autoCompressContext?: boolean;
  disabledToolGroups?: unknown[];
}

export interface ScheduledTaskInput {
  name: string;
  description: string;
  agentId: string;
  scheduleType: string;
  message: string;
  modelName: string;
  userChannelId?: number;
  intervalSeconds?: number;
  runAt?: string;
}

export interface ConnectorRegistration {
  name?: string;
  hostname?: string;
  os?: string;
  arch?: string;
  version?: string;
  mode?: string;
  kind?: string;
  desktopInstanceId?: string;
}

export const config: Schema<AdvancedChatConfig> = Schema.object({
  connectorOnlineWindowSeconds: Schema.string(
    "Connector online window seconds",
  ).key("advanced-chat.config.connectorOnlineWindowSeconds").default("60"),
  retryAttempts: Schema.number("Chat retry attempts").key("advanced-chat.config.retryAttempts").default(5),
  maxToolRounds: Schema.number("Chat tool rounds per turn").key("advanced-chat.config.maxToolRounds").default(20),
  maxAssistantToolRounds: Schema.number("Assistant tool rounds per turn").key("advanced-chat.config.maxAssistantToolRounds").default(50),
  assistantRetryAttempts: Schema.number("Assistant retry attempts").key("advanced-chat.config.assistantRetryAttempts").default(10),
  retryDelayMs: Schema.number("Chat retry delay milliseconds").key("advanced-chat.config.retryDelayMs").default(500),
  retryMaxDelayMs: Schema.number(
    "Chat retry maximum delay milliseconds",
  ).key("advanced-chat.config.retryMaxDelayMs").default(30000),
  requestTimeoutMs: Schema.number("Chat request timeout milliseconds").key("advanced-chat.config.requestTimeoutMs").default(
    120000,
  ),
});

declare module "yumeri" {
  interface Components {
    "advanced-chat": AdvancedChatService;
  }
}

function newID(prefix: string) {
  return `${prefix}-${randomBytes(16).toString("hex")}`;
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function decodeList(value: unknown) {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function decodeObject(value: unknown) {
  try {
    return JSON.parse(String(value || "{}"));
  } catch {
    return {};
  }
}

/**
 * Selections reach a run from three places: the request, the session the run
 * belongs to, and the agent that session pins. The request wins, then the
 * session, and the agent only fills a gap the session never set — so clearing a
 * selection in the UI really clears it instead of falling back to the agent.
 */
function resolveList(
  fromRequest: string[] | undefined,
  fromSession: unknown,
  fromAgent: unknown,
) {
  if (Array.isArray(fromRequest)) return fromRequest.map(String);
  const session = decodeList(fromSession).map(String);
  if (session.length) return session;
  return decodeList(fromAgent).map(String);
}

/**
 * Runs currently executing in this process, so a stop request can abort the
 * upstream call instead of only marking the row. A run executes inside the HTTP
 * handler that started it, which is what makes this registry necessary.
 */
const inFlightRuns = new Map<string, AbortController>();

export async function apply(ctx: Context, pluginConfig: AdvancedChatConfig) {
  ctx.i18n({ "advanced-chat": { config: {
    connectorOnlineWindowSeconds: { zh: "连接器在线窗口（秒）", en: "Connector online window seconds", ja: "コネクターオンライン時間（秒）" },
    retryAttempts: { zh: "聊天重试次数", en: "Chat retry attempts", ja: "チャット再試行回数" },
    maxToolRounds: { zh: "每轮工具调用上限", en: "Tool rounds per turn", ja: "1ターンのツール回数上限" },
    maxAssistantToolRounds: { zh: "助手工具调用上限", en: "Assistant tool rounds per turn", ja: "アシスタントのツール回数上限" },
    assistantRetryAttempts: { zh: "助手重试次数", en: "Assistant retry attempts", ja: "アシスタント再試行回数" },
    retryDelayMs: { zh: "聊天重试延迟（毫秒）", en: "Chat retry delay milliseconds", ja: "チャット再試行遅延（ミリ秒）" },
    retryMaxDelayMs: { zh: "聊天最大重试延迟（毫秒）", en: "Chat retry maximum delay milliseconds", ja: "チャット最大再試行遅延（ミリ秒）" },
    requestTimeoutMs: { zh: "请求超时（毫秒）", en: "Request timeout milliseconds", ja: "リクエストタイムアウト（ミリ秒）" },
  } } });
  const dashboard = ctx.component.dashboard;
  const packageRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  ctx.i18n({
    advancedChat: {
      settings: { zh: "聊天设置", en: "Chat settings", ja: "チャット設定" },
      assistant: { zh: "AI 助手", en: "AI assistant", ja: "AIアシスタント" },
      credentials: { zh: "凭据管理", en: "Credentials", ja: "資格情報" },
      settingsGroup: { zh: "聊天", en: "Chat", ja: "チャット" },
    },
  });
  dashboard.addEntry({
    dev: path.resolve(packageRoot, "frontend/index.tsx"),
    prod: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "frontend/advanced-chat.js"),
    plugin: "advanced-chat",
  });
  const tools: ChatToolDefinition[] = [];
  const disabledTools = new Set<string>();
  const contextProviders: ChatContextProvider[] = [];
  const db = ctx.component.database;
  await ensureTables(db);
  const sendMessage = registerChatMessages(ctx);
  const liveToolUpdates = new Map<string, (task: { id: string }, payload: Record<string, unknown>, status: string) => Promise<void>>();
  const liveOperationDispatchers = new Map<string, { sessionId: string; dispatch: (opOrIntent: Operation | OperationIntent) => Promise<OperationSnapshot> }>();
  ctx.on("connector.approval-required", async (task: { id: string; user_id: number; run_id: string; device_id: string; action: string; workspace_path?: string; payload?: unknown }) => {
    if (!task.run_id) return;
    const run = await db.selectOne("advanced_chat_runs", { id: task.run_id, user_id: task.user_id });
    if (!run) return;
    let payload: Record<string, unknown> = {};
    if (typeof task.payload === "string") {
      try {
        const parsed = JSON.parse(task.payload);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
      } catch { /* malformed payload */ }
    } else if (task.payload && typeof task.payload === "object") {
      payload = task.payload as Record<string, unknown>;
    }
    const command = typeof payload.command === "string" ? payload.command : "";
    await liveToolUpdates.get(task.run_id)?.(task, payload, "approval_required");
    await sendMessage({
      userId: task.user_id,
      type: "approval",
      key: task.id,
      subtitle: [task.action, command, task.workspace_path].filter(Boolean).join(" · "),
      href: `/chat/session/${encodeURIComponent(String(run.session_id))}`,
    });
  });
  ctx.on("connector.task-decided", async (task: { id: string; run_id: string; payload?: unknown; status: string }) => {
    let payload: Record<string, unknown> = {};
    try { payload = typeof task.payload === "string" ? JSON.parse(task.payload) : (task.payload || {}) as Record<string, unknown>; } catch { /* keep empty */ }
    await liveToolUpdates.get(task.run_id)?.(task, payload, task.status === "rejected" ? "error" : "running");
  });
  registerChatFileRoutes(
    ctx,
    db,
    ctx.component.file as import("@velocelab/file").FileService,
  );
  const adapters = ctx.component.adapters as
    import("@velocelab/adapters").AdapterRegistry | undefined;
  registerStudioTools(db, (tool) => {
    tools.push(tool);
    return () => {
      const index = tools.indexOf(tool);
      if (index >= 0) tools.splice(index, 1);
    };
  });
  registerAskUserTool((tool) => {
    tools.push(tool);
    return () => {
      const index = tools.indexOf(tool);
      if (index >= 0) tools.splice(index, 1);
    };
  });
  registerSessionTaskTools(db, (tool) => {
    tools.push(tool);
    return () => {
      const index = tools.indexOf(tool);
      if (index >= 0) tools.splice(index, 1);
    };
  });
  registerRunTools(db, (tool) => {
    tools.push(tool);
    return () => {
      const index = tools.indexOf(tool);
      if (index >= 0) tools.splice(index, 1);
    };
  });
  contextProviders.push({
    id: "session-tasks",
    provide: ({ sessionId }) =>
      sessionId
        ? "For work requiring three or more distinct steps, call tasks_plan first. Keep one task in_progress at a time, then mark it completed or skipped with tasks_update."
        : undefined,
  });
  contextProviders.push({
    id: "ask-user",
    provide: ({ sessionId }) =>
      sessionId
        ? "When the request is ambiguous or requires a user decision, call ask_user with one clear question and preset options. After calling it, end the turn and wait for the user's next message."
        : undefined,
  });
  // The one agent that always exists. Its identity is the reserved `stable_id`
  // the Go implementation used, which the agents page already relies on, rather
  // than a new flag: renaming the agent must not be able to orphan the rule.
  const DEFAULT_AGENT_ID = "default";
  const DEFAULT_AGENT_NAME = "Default";
  /**
   * An agent is identified by `stable_id`, but rows written before that column
   * existed only have `id`, so both are matched.
   */
  const agentByID = async (userId: number, id: string) =>
    db.selectOne("advanced_chat_agents", {
      user_id: userId,
      $or: [{ stable_id: id }, { id }],
    });
  interface SessionToolMountState {
    dynamic: Map<string, ChatToolDefinition>;
    mounted: Set<string>;
    unmounted: Set<string>;
  }
  const sessionToolMounts = new Map<string, SessionToolMountState>();
  const getSessionMountState = (sessionId: string): SessionToolMountState => {
    let state = sessionToolMounts.get(sessionId);
    if (!state) {
      state = { dynamic: new Map(), mounted: new Set(), unmounted: new Set() };
      sessionToolMounts.set(sessionId, state);
    }
    return state;
  };
  const resolveMountSessionId = (target: ToolMountTarget): string => {
    if (target.sessionId?.trim()) return target.sessionId.trim();
    if (target.runId?.trim()) return liveOperationDispatchers.get(target.runId.trim())?.sessionId ?? "";
    return "";
  };
  const persistSessionOperation = async (
    sessionId: string,
    op: { type: string; source: string; sourceId?: string; title: string; input: Record<string, unknown>; output: Record<string, unknown> },
  ) => {
    const row = (await db.selectOne("advanced_chat_sessions", { id: sessionId })) as ModelTypes.HarnessSession | undefined;
    if (!row) return;
    const now = new Date().toISOString();
    const operation: ConversationOperation = {
      id: newID("op"),
      type: op.type,
      source: op.source,
      sourceId: op.sourceId,
      round: 1,
      status: "completed",
      title: op.title,
      input: op.input,
      output: op.output,
      createdAt: now,
      updatedAt: now,
    };
    const prior = (await db.select("advanced_chat_messages", {
      session_id: sessionId,
      user_id: row.user_id,
    })) as Array<{ sort_order?: number }>;
    const nextOrder = prior.reduce((max, item) => Math.max(max, Number(item.sort_order ?? 0) + 1), 0);
    const records = [{ id: newID("rec"), kind: "operation", round: 1, operation }];
    await db.create("advanced_chat_messages", {
      id: newID("acm"),
      session_id: sessionId,
      user_id: row.user_id,
      role: "assistant",
      content: "",
      content_parts: "[]",
      records: JSON.stringify(records),
      tool_calls: "[]",
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      sort_order: nextOrder,
      created_at: now,
      updated_at: now,
    }).catch(() => undefined);
    await db.update("advanced_chat_sessions", { id: sessionId, user_id: row.user_id }, { updated_at: now }).catch(() => undefined);
  };

  const service: AdvancedChatService = {
    registerTool(tool) {
      tools.push(tool);
      return () => {
        const i = tools.indexOf(tool);
        if (i >= 0) tools.splice(i, 1);
      };
    },
    tools: () => uniqueToolsByName(tools).filter((tool) => !tool.deferred && !disabledTools.has(tool.name)),
    registeredTools: () => uniqueToolsByName(tools),
    setToolEnabled(name, enabled) {
      const trimmed = String(name ?? "").trim();
      if (!trimmed) return;
      if (enabled) disabledTools.delete(trimmed);
      else disabledTools.add(trimmed);
    },
    sessionTools(sessionId) {
      const allRegistered = uniqueToolsByName(tools).filter((tool) => !disabledTools.has(tool.name));
      const mountState = sessionId ? sessionToolMounts.get(sessionId) : undefined;
      if (!mountState) {
        return allRegistered.filter((tool) => !tool.deferred);
      }
      const byName = new Map<string, ChatToolDefinition>();
      for (const tool of allRegistered) {
        if (mountState.unmounted.has(tool.name)) continue;
        if (tool.deferred && !mountState.mounted.has(tool.name)) continue;
        byName.set(tool.name, tool);
      }
      for (const [name, dyn] of mountState.dynamic) {
        if (!mountState.unmounted.has(name)) {
          byName.set(name, dyn);
        }
      }
      return [...byName.values()];
    },
    async mountTools(target, items, options = {}) {
      const sessionId = resolveMountSessionId(target);
      if (!sessionId || !items.length) return [];
      const mountState = getSessionMountState(sessionId);
      const mounted: string[] = [];
      const dynamicCreated: string[] = [];
      for (const item of items) {
        if (typeof item === "string") {
          const name = item.trim();
          if (!name) continue;
          mountState.unmounted.delete(name);
          mountState.mounted.add(name);
          mounted.push(name);
        } else if (item && typeof item === "object" && item.name) {
          const name = String(item.name).trim();
          if (!name) continue;
          mountState.unmounted.delete(name);
          mountState.mounted.add(name);
          mountState.dynamic.set(name, { ...item, name });
          mounted.push(name);
          dynamicCreated.push(name);
        }
      }
      if (!mounted.length) return [];
      const uniqueMounted = [...new Set(mounted)];
      const activeCount = service.sessionTools(sessionId).length;
      const opPayload = {
        type: "tools.mount",
        source: options.source || "plugin",
        sourceId: options.sourceId || "tools",
        title: `${uniqueMounted.length} tools`,
        input: {
          tools: uniqueMounted,
          ...(dynamicCreated.length ? { dynamic_tools: [...new Set(dynamicCreated)] } : {}),
          ...(options.reason ? { reason: options.reason } : {}),
        },
        output: {
          mounted: uniqueMounted,
          active_count: activeCount,
        },
      };
      const dispatched = await service.dispatchOperation(target, {
        type: opPayload.type,
        source: opPayload.source,
        sourceId: opPayload.sourceId,
        title: opPayload.title,
        input: { ...opPayload.input, ...opPayload.output },
      });
      if (!dispatched) {
        await persistSessionOperation(sessionId, opPayload);
      }
      return uniqueMounted;
    },
    async unmountTools(target, names, options = {}) {
      const sessionId = resolveMountSessionId(target);
      if (!sessionId || !names.length) return [];
      const mountState = getSessionMountState(sessionId);
      const unmounted: string[] = [];
      for (const raw of names) {
        const name = String(raw ?? "").trim();
        if (!name) continue;
        mountState.dynamic.delete(name);
        mountState.mounted.delete(name);
        mountState.unmounted.add(name);
        unmounted.push(name);
      }
      if (!unmounted.length) return [];
      const uniqueUnmounted = [...new Set(unmounted)];
      const activeCount = service.sessionTools(sessionId).length;
      const opPayload = {
        type: "tools.unmount",
        source: options.source || "plugin",
        sourceId: options.sourceId || "tools",
        title: `${uniqueUnmounted.length} tools`,
        input: {
          tools: uniqueUnmounted,
          ...(options.reason ? { reason: options.reason } : {}),
        },
        output: {
          unmounted: uniqueUnmounted,
          active_count: activeCount,
        },
      };
      const dispatched = await service.dispatchOperation(target, {
        type: opPayload.type,
        source: opPayload.source,
        sourceId: opPayload.sourceId,
        title: opPayload.title,
        input: { ...opPayload.input, ...opPayload.output },
      });
      if (!dispatched) {
        await persistSessionOperation(sessionId, opPayload);
      }
      return uniqueUnmounted;
    },
    async saveGeneratedFile(userId, input) {
      const row = await storeChatFile(
        db,
        ctx.component.file as import("@velocelab/file").FileService,
        userId,
        input,
      );
      return fileResponse(row) as unknown as Record<string, unknown>;
    },
    registerContextProvider(provider) {
      contextProviders.push(provider);
      return () => {
        const i = contextProviders.indexOf(provider);
        if (i >= 0) contextProviders.splice(i, 1);
      };
    },
    registerOperation(definition) {
      const runtime = ctx.component["agent-runtime"] as AgentRuntimeService;
      return runtime.registerOperation(definition);
    },
    async dispatchOperation(target, opOrIntent) {
      const entry = target.runId
        ? liveOperationDispatchers.get(target.runId)
        : target.sessionId
          ? [...liveOperationDispatchers.values()].find((item) => item.sessionId === target.sessionId)
          : undefined;
      if (!entry) return undefined;
      return entry.dispatch(opOrIntent);
    },
    async createConnector(userId, name, remark) {
      if (!adapters) throw Error("upstream adapters are not enabled");
      const trimmedName = name.trim();
      if (userId === undefined || !trimmedName) throw Error("connector name is required");
      const token = randomBytes(32).toString("base64url");
      const now = new Date().toISOString();
      const device = await db.create("advanced_chat_connector_devices", {
        id: newID("acd"),
        user_id: userId,
        token_hash: hashToken(token),
        name: trimmedName.slice(0, 120),
        remark: remark.trim().slice(0, 200),
        hostname: "",
        os: "",
        arch: "",
        version: "",
        kind: "cli",
        desktop_instance_id: "",
        mode: "platform",
        status: "offline",
        last_seen_at: null,
        created_at: now,
        updated_at: now,
      });
      return { device, token };
    },
    async listConnectors(userId) {
      const devices = await db.select("advanced_chat_connector_devices", {
        user_id: userId,
      });
      return devices.sort((left, right) =>
        right.updated_at.localeCompare(left.updated_at),
      );
    },
    async listAgents(userId) {
      const agents = await db.select("advanced_chat_agents", {
        user_id: userId,
      });
      return agents.sort((left, right) => {
        // The default agent leads the list: it is what a chat starts from when
        // nothing else has been chosen.
        const leftDefault = String(left.stable_id ?? "") === DEFAULT_AGENT_ID;
        const rightDefault = String(right.stable_id ?? "") === DEFAULT_AGENT_ID;
        if (leftDefault !== rightDefault) return leftDefault ? -1 : 1;
        return left.name.localeCompare(right.name);
      });
    },
    /**
     * The agent that always exists. Without it a user who has never created one
     * has nothing to chat with, and deleting the last agent leaves them there.
     * Created on first use, then kept — the same shape the Go implementation
     * gave it, so a database carried over from it keeps working.
     */
    async ensureDefaultAgent(userId) {
      if (userId === undefined) return undefined;
      const existing = await db.selectOne("advanced_chat_agents", {
        user_id: userId,
        stable_id: DEFAULT_AGENT_ID,
      });
      if (existing) return existing;
      // An agent the user happens to have named after the default is adopted
      // rather than colliding with the unique (user_id, name) index.
      const named = await db.selectOne("advanced_chat_agents", {
        user_id: userId,
        name: DEFAULT_AGENT_NAME,
      });
      const now = new Date().toISOString();
      if (named) {
        await db.update(
          "advanced_chat_agents",
          { id: named.id, user_id: userId },
          { stable_id: DEFAULT_AGENT_ID, updated_at: now },
        );
        return db.selectOne("advanced_chat_agents", {
          id: named.id,
          user_id: userId,
        });
      }
      return db.create("advanced_chat_agents", {
        id: newID("aca"),
        user_id: userId,
        stable_id: DEFAULT_AGENT_ID,
        name: DEFAULT_AGENT_NAME,
        // Empty on purpose, as it was before: the model comes from the composer,
        // and an empty prompt means no system message. Editing it changes a run
        // like any other agent.
        prompt: "",
        default_model: "",
        user_channel_id: null,
        // Streaming on by default: the default agent is what a chat starts
        // from, and a non-streamed reply waits for the whole response before
        // showing anything. Turning it off stays a per-agent choice.
        stream: true,
        skill_ids: "[]",
        mcp_server_ids: "[]",
        knowledge_base_ids: "[]",
        preset_messages: "[]",
        created_at: now,
        updated_at: now,
      });
    },
    async createAgent(userId, input) {
      const name = input.name.trim();
      if (userId === undefined || !name) throw Error("agent name is required");
      const now = new Date().toISOString();
      // `id` is a NOT NULL primary column in the existing schema and the API
      // identifies agents by `stable_id`, so both carry the same value.
      const id = newID("aca");
      return db.create("advanced_chat_agents", {
        id,
        user_id: userId,
        stable_id: id,
        name: name.slice(0, 100),
        prompt: input.prompt.trim(),
        default_model: input.defaultModel.trim(),
        user_channel_id: input.userChannelId || null,
        // Omitted means on: a newly created agent streams unless the caller
        // explicitly asks for a buffered reply.
        stream: input.stream !== false,
        skill_ids: JSON.stringify(input.skillIds ?? []),
        mcp_server_ids: JSON.stringify(input.mcpServerIds ?? []),
        knowledge_base_ids: "[]",
        preset_messages: "[]",
        created_at: now,
        updated_at: now,
      });
    },
    async updateAgent(userId, id, input) {
      const existing: any = await agentByID(userId, id);
      if (!existing) return undefined;
      const name = input.name.trim();
      if (!name) throw Error("agent name is required");
      await db.update(
        "advanced_chat_agents",
        { id: existing.id, user_id: userId },
        {
          name: name.slice(0, 100),
          prompt: input.prompt.trim(),
          default_model: input.defaultModel.trim(),
          user_channel_id: input.userChannelId || null,
          stream: input.stream,
          skill_ids: JSON.stringify(input.skillIds ?? []),
          mcp_server_ids: JSON.stringify(input.mcpServerIds ?? []),
          updated_at: new Date().toISOString(),
        },
      );
      return db.selectOne("advanced_chat_agents", {
        id: existing.id,
        user_id: userId,
      });
    },
    async deleteAgent(userId, id) {
      const existing: any = await agentByID(userId, id);
      if (!existing) return;
      await db.remove("advanced_chat_agents", {
        user_id: userId,
        $or: [{ stable_id: id }, { id }],
      });
    },
    async agentIsDefault(userId, id) {
      const existing: any = await agentByID(userId, id);
      return (
        String(existing?.stable_id ?? "") === DEFAULT_AGENT_ID ||
        String(existing?.id ?? "") === DEFAULT_AGENT_ID
      );
    },
    async listSessions(userId) {
      const sessions = await db.select("advanced_chat_sessions", {
        user_id: userId,
      });
      const hydrated = await Promise.all(
        sessions.filter((session: any) => session.visible !== false && session.visible !== 0).map(async (session) => service.getSession(userId, session.id)),
      );
      return hydrated.filter(Boolean) as unknown as HarnessSession[];
    },
    async reorderSessions(userId, ids) {
      const ordered = [...new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean))].slice(0, 2000);
      for (let index = 0; index < ordered.length; index += 1) {
        await db.update(
          "advanced_chat_sessions",
          { id: ordered[index], user_id: userId },
          { sort_order: index },
        );
      }
      return true;
    },
    async createSession(userId, input) {
      const now = new Date().toISOString();
      return db.create("advanced_chat_sessions", {
        id: newID("acs"),
        user_id: userId,
        folder_id: "",
        workspace_id: String(input.workspaceId ?? ""),
        visible: input.visible !== false,
        archived: input.archived === true,
        sort_order: Date.now(),
         title: input.title?.trim() ?? "",
        run_mode: "assistant",
        agent_id: input.agentId ?? "",
        agent_group_id: "",
        skill_ids: "[]",
        mcp_server_ids: "[]",
        knowledge_base_ids: "[]",
        connector_device_id: "",
        connector_workspace_path: "",
        connector_auto_approve: false,
        connector_windows_shell: "cmd",
        connector_approval_mode: "sandbox",
        connector_command_prefixes: "[]",
        model_name: input.modelName?.trim() ?? "",
        user_channel_id: input.userChannelId || null,
        max_tokens: 0,
        temperature: null,
        reasoning_effort: "",
        auto_compress_context: true,
        disabled_tool_groups: "[]",
        created_at: now,
        updated_at: now,
      });
    },
    async getSession(userId, sessionId) {
      const session = await db.selectOne("advanced_chat_sessions", {
        id: sessionId,
        user_id: userId,
      });
      if (!session) return undefined;
      const messages = await db.select("advanced_chat_messages", {
        session_id: sessionId,
        user_id: userId,
      });
      const runs = await db.select("advanced_chat_runs", {
        session_id: sessionId,
        user_id: userId,
      });
      const latestRun = runs.sort((left, right) =>
        right.created_at.localeCompare(left.created_at),
      )[0];
      return {
        ...session,
        // SQLite stores booleans as 0/1 and the panel compares them with
        // `=== true` / `!== false`; normalise here so a column cannot decide
        // whether archiving looks like it worked.
        visible: Boolean(session.visible),
        archived: Boolean(session.archived),
        connector_auto_approve: Boolean(session.connector_auto_approve),
        auto_compress_context: Boolean(session.auto_compress_context),
        skill_ids: decodeList(session.skill_ids),
        mcp_server_ids: decodeList(session.mcp_server_ids),
        knowledge_base_ids: decodeList(session.knowledge_base_ids),
        connector_command_prefixes: decodeList(
          session.connector_command_prefixes,
        ),
        disabled_tool_groups: decodeList(session.disabled_tool_groups),
        messages: messages
          .sort((left, right) => left.sort_order - right.sort_order)
          .map((message) => ({
            ...message,
            content_parts: decodeList(message.content_parts),
            tool_calls: decodeList(message.tool_calls),
            records: readConversationRecords(message.records).length
              ? readConversationRecords(message.records)
              : message.role === "user"
                ? conversationRecords([{ round: 1, content: String(message.content ?? "") }], [])
                : conversationRecords(decodeList(message.content_parts) as Array<{ round?: number; content: string }>, decodeList(message.tool_calls) as ConversationToolCall[]),
          })),
        latest_run: latestRun
          ? {
              ...latestRun,
              tool_call_details: decodeList(latestRun.tool_call_details),
            }
          : undefined,
      };
    },
    async updateSession(userId, sessionId, input) {
      const existing = await db.selectOne("advanced_chat_sessions", {
        id: sessionId,
        user_id: userId,
      });
      if (!existing) return undefined;
      await db.update(
        "advanced_chat_sessions",
        { id: sessionId, user_id: userId },
        {
          ...(input.title !== undefined
            ? { title: input.title.trim().slice(0, 160) }
            : {}),
          ...(input.modelName !== undefined
            ? { model_name: input.modelName.trim() }
            : {}),
          ...(input.userChannelId !== undefined
            ? { user_channel_id: input.userChannelId || null }
            : {}),
          ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
          ...(input.folderId !== undefined
            ? { folder_id: input.folderId }
            : {}),
          ...(input.workspaceId !== undefined
            ? { workspace_id: String(input.workspaceId ?? "") }
            : {}),
          ...(input.archived !== undefined
            ? { archived: input.archived === true }
            : {}),
          updated_at: new Date().toISOString(),
        },
      );
      return service.getSession(userId, sessionId);
    },
    async saveSessionSnapshot(userId, sessionId, input) {
      const id = String(sessionId ?? "").trim();
      // An id the client made up still has to be usable as a key, so keep it
      // small and refuse the empty one.
      if (userId === undefined || !id || id.length > 191) return undefined;
      const mode = ["chat", "assistant", "agent_group"].includes(
        String(input.runMode ?? ""),
      )
        ? String(input.runMode)
        : "assistant";
      let agentId = String(input.agentId ?? "").trim();
      if (mode === "agent_group") agentId = "";
      else if (!agentId) agentId = DEFAULT_AGENT_ID;
      // A session may name the default agent, so make sure it exists before the
      // row points at it.
      if (agentId === DEFAULT_AGENT_ID) await service.ensureDefaultAgent(userId);
      const now = new Date().toISOString();
      const fields = {
         ...(input.visible !== undefined ? { visible: input.visible !== false } : {}),
         title: String(input.title ?? "").trim().slice(0, 200),
        run_mode: mode,
        agent_id: agentId,
        agent_group_id: mode === "agent_group" ? String(input.agentGroupId ?? "") : "",
        skill_ids: JSON.stringify(input.skillIds ?? []),
        mcp_server_ids: JSON.stringify(input.mcpServerIds ?? []),
        knowledge_base_ids: JSON.stringify(input.knowledgeBaseIds ?? []),
        connector_device_id: String(input.connectorDeviceId ?? ""),
        connector_workspace_path: String(input.connectorWorkspacePath ?? ""),
        workspace_id: String(input.workspaceId ?? ""),
        connector_auto_approve: input.connectorAutoApprove === true,
        connector_approval_mode: String(input.connectorApprovalMode ?? "sandbox"),
        connector_command_prefixes: JSON.stringify(
          input.connectorCommandPrefixes ?? [],
        ),
        model_name: String(input.modelName ?? "").trim(),
        user_channel_id: input.userChannelId || null,
        max_tokens: Number(input.maxTokens ?? 0) || 0,
        temperature: input.temperature ?? null,
        reasoning_effort: String(input.reasoningEffort ?? ""),
        auto_compress_context: input.autoCompressContext !== false,
        disabled_tool_groups: JSON.stringify(input.disabledToolGroups ?? []),
        updated_at: now,
      };
      const existing = await db.selectOne("advanced_chat_sessions", {
        id,
        user_id: userId,
      });
      if (existing)
        // `folder_id` is left alone: the frontend moves sessions between folders
        // through its own route and never sends the field here.
        await db.update("advanced_chat_sessions", { id, user_id: userId }, fields);
      else
        await db.create("advanced_chat_sessions", {
          id,
          user_id: userId,
          folder_id: "",
          workspace_id: String(input.workspaceId ?? ""),
          archived: false,
          sort_order: Date.now(),
          ...fields,
          connector_windows_shell: input.connectorWindowsShell ?? "cmd",
          created_at: now,
        });
      return service.getSession(userId, id);
    },
    /**
     * Empties a session without removing it, so its title, model and workspace stay.
     *
     * The runs go too: they name the messages they produced, and keeping them would
     * leave a history pointing at rows that no longer exist.
     */
    async clearSessionMessages(userId, sessionId) {
      const runs = await db.select("advanced_chat_runs", {
        session_id: sessionId,
        user_id: userId,
      });
      for (const run of runs)
        await db.remove("advanced_chat_run_events", {
          run_id: run.id,
          user_id: userId,
        });
      await db.remove("advanced_chat_runs", {
        session_id: sessionId,
        user_id: userId,
      });
      await db.remove("advanced_chat_messages", {
        session_id: sessionId,
        user_id: userId,
      });
      const updatedAt = new Date().toISOString();
      await db.update("advanced_chat_sessions", { id: sessionId, user_id: userId }, {
        updated_at: updatedAt,
      });
      return true;
    },
    async deleteSession(userId, sessionId) {
      const runs = await db.select("advanced_chat_runs", {
        session_id: sessionId,
        user_id: userId,
      });
      for (const run of runs)
        await db.remove("advanced_chat_run_events", {
          run_id: run.id,
          user_id: userId,
        });
      await db.remove("advanced_chat_runs", {
        session_id: sessionId,
        user_id: userId,
      });
      await db.remove("advanced_chat_messages", {
        session_id: sessionId,
        user_id: userId,
      });
      await db.remove("advanced_chat_sessions", {
        id: sessionId,
        user_id: userId,
      });
      return true;
    },
    async getRun(userId, runId) {
      const run = await db.selectOne("advanced_chat_runs", {
        id: runId,
        user_id: userId,
      });
      return run
        ? { ...run, tool_call_details: decodeList(run.tool_call_details) }
        : undefined;
    },
    async stopRun(userId, runId) {
      const existing = await db.selectOne("advanced_chat_runs", {
        id: runId,
        user_id: userId,
      });
      if (!existing) return undefined;
      if (["completed", "failed", "cancelled"].includes(existing.status))
        return service.getRun(userId, runId);
      // Abort the upstream request too. Marking the row alone would leave the
      // call running to completion and overwrite this status afterwards.
      inFlightRuns.get(runId)?.abort();
      const now = new Date().toISOString();
      // The status is part of the filter, so two stop requests racing each
      // other cannot both write the terminal row and its event.
      const changed = await db.update(
        "advanced_chat_runs",
        { id: runId, user_id: userId, status: existing.status },
        {
          status: "cancelled",
          status_message: "cancelled",
          finished_at: now,
          updated_at: now,
        },
      );
      if (changed)
        await db.create("advanced_chat_run_events", {
          run_id: runId,
          session_id: existing.session_id,
          user_id: userId,
          seq: 999999,
          event: "cancelled",
          payload: "{}",
          created_at: now,
        });
      return service.getRun(userId, runId);
    },
    async listRunEvents(userId, runId, after) {
      const events = await db.select("advanced_chat_run_events", {
        run_id: runId,
        user_id: userId,
      });
      return events
        .filter((event) => event.seq > after)
        .sort((left, right) => left.seq - right.seq)
        .slice(0, 200)
        .map((event) => ({ ...event, payload: decodeObject(event.payload) }));
    },
    async listSessionTasks(userId, sessionId) {
      const tasks = await db.select("advanced_chat_session_tasks", {
        user_id: userId,
        session_id: sessionId,
      });
      return tasks.sort((left, right) => left.position - right.position);
    },
    async listSessionFolders(userId) {
      const folders = await db.select("advanced_chat_session_folders", {
        user_id: userId,
      });
      return folders.sort((left, right) =>
        left.created_at.localeCompare(right.created_at),
      );
    },
    async createSessionFolder(userId, name) {
      const value = name.trim();
      if (!value || value.length > 80)
        throw Error("Folder name must be between 1 and 80 characters");
      const now = new Date().toISOString();
      return db.create("advanced_chat_session_folders", {
        id: newID("acf"),
        user_id: userId,
        name: value,
        created_at: now,
        updated_at: now,
      });
    },
    async getUserSettings(userId) {
      let settings = await db.selectOne("advanced_chat_user_settings", {
        user_id: userId,
      });
      if (!settings) {
        settings = await db.create("advanced_chat_user_settings", {
          user_id: userId,
          file_storage_enabled: true,
          assistant_mode_enabled: true,
          custom_mcp_servers: "[]",
          title_model_name: "",
          title_user_channel_id: null,
          updated_at: new Date().toISOString(),
        });
      }
      return {
        ...settings,
        custom_mcp_servers: decodeList(settings.custom_mcp_servers),
        title_model_name: settings.title_model_name || "",
        title_generation_scope: settings.title_generation_scope || "recent",
        connector_approval_agent_id: settings.connector_approval_agent_id || "",
      };
    },
    async updateUserSettings(userId, input) {
      await service.getUserSettings(userId);
      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (typeof input.title_model_name === "string")
        updates.title_model_name = input.title_model_name.trim().slice(0, 100);
      if (typeof input.title_user_channel_id === "number")
        updates.title_user_channel_id = input.title_user_channel_id || null;
      if (
        input.title_generation_scope === "all" ||
        input.title_generation_scope === "recent"
      )
        updates.title_generation_scope = input.title_generation_scope;
      if (typeof input.connector_approval_agent_id === "string")
        updates.connector_approval_agent_id =
          input.connector_approval_agent_id.trim();
      if (Array.isArray(input.custom_mcp_servers))
        updates.custom_mcp_servers = JSON.stringify(input.custom_mcp_servers);
      await db.update(
        "advanced_chat_user_settings",
        { user_id: userId },
        updates,
      );
      return service.getUserSettings(userId);
    },
    async listPendingConnectorTasks(userId, runId) {
      const tasks = await db.select("advanced_chat_connector_tasks", {
        user_id: userId,
        run_id: runId,
      });
      return tasks
        .filter((task) => task.status === "pending_approval")
        .sort((left, right) => left.created_at.localeCompare(right.created_at))
        .map((task) => {
          let payload: Record<string, unknown> = {};
          try {
            const parsed = typeof task.payload === "string" ? JSON.parse(task.payload) : task.payload;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
          } catch { /* Keep approval visible even when a connector stored invalid JSON. */ }
          return { ...task, payload };
        });
    },
    async createConnectorTask(userId, deviceId, action, payload) {
      const device = await db.selectOne("advanced_chat_connector_devices", {
        id: deviceId,
        user_id: userId,
      });
      if (!device || device.status !== "online")
        throw Error("A connected device is required");
      return db.create("advanced_chat_connector_tasks", {
        id: newID("act"),
        user_id: userId,
        device_id: deviceId,
        run_id: "",
        action: action.trim(),
        workspace_path: String(payload.workspace_path ?? ""),
        payload: JSON.stringify(payload),
        status: "queued",
        result: "",
        error_message: "",
        started_at: null,
        finished_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as any);
    },
    async listScheduledTasks(userId) {
      const tasks = await db.select("advanced_chat_scheduled_tasks", {
        user_id: userId,
      });
      return tasks.sort((left, right) =>
        right.updated_at.localeCompare(left.updated_at),
      );
    },
    async createScheduledTask(userId, input) {
      const name = input.name.trim();
      const scheduleType = input.scheduleType.trim();
      if (userId === undefined || !name || !scheduleType || !input.message.trim()) {
        throw Error("name, schedule type, and message are required");
      }
      if (!["manual", "once", "interval"].includes(scheduleType)) {
        throw Error("invalid schedule type");
      }
      const now = new Date().toISOString();
      return db.create("advanced_chat_scheduled_tasks", {
        id: newID("act"),
        user_id: userId,
        name: name.slice(0, 120),
        description: input.description.trim(),
        agent_id: input.agentId.trim(),
        schedule_type: scheduleType,
        run_at: input.runAt || null,
        interval_seconds: Math.max(0, input.intervalSeconds ?? 0),
        session_mode: "auto",
        session_id: "",
        auto_delete_session: false,
        message: input.message.trim(),
        timeout_seconds: 300,
        delivery_id: "",
        model_name: input.modelName.trim(),
        user_channel_id: input.userChannelId || 0,
        max_tokens: 0,
        temperature: null,
        reasoning_effort: "",
        enabled: true,
        last_run_at: null,
        next_run_at: input.runAt || null,
        last_run_id: "",
        last_status: "idle",
        last_error: "",
        created_at: now,
        updated_at: now,
      });
    },
    async authenticateConnector(token) {
      const normalized = token.trim();
      if (!normalized) return undefined;
      return db.selectOne("advanced_chat_connector_devices", {
        token_hash: hashToken(normalized),
      });
    },
    async heartbeatConnector(token, input) {
      const device = await service.authenticateConnector(token);
      if (!device) return undefined;
      const now = new Date().toISOString();
      await db.update(
        "advanced_chat_connector_devices",
        { id: device.id },
        {
          name: input.name?.trim().slice(0, 120) || device.name,
          hostname: input.hostname?.trim().slice(0, 120) || "",
          os: input.os?.trim().slice(0, 40) || "",
          arch: input.arch?.trim().slice(0, 40) || "",
          version: input.version?.trim().slice(0, 80) || "",
          mode: input.mode?.trim() || "platform",
          kind: input.kind?.trim() || device.kind,
          desktop_instance_id: input.desktopInstanceId?.trim() || "",
          status: "online",
          last_seen_at: now,
          updated_at: now,
        },
      );
      return db.selectOne("advanced_chat_connector_devices", { id: device.id });
    },
    async nextConnectorTask(token) {
      const device = await service.authenticateConnector(token);
      if (!device) return undefined;
      const task = await db.selectOne("advanced_chat_connector_tasks", {
        device_id: device.id,
        user_id: device.user_id,
        status: "queued",
      });
      if (!task) return undefined;
      const now = new Date().toISOString();
      const changed = await db.update(
        "advanced_chat_connector_tasks",
        { id: task.id, status: "queued" },
        {
          status: "running",
          started_at: now,
          updated_at: now,
        },
      );
      if (!changed) return undefined;
      return db.selectOne("advanced_chat_connector_tasks", { id: task.id });
    },
    async completeConnectorTask(token, taskId, success, result, errorMessage) {
      const device = await service.authenticateConnector(token);
      if (!device || !taskId.trim()) return false;
      const changed = await db.update(
        "advanced_chat_connector_tasks",
        {
          id: taskId,
          device_id: device.id,
          user_id: device.user_id,
          status: "running",
        },
        {
          status: success ? "completed" : "failed",
          result: result.slice(0, 1_000_000),
          error_message: errorMessage.slice(0, 100_000),
          finished_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      );
      return changed > 0;
    },
    async compactSession(userId, sessionId, options = {}) {
      if (!adapters) throw Error("upstream adapters are not enabled");
      const session = await db.selectOne("advanced_chat_sessions", {
        id: sessionId,
        user_id: userId,
      });
      if (!session) throw new ChatInputError("Session not found");

      const priorRaw = (await db.select("advanced_chat_messages", {
        session_id: sessionId,
        user_id: userId,
      })) as ModelTypes.HarnessMessage[];
      const priorSorted = [...priorRaw].sort((a, b) => {
        const diff = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
        if (diff !== 0) return diff;
        return String(a.created_at || "").localeCompare(String(b.created_at || ""));
      });

      const activeContext = applyContextReplacement(priorSorted as unknown as Array<Record<string, unknown>>);
      const effectiveMessages = activeContext.messages
        .map((m) => ({
          role: ["system", "user", "assistant", "tool"].includes(String(m.role))
            ? (String(m.role) as "system" | "user" | "assistant" | "tool")
            : "user",
          content: String(m.content ?? "").trim(),
        }))
        .filter((m) => m.content.length > 0);

      if (!effectiveMessages.length && !String(options.summary ?? "").trim()) {
        throw new ChatInputError("No conversation messages to compact");
      }

      const previousEstimatedTokens = estimateMessagesTokens(
        effectiveMessages as unknown as Array<Record<string, unknown>>,
      );
      const replacedCount = priorSorted.length;

      let modelName = String(options.model ?? "").trim() || String(session.model_name ?? "").trim();
      if (!modelName && session.agent_id) {
        const agent = await db.selectOne("advanced_chat_agents", {
          user_id: userId,
          stable_id: String(session.agent_id),
        });
        if (agent?.default_model) modelName = String(agent.default_model).trim();
      }
      if (!modelName && !String(options.summary ?? "").trim()) {
        throw new ChatInputError("Model is required to compact conversation");
      }

      const runId = newID("acr");
      const checkpointMessageId = newID("acm");
      const runStartedAt = new Date().toISOString();
      await db.create("advanced_chat_runs", {
        id: runId,
        session_id: sessionId,
        user_id: userId,
        assistant_message_id: checkpointMessageId,
        mode: "compact",
        status: "running",
        status_message: "compacting",
        current_round: 1,
        error_message: "",
        cost: "0",
        tool_calls: 0,
        tool_call_details: "[]",
        first_token_ms: 0,
        first_token_count: 0,
        started_at: runStartedAt,
        created_at: runStartedAt,
        updated_at: runStartedAt,
      });

      let eventSeq = 0;
      const appendEvent = async (event: string, payload: Record<string, unknown>) => {
        eventSeq += 1;
        await db.create("advanced_chat_run_events", {
          run_id: runId,
          session_id: sessionId,
          user_id: userId,
          seq: eventSeq,
          event,
          payload: JSON.stringify(payload),
          created_at: new Date().toISOString(),
        }).catch(() => undefined);
      };

      try {
        const reqStartedMs = Date.now();
        const reqStartedAt = new Date(reqStartedMs).toISOString();
        let summary = String(options.summary ?? "").trim();
        let inputTokens = 0;
        let outputTokens = 0;

        if (!summary) {
          const [channelRows, configs, catalogModels] = await Promise.all([
            db.select("channels", { enabled: true }),
            db.select("model_configs", { enabled: true }),
            db.select("models", { enabled: true }),
          ]);
          const channelsByID = new Map(channelRows.map((row: any) => [Number(row.id), row]));
          const catalogByID = new Map(catalogModels.map((row: any) => [Number(row.id), row]));
          const userChannelId = session.user_channel_id ? Number(session.user_channel_id) : undefined;
          const candidates = (configs as any[])
            .filter((cfg) => {
              const ch = channelsByID.get(Number(cfg.channel_id));
              if (!ch) return false;
              const catalog = catalogByID.get(Number(cfg.model_id));
              const matchesName =
                String(cfg.upstream_model_name || "") === modelName ||
                String(catalog?.model_name || "") === modelName;
              return matchesName;
            })
            .map((cfg) => ({ cfg, ch: channelsByID.get(Number(cfg.channel_id))! }))
            .sort((a, b) => {
              const aPref = userChannelId && Number(a.ch.user_channel_id ?? 0) === userChannelId ? 1 : 0;
              const bPref = userChannelId && Number(b.ch.user_channel_id ?? 0) === userChannelId ? 1 : 0;
              if (aPref !== bPref) return bPref - aPref;
              return Number(b.ch.priority ?? 0) - Number(a.ch.priority ?? 0) || Number(a.ch.id ?? 0) - Number(b.ch.id ?? 0);
            });
          const picked = candidates[0];
          if (!picked) {
            throw new ChatInputError(`No enabled channel found for model "${modelName}"`);
          }
          const upstreamModel = String(picked.cfg.upstream_model_name || modelName);
          const compactInstruction =
            String(options.instruction ?? "").trim() ||
            "请将以上对话历史压缩为一份结构清晰、简洁但完整的上下文摘要，保留关键事实、已作决定、文件路径/代码修改、用户偏好与未完成事项，便于后续无缝继续工作。只输出摘要正文，不要包含多余寒暄。";
          const built = adapters.build({
            channelType: picked.ch.type,
            model: upstreamModel,
            apiKey: picked.ch.api_key || "",
            stream: false,
            messages: [
              ...effectiveMessages,
              { role: "user", content: compactInstruction },
            ],
            system: "你是一个精确的对话上下文压缩器。你的唯一任务是将历史对话提炼为高密度、无遗漏的续写上下文摘要。",
            tools: [],
          });
          if (!built) throw Error(`no adapter registered for channel type "${picked.ch.type}"`);
          const response = await fetch(upstreamURL(picked.ch.base_url, built.urlPath), {
            method: "POST",
            headers: built.headers,
            body: JSON.stringify(built.body),
            signal: AbortSignal.timeout(Math.max(10_000, Number(pluginConfig.requestTimeoutMs) || 120_000)),
          });
          const rawText = await response.text();
          if (!response.ok) {
            throw Error(rawText.slice(0, 1000) || `Upstream HTTP ${response.status}`);
          }
          let data: unknown = rawText;
          try { data = JSON.parse(rawText); } catch { /* plain text */ }
          const parsed = adapters.parse(picked.ch.type, data);
          summary = String(parsed?.content ?? "").trim();
          const usage = extractTokenUsage(data);
          inputTokens = usage.inputTokens || Number(parsed?.inputTokens ?? 0);
          outputTokens = usage.outputTokens || Number(parsed?.outputTokens ?? 0);
          if (!summary) throw Error("Model returned an empty summary");
        }

        const reqFinishedMs = Date.now();
        const reqFinishedAt = new Date(reqFinishedMs).toISOString();

        // Operation 1: Model request to generate compressed summary
        const requestOp: ConversationOperation = {
          id: newID("op"),
          type: "context_compact.request",
          source: "model",
          sourceId: modelName || "compact",
          round: 1,
          title: modelName || "compact",
          status: "completed",
          input: {
            model: modelName,
            message_count: effectiveMessages.length,
            estimated_tokens: previousEstimatedTokens,
          },
          output: {
            model: modelName,
            summary: summary.slice(0, 200_000),
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            duration_ms: Math.max(0, reqFinishedMs - reqStartedMs),
          },
          createdAt: reqStartedAt,
          updatedAt: reqFinishedAt,
        };
        await appendEvent("operation", { operation: requestOp, round: 1 });

        // Operation 2: Context replacement boundary applied in-place (history preserved)
        const replaceStartedMs = Date.now();
        const replaceStartedAt = new Date(replaceStartedMs).toISOString();
        const newEstimatedTokens = estimateTextTokens(summary) + 12;
        const savedTokens = Math.max(0, previousEstimatedTokens - newEstimatedTokens);
        const replaceOp: ConversationOperation = {
          id: newID("op"),
          type: "context_compact.replace",
          source: "system",
          sourceId: "context-compactor",
          round: 1,
          title: `${replacedCount} → 1`,
          status: "completed",
          input: {
            replaced_message_count: replacedCount,
            previous_estimated_tokens: previousEstimatedTokens,
          },
          output: {
            summary: summary.slice(0, 200_000),
            new_estimated_tokens: newEstimatedTokens,
            saved_tokens: savedTokens,
            boundary_message_id: checkpointMessageId,
            duration_ms: Math.max(0, Date.now() - replaceStartedMs),
          },
          createdAt: replaceStartedAt,
          updatedAt: new Date().toISOString(),
        };
        await appendEvent("operation", { operation: replaceOp, round: 1 });

        const now = new Date().toISOString();
        const records = [
          { id: newID("rec"), kind: "operation" as const, round: 1, operation: requestOp },
          { id: newID("rec"), kind: "operation" as const, round: 1, operation: replaceOp },
        ];
        const checkpointMessage = await db.create("advanced_chat_messages", {
          id: checkpointMessageId,
          session_id: sessionId,
          user_id: userId,
          role: "assistant",
          content: "",
          content_parts: "[]",
          records: JSON.stringify(records),
          tool_calls: "[]",
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_input_tokens: 0,
          sort_order: priorSorted.length,
          created_at: now,
          updated_at: now,
        } as any);

        await db.update("advanced_chat_runs", { id: runId, user_id: userId }, {
          status: "completed",
          status_message: "compacted",
          finished_at: now,
          updated_at: now,
        });
        await db.update("advanced_chat_sessions", { id: sessionId, user_id: userId }, { updated_at: now });

        return {
          success: true,
          run_id: runId,
          message: {
            ...checkpointMessage,
            records: records as any,
            content_parts: [] as any,
            tool_calls: [] as any,
          },
          operations: [requestOp, replaceOp],
          summary,
          replaced_message_count: replacedCount,
          previous_estimated_tokens: previousEstimatedTokens,
          new_estimated_tokens: newEstimatedTokens,
          saved_tokens: savedTokens,
        };
      } catch (error) {
        const finishedAt = new Date().toISOString();
        const errMsg = error instanceof Error ? error.message : String(error);
        await db.update("advanced_chat_runs", { id: runId, user_id: userId }, {
          status: "failed",
          error_message: errMsg.slice(0, 10_000),
          finished_at: finishedAt,
          updated_at: finishedAt,
        });
        throw error;
      }
    },
    async complete(userId, input, hooks) {
      const requestedModel = String(input.model ?? "").trim();
      // The legacy answered these two with their own messages
      // (`advanced_chat_completion.go`: "Messages are required" / "Model is
      // required"), which is also what makes a rejection diagnosable.
      if (!input.messages.length) throw new ChatInputError("Messages are required");
      const emit = (type: ChatStreamEvent["type"], payload: Record<string, unknown>) =>
        hooks?.onEvent?.({ type, payload });
      // The client owns the session id and saves the session itself, so a run
      // that arrives first must still work: an unknown id is created rather than
      // answered with "session not found", which is what a first message used to
      // get when its snapshot had not landed yet.
      const session = input.sessionId
        ? ((await db.selectOne("advanced_chat_sessions", {
            id: input.sessionId,
            user_id: userId,
          })) ??
          (await service.saveSessionSnapshot(userId, input.sessionId, {
            title: input.title,
             visible: input.visible,
             runMode: input.mode,
            agentId: input.agentId,
            agentGroupId: input.agentGroupId,
            skillIds: input.skillIds,
            mcpServerIds: input.mcpServerIds,
            knowledgeBaseIds: input.knowledgeBaseIds,
            connectorDeviceId: input.connectorDeviceId,
            connectorWorkspacePath: input.connectorWorkspacePath,
            workspaceId: input.workspaceId,
            connectorAutoApprove: input.connectorAutoApprove,
            connectorWindowsShell: input.connectorWindowsShell,
            connectorApprovalMode: input.connectorApprovalMode,
            connectorCommandPrefixes: input.connectorCommandPrefixes,
            modelName: input.model,
            userChannelId: input.userChannelId,
            maxTokens: input.maxTokens,
            temperature: input.temperature,
            reasoningEffort: input.reasoningEffort,
            autoCompressContext: input.autoCompressContext,
            disabledToolGroups: input.disabledToolGroups,
          })))
        : await db.create("advanced_chat_sessions", {
            id: newID("acs"),
            user_id: userId,
            folder_id: "",
             visible: input.visible !== false,
             title: String(input.title ?? "").slice(0, 200),
            run_mode: String(input.mode ?? "assistant"),
            agent_id: String(input.agentId ?? ""),
            agent_group_id: String(input.agentGroupId ?? ""),
            skill_ids: JSON.stringify(input.skillIds ?? []),
            mcp_server_ids: JSON.stringify(input.mcpServerIds ?? []),
            knowledge_base_ids: JSON.stringify(input.knowledgeBaseIds ?? []),
            connector_device_id: String(input.connectorDeviceId ?? ""),
            connector_workspace_path: String(input.connectorWorkspacePath ?? ""),
            workspace_id: String(input.workspaceId ?? ""),
            connector_auto_approve: input.connectorAutoApprove === true,
            connector_windows_shell: input.connectorWindowsShell === "pwsh" ? "pwsh" : "cmd",
            connector_approval_mode: String(input.connectorApprovalMode ?? "sandbox"),
            connector_command_prefixes: JSON.stringify(
              input.connectorCommandPrefixes ?? [],
            ),
            model_name: requestedModel,
            user_channel_id: input.userChannelId || null,
            max_tokens: input.maxTokens || 0,
            temperature: input.temperature ?? null,
            reasoning_effort: input.reasoningEffort || "",
            auto_compress_context: input.autoCompressContext !== false,
            disabled_tool_groups: JSON.stringify(input.disabledToolGroups ?? []),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
      // Only a malformed id can get here now: an unknown one is created above.
      if (!session) throw new ChatInputError("Invalid session id");
      const sessionId = String(session.id);
      if (input.workspaceId) {
        const workspace = await db.selectOne("advanced_chat_workspaces", {
          id: input.workspaceId,
          user_id: userId,
        });
        if (workspace) {
          await db.update("advanced_chat_sessions", { id: sessionId, user_id: userId }, {
            workspace_id: input.workspaceId,
            connector_device_id: String(workspace.device_id || ""),
            connector_workspace_path: String(workspace.path || ""),
          });
        }
      }
      const now = new Date().toISOString();
      // Resolve everything the run uses before touching the upstream: the
      // request wins, the session is the fallback, and the agent only fills a
      // gap the session never set. A chat with no agent chosen runs the default
      // one, which is why it is created on demand rather than left missing.
      const agentKey =
        String(input.agentId ?? session.agent_id ?? "").trim() || DEFAULT_AGENT_ID;
      const agent =
        agentKey === DEFAULT_AGENT_ID
          ? await service.ensureDefaultAgent(userId)
          : ((await db.selectOne("advanced_chat_agents", {
              user_id: userId,
              stable_id: agentKey,
            })) ??
            (await db.selectOne("advanced_chat_agents", {
              user_id: userId,
              id: agentKey,
            })));
      const mode = String(input.mode ?? session.run_mode ?? "chat").trim() || "chat";
      const modelName = String(agent?.default_model ?? "").trim() || requestedModel;
      // An agent group run carries no model of its own — every member resolves
      // theirs — so the client sends an empty one and the legacy only demanded a
      // model outside that mode (`modelName == "" && mode != agentGroup`).
      if (!modelName && mode !== "agent_group")
        throw new ChatInputError("Model is required");
      if (mode === "agent_group")
        // The Studio orchestration that fans a run out to a group's members is
        // not ported yet, so a group run cannot be served. Saying that is better
        // than continuing with an empty model and failing later on a channel
        // that serves model "".
        throw new ChatInputError(
          "Agent group runs are not implemented yet; use assistant mode for now",
        );
      const userChannelId =
        input.userChannelId ??
        (agent?.user_channel_id ? Number(agent.user_channel_id) : undefined) ??
        (session.user_channel_id ? Number(session.user_channel_id) : undefined);
      const maxTokens =
        input.maxTokens ?? (Number(session.max_tokens ?? 0) || 0);
      const temperature =
        input.temperature ??
        (session.temperature === null || session.temperature === undefined
          ? undefined
          : Number(session.temperature));
      const reasoningEffort =
        input.reasoningEffort ?? String(session.reasoning_effort ?? "");
      const disabledToolGroups =
        input.disabledToolGroups ??
        decodeList(session.disabled_tool_groups).map(String);
      const skillIds = resolveList(
        input.skillIds,
        session.skill_ids,
        agent?.skill_ids,
      );
      const knowledgeBaseIds = resolveList(
        input.knowledgeBaseIds,
        session.knowledge_base_ids,
        agent?.knowledge_base_ids,
      );
      const mcpServerIds = resolveList(
        input.mcpServerIds,
        session.mcp_server_ids,
        agent?.mcp_server_ids,
      );
      const connectorDeviceId = String(
        input.connectorDeviceId ?? session.connector_device_id ?? "",
      );
      await db.update(
        "advanced_chat_sessions",
        { id: sessionId, user_id: userId },
        {
          model_name: modelName,
          run_mode: mode,
          agent_id: agentKey,
          user_channel_id: userChannelId ?? null,
          auto_compress_context: input.autoCompressContext !== false,
          skill_ids: JSON.stringify(skillIds),
          knowledge_base_ids: JSON.stringify(knowledgeBaseIds),
          mcp_server_ids: JSON.stringify(mcpServerIds),
          disabled_tool_groups: JSON.stringify(disabledToolGroups),
          updated_at: now,
        },
      );
      const prior = await db.select("advanced_chat_messages", {
        session_id: sessionId,
        user_id: userId,
      });
      prior.sort((left, right) => Number(left.sort_order) - Number(right.sort_order)
        || String(left.created_at).localeCompare(String(right.created_at)));
      const userMessage = await db.create("advanced_chat_messages", {
        id: newID("acm"),
        session_id: sessionId,
        user_id: userId,
        role: "user",
        content: input.messages[input.messages.length - 1].display_content ?? input.messages[input.messages.length - 1].content,
        content_parts: "[]",
        records: JSON.stringify(readConversationRecords(input.messages[input.messages.length - 1].records).length
          ? readConversationRecords(input.messages[input.messages.length - 1].records)
          : conversationRecords([{ round: 1, content: input.messages[input.messages.length - 1].display_content ?? input.messages[input.messages.length - 1].content }], [])),
        tool_calls: "[]",
        input_tokens: 0,
        output_tokens: 0,
        sort_order: prior.length,
        created_at: now,
        updated_at: now,
      });
      void userMessage;
      const runId = newID("acr");
      const assistantMessageId = newID("acm");
      await db.create("advanced_chat_messages", {
        id: assistantMessageId, session_id: sessionId, user_id: userId, role: "assistant",
        content: "", content_parts: "[]", tool_calls: "[]", records: "[]",
        input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
        sort_order: prior.length + 1, created_at: now, updated_at: now,
      });
      await db.create("advanced_chat_runs", {
        id: runId,
        session_id: sessionId,
        user_id: userId,
        status: "running",
        assistant_message_id: assistantMessageId,
        mode,
        status_message: "",
        current_round: 0,
        error_message: "",
        cost: "0",
        tool_calls: 0,
        tool_call_details: "[]",
        first_token_ms: 0,
        first_token_count: 0,
        started_at: now,
        created_at: now,
        finished_at: null,
        updated_at: now,
      });
      // The run executes inside this call, so the only way a stop request can
      // reach it is through a registry the handler can find by run id.
      const runController = new AbortController();
      const abortRun = () => runController.abort();
      if (hooks?.signal) {
        if (hooks.signal.aborted) runController.abort();
        else hooks.signal.addEventListener("abort", abortRun, { once: true });
      }
      inFlightRuns.set(runId, runController);
      emit("status", { message: "assistant_started", run_id: runId, assistant_message_id: assistantMessageId });
      const cancelled = async () => {
        const row = await db.selectOne("advanced_chat_runs", {
          id: runId,
          user_id: userId,
        });
        return String(row?.status ?? "") === "cancelled";
      };
      const markCancelled = async () => {
        const finishedAt = new Date().toISOString();
        // `stopRun` may already have written the terminal state; never move a
        // finished run back out of it.
        const changed = await db.update(
          "advanced_chat_runs",
          { id: runId, user_id: userId, status: "running" },
          {
            status: "cancelled",
            status_message: "cancelled",
            finished_at: finishedAt,
            updated_at: finishedAt,
          },
        );
        // A stop request that arrived first wrote both the row and its own
        // event; a second event would collide with it on (run_id, seq).
        if (!changed) return;
        await db.create("advanced_chat_run_events", {
          run_id: runId,
          session_id: sessionId,
          user_id: userId,
          seq: 999999,
          event: "cancelled",
          payload: "{}",
          created_at: finishedAt,
        });
      };
      const cancelledResult = (): ChatResult => ({
        sessionId,
        runId,
        message: { id: "", role: "assistant", content: "", tool_calls: [] },
        finishReason: "cancelled",
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cancelled: true,
      });
      try {
        const result = await executeRun();
        if (!result.cancelled && session.visible !== false && Number(session.visible) !== 0) {
          const details = result.message.tool_calls as Array<{ name?: string; status?: string; result?: string }>;
          if (!runAwaitsUser(details)) await sendMessage({ userId, type: "completed", key: runId, subtitle: String(session.title || "") || result.message.content, href: `/chat/session/${encodeURIComponent(sessionId)}` });
        }
        return result;
      } catch (error) {
        if (runController.signal.aborted || (await cancelled())) {
          await markCancelled();
          return cancelledResult();
        }
        const text = error instanceof Error ? error.message : String(error);
        const finishedAt = new Date().toISOString();
        await db.update("advanced_chat_runs", { id: runId, user_id: userId }, { status: "failed", error_message: text.slice(0, 10000), finished_at: finishedAt, updated_at: finishedAt });
        if (session.visible !== false && Number(session.visible) !== 0)
          await sendMessage({ userId, type: "failed", key: runId, subtitle: text, href: `/chat/session/${encodeURIComponent(sessionId)}` });
        throw error;
      } finally {
        inFlightRuns.delete(runId);
        liveToolUpdates.delete(runId);
        liveOperationDispatchers.delete(runId);
        hooks?.signal?.removeEventListener("abort", abortRun);
      }

      async function executeRun(): Promise<ChatResult> {
        const [channelRows, configs, catalogModels] = await Promise.all([
          db.select("channels", { enabled: true }),
          db.select("model_configs", { enabled: true }),
          db.select("models", { enabled: true }),
        ]);
        const channelsByID = new Map(
          channelRows.map((row: any) => [Number(row.id), row]),
        );
        const catalogByID = new Map(
          catalogModels.map((row: any) => [Number(row.id), row]),
        );
        // Candidates are enabled bindings on enabled channels whose enabled
        // catalog model carries the requested name — the name the picker
        // offered, not the upstream alias. `userChannelId` pins a channel by its
        // own id (old/internal/service/chat_executor.go `serverChatCandidates`
        // filters `channels.id`, not the legacy `channels.user_channel_id`).
        const candidates = configs
          .flatMap((config: any) => {
            const channel = channelsByID.get(Number(config.channel_id));
            if (!channel) return [];
            if (userChannelId && Number(channel.id) !== userChannelId) return [];
            const catalog = catalogByID.get(Number(config.model_id));
            if (!catalog || String(catalog.model_name ?? "") !== modelName)
              return [];
            return [{ config, channel }];
          })
          // Same order as the old query: priority DESC, weight DESC, id ASC.
          .sort(
            (left: any, right: any) =>
              Number(right.channel.priority ?? 0) -
                Number(left.channel.priority ?? 0) ||
              Number(right.channel.weight ?? 0) - Number(left.channel.weight ?? 0) ||
              Number(left.channel.id) - Number(right.channel.id),
          );
        const selected = candidates[0];
        if (!selected)
          throw Error(
            `no enabled upstream channel serves model ${modelName}`,
          );
        const channel = selected.channel;
        const upstreamModel =
          String(selected.config.upstream_model_name ?? "").trim() || modelName;
        const maxContextTokens = Math.max(
          1,
          Number(selected.config.max_context_tokens) || DEFAULT_MAX_CONTEXT_TOKENS,
        );
        // Session history has one owner. Callers contribute only this turn's messages.
        let messages = [...historyMessages(prior), ...input.messages.map((message) => ({
          role: ["system", "user", "assistant", "tool"].includes(message.role)
            ? message.role as ChatMessage["role"]
            : "user" as const,
          content: String(message.content ?? ""),
          ...(Array.isArray(message.tool_calls)
            ? {
                toolCalls: message.tool_calls.map((call: any) => ({
                  id: String(call.id ?? ""),
                  name: String(call.function?.name ?? call.name ?? ""),
                  arguments: String(
                    call.function?.arguments ?? call.arguments ?? "{}",
                  ),
                })),
              }
            : {}),
          ...(message.tool_call_id
            ? { toolCallId: String(message.tool_call_id) }
            : {}),
        }))];
        await attachImageFiles(
          userId,
          messages as any,
          db,
          ctx.component.file as import("@velocelab/file").FileService,
        );
        const optionalContext = "";
        // A no-tools run is a utility call about someone else's conversation, so
        // nothing describing this session (memory, skills, MCP servers, agent
        // prompt) belongs in its prompt.
        const injectedContext =
          input.noTools === true
            ? ""
            : (
                await Promise.all(
                  contextProviders.map((provider) =>
                    provider.provide({
                      userId,
                      sessionId,
                      agentId: agentKey,
                      skillIds,
                      knowledgeBaseIds,
                      mcpServerIds,
                      mode,
                    }),
                  ),
                )
              )
                .filter(Boolean)
                .join("\n\n");
        // Disabling every group is not enough: an ungrouped tool keeps group ""
        // and survives that filter, so the opt-out short-circuits instead.
        const resolveAvailableTools = (): ChatToolDefinition[] =>
          input.noTools === true
            ? []
            : filterToolsByDisabledGroups(service.sessionTools(sessionId), disabledToolGroups);
        const availableTools = resolveAvailableTools();
        emit("status", { message: "loading_tools" });
        const approvalMode = input.connectorApprovalMode ?? session.connector_approval_mode ?? "sandbox";
        const device = connectorDeviceId && mode !== "chat" && approvalMode === "sandbox" && !input.noTools
          ? await db.selectOne("advanced_chat_connector_devices", { id: connectorDeviceId, user_id: userId })
          : undefined;
        const windowsShell = device && ["windows", "win32"].includes(String(device.os).toLowerCase())
          ? session.connector_windows_shell ?? "cmd" : undefined;
        // Keep every model round and tool call in this run on the same interpreter.
        const shellGuidance = windowsShell && [
          windowsShell === "pwsh"
            ? "Windows sandbox run_command uses PowerShell 7 (pwsh). Use $env:NAME for environment variables and object pipelines such as Get-ChildItem | Select-Object Name. Read the running PowerShell version with $PSVersionTable.PSVersion.ToString()."
            : "Windows sandbox run_command uses cmd.exe. Use %NAME% for environment variables and text pipelines such as dir /b | findstr /i pattern. Use echo %COMSPEC% to identify the interpreter and ver for the Windows version.",
          "Write command arguments directly in this syntax, even if earlier messages used another shell. Only launch a nested interpreter when the task explicitly requires it.",
        ].join(" ");
        const buildToolPayload = (list: ChatToolDefinition[]) =>
          list
            .filter((tool) => tool?.name)
            .map((tool) => ({
              name: String(tool.name),
              description: tool.name === "run_command" && shellGuidance
                ? [tool.description, shellGuidance].filter(Boolean).join(" ")
                : String(tool.description ?? ""),
              parameters: tool.parameters ?? {},
            }));
        const systemPrompt =
          [
            input.noTools === true ? "" : String(agent?.prompt ?? "").trim(),
            optionalContext,
            injectedContext,
            shellGuidance,
          ]
            .filter(Boolean)
            .join("\n\n") || undefined;
        const toolPayload = buildToolPayload(availableTools);
        const context = compactContextMessages(
          messages,
          maxContextTokens,
          systemPrompt,
          toolPayload,
          maxTokens,
          input.autoCompressContext !== false,
        );
        messages = context.messages as typeof messages;
        if (context.compressed) {
          emit("status", {
            message: "context_compressed",
            estimatedTokens: context.estimatedTokens,
            maxContextTokens,
          });
        }
        const request = adapters.build({
          channelType: channel.type,
          model: upstreamModel,
          apiKey: channel.api_key || "",
          stream: input.stream === true,
          messages,
          maxTokens,
          temperature,
          reasoningEffort,
          system: systemPrompt,
          tools: toolPayload,
        });
        if (!request) throw Error("no adapter registered for upstream channel");
        const headers = {
          ...request.headers,
          ...(input.stream ? { Accept: "text/event-stream" } : {}),
        };
        emit("status", { message: "stream_started" });
        const firstRequestStartedAt = Date.now();
        let firstTokenMS = 0;
        let firstTokenCount = 0;
        let response: Response;
        try {
          response = await fetchCompletionWithRetry(
            ctx,
            upstreamURL(channel.base_url, request.urlPath),
            { method: "POST", headers, body: JSON.stringify(request.body) },
            mode,
            {
              retryAttempts: Math.max(1, Number(pluginConfig.retryAttempts) || 5),
              assistantRetryAttempts: Math.max(
                1,
                Number(pluginConfig.assistantRetryAttempts) || 10,
              ),
              retryDelayMs: Math.max(50, Number(pluginConfig.retryDelayMs) || 500),
              retryMaxDelayMs: Math.max(
                100,
                Number(pluginConfig.retryMaxDelayMs) || 30000,
              ),
              requestTimeoutMs: Math.max(
                1000,
                Number(pluginConfig.requestTimeoutMs) || 120000,
              ),
              signal: runController.signal,
              onRetry: (attempt, total) =>
                emit("status", { message: `retrying:${attempt}/${total}` }),
            },
          );
        } catch (error) {
          if (runController.signal.aborted || (await cancelled())) {
            await markCancelled();
            return cancelledResult();
          }
          throw error;
        }
        let streamedContent = "";
        const streaming =
          input.stream === true &&
          response.headers.get("content-type")?.includes("text/event-stream") ===
            true;
        if (streaming && response.ok) {
          emit("status", { message: "assistant_started" });
          await adapters.stream(channel.type, response.clone(), (delta) => {
            if (!firstTokenMS && delta) {
              firstTokenMS = Date.now() - firstRequestStartedAt;
              firstTokenCount = 1;
            }
            streamedContent += delta;
            emit("text", { delta, round: 1 });
          });
        }
        const text = await response.text();
        if (!response.ok) {
          await db.update(
            "advanced_chat_runs",
            { id: runId },
            {
              status: "failed",
              error_message: text.slice(0, 10000),
              finished_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          );
          throw Error(text || `upstream request failed (${response.status})`);
        }
        let data: any;
        if (input.stream && text.includes("data:")) {
          const chunks = text
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .filter((line) => line && line !== "[DONE]");
          const parsed = chunks.map((chunk) => {
            try {
              return JSON.parse(chunk);
            } catch {
              return {};
            }
          });
          const content = parsed
            .map(
              (item) =>
                item.choices?.[0]?.delta?.content ||
                item.delta?.text ||
                item.candidates?.[0]?.content?.parts
                  ?.map((part: any) => part.text || "")
                  .join("") ||
                "",
            )
            .join("");
          // Keep the final stream frame's usage metadata while normalising its
          // accumulated text into the non-stream response shape adapters parse.
          data = { ...(parsed.at(-1) ?? {}), choices: [{ message: { content }, finish_reason: "stop" }] };
        } else {
          try {
            data = JSON.parse(text);
          } catch {
            data = {};
          }
        }
        let parsed = adapters.parse(channel.type, data);
        let content = parsed?.content || streamedContent;
        let toolCalls: unknown[] = parsed?.toolCalls ?? [];
        let finishReason = parsed?.finishReason || "stop";
        const usage = extractTokenUsage(data);
        let inputTokens = Number(parsed?.inputTokens || usage.inputTokens || 0);
        let outputTokens = Number(parsed?.outputTokens || usage.outputTokens || 0);
        let cachedInputTokens = Number(parsed?.cachedInputTokens || usage.cachedInputTokens || 0);
        let cacheWriteInputTokens = Number(usage.cacheWriteInputTokens || 0);
        let cacheWrite1hInputTokens = Number(usage.cacheWrite1hInputTokens || 0);
        // Pricing needs to know whether `inputTokens` already counts the cache, and
        // only the provider body can say. Cache writes only exist for providers that
        // report them, so their presence in the usage shape is the signal.
        const inputIncludesCache = usage.inputIncludesCache;
        // Non-streaming upstreams have no delta callback; their first completed
        // response is the closest observable first-token boundary.
        if (!firstTokenMS && !streaming) {
          firstTokenMS = Date.now() - firstRequestStartedAt;
          firstTokenCount = 1;
        }
        const contentParts: Array<{ round: number; content: string }> =
          content.trim()
            ? [{ round: 1, content }]
            : [];
        let liveCalls: ConversationToolCall[] = [];
        let liveOperations: ConversationOperation[] = [];
        let activeToolCallId = "";
        let currentRound = 1;
        let runEventSeq = 0;
        const operationStartedAt = new Map<string, number>();
        const recordRunEvent = async (event: string, payload: Record<string, unknown>) => {
          await db.create("advanced_chat_run_events", {
            run_id: runId,
            session_id: sessionId,
            user_id: userId,
            seq: (runEventSeq += 1),
            event,
            payload: JSON.stringify(payload),
            created_at: new Date().toISOString(),
          });
        };
        const recordOperationEvent = async (snapshot: OperationSnapshot, phase: "running" | "settled") => {
          const nowMs = Date.now();
          if (phase === "running" && !operationStartedAt.has(snapshot.id)) {
            operationStartedAt.set(snapshot.id, nowMs);
          }
          const startMs = operationStartedAt.get(snapshot.id) ?? nowMs;
          const durationMs = phase === "settled" ? Math.max(0, nowMs - startMs) : undefined;
          await recordRunEvent("operation", {
            phase,
            startedAt: new Date(startMs).toISOString(),
            ...(phase === "settled" ? { finishedAt: new Date(nowMs).toISOString(), durationMs } : {}),
            operation: snapshot,
          });
        };
        const pendingExternalOperations: Array<Operation | OperationIntent> = [];
        const persistProgress = async () => {
          const updatedAt = new Date().toISOString();
          await db.update("advanced_chat_messages", { id: assistantMessageId, user_id: userId }, {
            content: contentParts.map((part) => part.content).join(""),
            content_parts: JSON.stringify(contentParts), tool_calls: JSON.stringify(liveCalls),
            records: JSON.stringify(conversationRecords(contentParts, liveCalls, [], liveOperations)), updated_at: updatedAt,
          });
          await db.update("advanced_chat_runs", { id: runId, user_id: userId }, {
            tool_calls: liveCalls.length, tool_call_details: JSON.stringify(liveCalls), updated_at: updatedAt,
          });
        };
        const runtime = ctx.component["agent-runtime"] as AgentRuntimeService;
        liveOperationDispatchers.set(runId, {
          sessionId,
          async dispatch(opOrIntent) {
            const { snapshot, feedback } = await runtime.dispatchOperation(
              opOrIntent,
              { round: currentRound, signal: runController.signal, userId, sessionId, runId, tools: availableTools },
              async (snap, phase) => {
                liveOperations = mergeConversationOperations(liveOperations, [snap]);
                await persistProgress();
                await recordOperationEvent(snap, phase);
                emit("operation", snap as unknown as Record<string, unknown>);
              },
            );
            if (feedback && feedback.kind === "message") {
              pendingExternalOperations.push({
                id: `ext-feedback-${snapshot.id}`,
                type: "context.inject",
                source: snapshot.source,
                sourceId: snapshot.sourceId,
                input: { content: feedback.content, role: feedback.role, injectIntoModel: true },
              });
            }
            return snapshot;
          },
        });
        liveToolUpdates.set(runId, async (task, payload, status) => {
          const callId = String(payload.preview_tool_call_id || activeToolCallId);
          const current = liveCalls.find((call) => call.id === callId);
          if (!current) return;
          const next = { ...current, status, arguments: { ...current.arguments, connector_task_id: task.id } };
          liveCalls = mergeConversationTools(liveCalls, [next]);
          await persistProgress();
          emit("tool_call", next);
        });
        await persistProgress();
        const firstRequestFinishedAt = Date.now();
        await recordRunEvent("llm_round", {
          round: 1,
          model: upstreamModel,
          channelType: channel.type,
          stream: input.stream === true,
          startedAt: new Date(firstRequestStartedAt).toISOString(),
          finishedAt: new Date(firstRequestFinishedAt).toISOString(),
          durationMs: Math.max(0, firstRequestFinishedAt - firstRequestStartedAt),
          firstTokenMs: firstTokenMS,
          inputTokens,
          outputTokens,
          cachedInputTokens,
          finishReason,
          messageCount: messages.length,
          toolCount: toolPayload.length,
          contentLength: content.length,
          toolCallCount: Array.isArray(toolCalls) ? toolCalls.length : 0,
          reasoningLength: parsed?.reasoning?.length ?? 0,
          status: "ok",
        });
        if (!streamedContent && content) emit("text", { delta: content, round: 1 });
        // How long a single turn may keep calling tools. The old 20/8 cut long tasks
        // off mid-way with no explanation, which reads as the assistant giving up.
        const maxToolRounds =
          mode === "assistant" || mode === "agent_group"
            ? Math.max(1, Number(pluginConfig.maxAssistantToolRounds) || 50)
            : Math.max(1, Number(pluginConfig.maxToolRounds) || 20);
        const turn = await runtime.runTurn({
          initial: {
            content,
            toolCalls: Array.isArray(toolCalls) ? toolCalls : [],
            reasoning: parsed?.reasoning,
            operations: parsed?.operations,
            finishReason,
            inputTokens,
            outputTokens,
            cachedInputTokens,
            cacheWriteInputTokens,
            cacheWrite1hInputTokens,
          },
          messages,
          tools: availableTools,
          maxToolRounds,
          signal: runController.signal,
          executeTool: async (definition, args) => {
            const value = await definition.execute!(args, {
              userId,
              sessionId,
              runId,
              toolCallId: activeToolCallId,
              agentId: agentKey,
              skillIds,
              knowledgeBaseIds,
              mcpServerIds,
              mode,
              disabledToolGroups,
              connectorDeviceId,
              connectorWorkspacePath: String(input.connectorWorkspacePath ?? session.connector_workspace_path ?? ""),
              // Forwarded as stored; an empty row (stored before the sandbox
              // existed) is resolved by the executor, not re-guessed here.
              connectorWindowsShell: windowsShell,
              connectorApprovalMode: String(input.connectorApprovalMode ?? session.connector_approval_mode ?? ""),
              connectorAutoApprove: input.connectorAutoApprove === true || session.connector_auto_approve === true || Number(session.connector_auto_approve ?? 0) === 1,
            });
            return value;
          },
          onToolCall: async (call, phase, round) => {
            activeToolCallId = call.id;
            let status: string = phase === "running" ? "running" : call.status;
            if (phase !== "running" && call.result) {
              try {
                const result = JSON.parse(call.result);
                if (result?.status === "pending_approval") status = "approval_required";
                else if (["failed", "rejected"].includes(result?.status)) status = "error";
                else if (["running", "queued", "approved"].includes(result?.status)) status = "running";
              } catch { /* plain text results */ }
            }
            const next = {
              id: call.id, name: call.name, status, round,
              arguments: call.arguments && typeof call.arguments === "object" ? call.arguments as Record<string, unknown> : undefined,
              ...(phase === "running" ? {} : { result: call.result ?? JSON.stringify({ error: call.error }) }),
            };
            liveCalls = mergeConversationTools(liveCalls, [next]);
            await persistProgress();
            if (phase === "running") {
              emit("tool_call", next);
            } else {
              if (call.name === "ask_user" && call.status === "ok") {
                let question = "";
                try { question = String((JSON.parse(call.result ?? "{}") as any).question ?? ""); } catch { /* keep empty */ }
                await sendMessage({ userId, type: "question", key: `${runId}:${call.id}`, subtitle: question, href: `/chat/session/${encodeURIComponent(sessionId)}` });
              }
              emit("tool_call", { ...liveCalls.find((item) => item.id === call.id)! });
            }
          },
          onToolRound: async (round, calls) => {
            await db.create("advanced_chat_run_events", {
              run_id: runId,
              session_id: sessionId,
              user_id: userId,
              seq: (runEventSeq += 1),
              event: "tool_round",
              payload: JSON.stringify({ round, tool_calls: calls }),
              created_at: new Date().toISOString(),
            });
          },
          onOperation: async (snapshot, phase) => {
            if (snapshot.id.startsWith("ext-feedback-")) return;
            await recordOperationEvent(snapshot, phase);
            if (snapshot.type === "tool_call") return;
            liveOperations = mergeConversationOperations(liveOperations, [snapshot]);
            await persistProgress();
            emit("operation", snapshot as unknown as Record<string, unknown>);
          },
          drainExternalOperations: () => pendingExternalOperations.splice(0),
          onNextModelRequest: async (round) => {
            currentRound = round;
            emit("status", { message: "model_round" });
            await db.update("advanced_chat_runs", { id: runId, user_id: userId }, {
              current_round: round,
              updated_at: new Date().toISOString(),
            });
          },
          onAssistantContent: async (roundContent, round) => {
            if (roundContent) contentParts.push({ round, content: roundContent });
            await persistProgress();
            if (roundContent) emit("text", { delta: roundContent, round });
          },
          requestNext: async (conversation, nextRound) => {
            // Re-resolve session tools before every follow-up round so any
            // `tools.mount` / `tools.unmount` operations emitted mid-run take
            // effect immediately on this round (including dynamic tools).
            const refreshedTools = resolveAvailableTools();
            availableTools.splice(0, availableTools.length, ...refreshedTools);
            const roundToolPayload = buildToolPayload(refreshedTools);
            const followupStartedAt = Date.now();
            const followup = adapters.build({
              channelType: channel.type,
              model: upstreamModel,
              apiKey: channel.api_key || "",
              stream: false,
              messages: conversation as any,
              maxTokens,
              temperature,
              reasoningEffort,
              system: systemPrompt,
              tools: roundToolPayload,
            });
            if (!followup) return undefined;
            let followupResponse: Response;
            try {
              followupResponse = await fetchCompletionWithRetry(
                ctx,
                upstreamURL(channel.base_url, followup.urlPath),
                { method: "POST", headers: followup.headers, body: JSON.stringify(followup.body) },
                mode,
                {
                  retryAttempts: Math.max(1, Number(pluginConfig.retryAttempts) || 5),
                  assistantRetryAttempts: Math.max(1, Number(pluginConfig.assistantRetryAttempts) || 10),
                  retryDelayMs: Math.max(50, Number(pluginConfig.retryDelayMs) || 500),
                  retryMaxDelayMs: Math.max(100, Number(pluginConfig.retryMaxDelayMs) || 30000),
                  requestTimeoutMs: Math.max(1000, Number(pluginConfig.requestTimeoutMs) || 120000),
                  signal: runController.signal,
                },
              );
            } catch (error) {
              if (runController.signal.aborted || (await cancelled())) {
                await markCancelled();
                return undefined;
              }
              await recordRunEvent("llm_round", {
                round: nextRound,
                model: upstreamModel,
                channelType: channel.type,
                stream: false,
                startedAt: new Date(followupStartedAt).toISOString(),
                finishedAt: new Date().toISOString(),
                durationMs: Math.max(0, Date.now() - followupStartedAt),
                messageCount: conversation.length,
                toolCount: toolPayload.length,
                status: "error",
                error: error instanceof Error ? error.message : String(error),
              });
              throw error;
            }
            if (!followupResponse.ok) {
              // Report the count that actually applied: assistant runs get their own.
              const attempts = mode === "assistant" || mode === "agent_group"
                ? Math.max(1, Number(pluginConfig.assistantRetryAttempts) || 10)
                : Math.max(1, Number(pluginConfig.retryAttempts) || 5);
              const errMsg = `upstream request failed (${followupResponse.status}) after ${attempts} attempts`;
              await recordRunEvent("llm_round", {
                round: nextRound,
                model: upstreamModel,
                channelType: channel.type,
                stream: false,
                startedAt: new Date(followupStartedAt).toISOString(),
                finishedAt: new Date().toISOString(),
                durationMs: Math.max(0, Date.now() - followupStartedAt),
                messageCount: conversation.length,
                toolCount: toolPayload.length,
                status: "error",
                error: errMsg,
              });
              throw new Error(errMsg);
            }
            const followupData = await followupResponse.json().catch(() => ({}));
            const next = adapters.parse(channel.type, followupData);
            const nextUsage = extractTokenUsage(followupData);
            const followupFinishedAt = Date.now();
            const stepResult: AgentModelStep = {
              content: next?.content ?? "",
              toolCalls: next?.toolCalls ?? [],
              reasoning: next?.reasoning,
              operations: next?.operations,
              finishReason: next?.finishReason || "stop",
              inputTokens: Number(next?.inputTokens || nextUsage.inputTokens || 0),
              outputTokens: Number(next?.outputTokens || nextUsage.outputTokens || 0),
              cachedInputTokens: Number(next?.cachedInputTokens || nextUsage.cachedInputTokens || 0),
              cacheWriteInputTokens: Number(nextUsage.cacheWriteInputTokens || 0),
              cacheWrite1hInputTokens: Number(nextUsage.cacheWrite1hInputTokens || 0),
            };
            await recordRunEvent("llm_round", {
              round: nextRound,
              model: upstreamModel,
              channelType: channel.type,
              stream: false,
              startedAt: new Date(followupStartedAt).toISOString(),
              finishedAt: new Date(followupFinishedAt).toISOString(),
              durationMs: Math.max(0, followupFinishedAt - followupStartedAt),
              inputTokens: stepResult.inputTokens,
              outputTokens: stepResult.outputTokens,
              cachedInputTokens: stepResult.cachedInputTokens,
              finishReason: stepResult.finishReason,
              messageCount: conversation.length,
              toolCount: toolPayload.length,
              contentLength: stepResult.content.length,
              toolCallCount: stepResult.toolCalls.length,
              reasoningLength: stepResult.reasoning?.length ?? 0,
              status: "ok",
            });
            return stepResult;
          },
        });
        content = turn.content;
        finishReason = turn.finishReason;
        const toolCallDetails = liveCalls;
        inputTokens = turn.inputTokens;
        outputTokens = turn.outputTokens;
        cachedInputTokens = turn.cachedInputTokens;
        cacheWriteInputTokens = turn.cacheWriteInputTokens;
        cacheWrite1hInputTokens = turn.cacheWrite1hInputTokens;
        const round = turn.rounds;
        // A stop request may have landed while the last round was in flight; the
        // run must not come back to life as `completed` after that.
        if (runController.signal.aborted || (await cancelled())) {
          await markCancelled();
          return cancelledResult();
        }
        const finishedAt = new Date().toISOString();
        await db.update("advanced_chat_messages", { id: assistantMessageId, user_id: userId }, {
          session_id: sessionId,
          user_id: userId,
          role: "assistant",
          content,
          content_parts: JSON.stringify(contentParts),
          tool_calls: JSON.stringify(toolCallDetails),
          records: JSON.stringify(conversationRecords(contentParts, toolCallDetails, [], liveOperations)),
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_input_tokens: cachedInputTokens,
          sort_order: prior.length + 1,
          created_at: finishedAt,
          updated_at: finishedAt,
        });
        await db.create("advanced_chat_run_events", {
          run_id: runId,
          session_id: sessionId,
          user_id: userId,
          seq: (runEventSeq += 1),
          event: "completed",
          payload: JSON.stringify({
            content,
            content_parts: contentParts,
            finish_reason: finishReason,
            tool_call_details: toolCallDetails,
          }),
          created_at: finishedAt,
        });
        await db.update(
          "advanced_chat_runs",
          { id: runId, user_id: userId },
          {
            tool_calls: toolCallDetails.length,
            current_round: round,
            status: "completed",
            status_message: "",
            assistant_message_id: assistantMessageId,
            tool_call_details: JSON.stringify(toolCallDetails),
            first_token_ms: firstTokenMS,
            first_token_count: firstTokenCount,
            finished_at: finishedAt,
            updated_at: finishedAt,
          },
        );
        await db.update(
          "advanced_chat_sessions",
          { id: sessionId, user_id: userId },
          { updated_at: finishedAt, model_name: modelName },
        );
        await ctx.emit("advanced-chat.usage", {
          userId,
          modelName,
          inputTokens,
          outputTokens,
          cachedInputTokens,
          cacheWriteInputTokens,
          cacheWrite1hInputTokens,
          inputIncludesCache,
          metadata: { sessionId, runId, channelId: Number(selected.channel.id), modelConfigId: Number(selected.config.id) },
        }).catch(() => undefined);
        emit("done", {
          // Carried so the client can say a turn paused at the round budget instead of
          // presenting an unfinished task as a finished one.
          finish_reason: finishReason,
          message: { id: assistantMessageId, content, content_parts: contentParts, records: conversationRecords(contentParts, toolCallDetails, [], liveOperations) },
          tool_call_details: toolCallDetails,
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_input_tokens: cachedInputTokens,
        });
        // Published after `done`, so the browser has finished the turn before a
        // listener can start the next one.
        await ctx
          .emit("advanced-chat.run-completed", {
            userId,
            sessionId,
            runId,
            mode,
            finishReason,
            content,
            userMessage: String(
              input.messages[input.messages.length - 1]?.content ?? "",
            ),
            awaitingUser: runAwaitsUser(toolCallDetails),
          } satisfies ChatRunCompletion)
          .catch(() => undefined);
        return {
          sessionId,
          runId,
          message: {
            id: assistantMessageId,
            role: "assistant",
            content,
            tool_calls: toolCallDetails,
          },
          finishReason,
          inputTokens,
          outputTokens,
          cachedInputTokens,
        };
      }
    },
  };
  ctx.registerComponent("advanced-chat", service);
  registerAdvancedChatRoutes(ctx, service);
}
