import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { channelIDForModel, groupModelsByChannel } from "../lib/model-groups"
import { workspacePickerCanGoUp, workspacePickerIsDriveRoot, workspacePickerIsWindows, workspacePickerParentPath } from "../lib/workspace-picker"
import { formatMessageClock, formatMessageMoment, messageTimeLocale } from "../lib/message-time"
import {
  contextContentFromBlocks,
  conversationRecords,
  mergeConversationOperations,
  mergeConversationTools,
  readConversationRecords,
  toolCallToOperation,
  type ConversationComposerBlock,
  type ConversationOperation,
  type ConversationRecord,
} from "../../src/conversation-records"
import { OperationGroup } from "../components/chat/OperationTimeline"
import { Collapse } from "../components/chat/Collapse"
import { ConversationHistoryRail } from "../components/chat/ConversationHistoryRail"
import { toolActivityKind, toolActivitySummary } from "../lib/tool-activity"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createPortal } from "react-dom"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { Activity, Archive, ArchiveRestore, ArrowDown, ArrowUp, ArrowUpDown, BookOpen, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Clock, Cloud, Coins, Copy, Eraser, Ellipsis, FileDiff, FileText, Folder, FolderOpen, GitBranch, Globe, HardDrive, List, ListFilter, ListTodo, Loader2, MessageCircleQuestion, MessageSquarePlus, Monitor, Paperclip, Pencil, Plus, Quote, RefreshCw, RotateCcw, Search, Send, Server, Settings, Shield, ShieldCheck, SlidersHorizontal, Sparkles, TerminalSquare, Trash2, TriangleAlert, Upload, User, Wrench, X } from "lucide-react"
import { api, apiURL, getAuthToken, isDesktopTarget } from "@/lib/api"
import { composerCommands, subscribeComposerCommands, type DashboardComposerCommand } from "@velocelab/dashboard/frontend"
import { useI18n, type TranslationKey } from "@/lib/i18n"
import type { PublicSettings } from "@/lib/public-settings"
import { withPublicSettingsDefaults } from "@/lib/public-settings"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@/components/ui/context-menu"
import { CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { PageInlineSlot, PageTitleSlot } from "@/components/layout/PageTitleSlot"
import { useToast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { notificationEnabled, sendWebNotification } from "@/lib/desktop-notifications"
import { DashboardSlot } from "@/lib/slots"
import type { ChatSlotData } from "../slots"

interface UpstreamChannelCatalog {
  id: number
  name: string
  models: string[]
}

interface ChatToolCall {
  id: string
  round?: number
  name: string
  server?: string
  tool?: string
  status: string
  arguments?: Record<string, unknown>
  result?: string
}



interface ChatContentPart {
  round?: number
  content: string
}

type SessionTaskStatus = "pending" | "in_progress" | "completed" | "skipped"

interface SessionTask {
  id: string
  position: number
  title: string
  description?: string
  status: SessionTaskStatus
  note?: string
}

const SESSION_TASK_TOOL_NAMES = new Set(["tasks_plan", "tasks_update", "tasks_list"])
const ASK_USER_TOOL_NAME = "ask_user"

const CHAT_TOOL_GROUP_KEYS = ["workspace", "web", "tasks", "ask_user", "memory"] as const
type ChatToolGroupKey = typeof CHAT_TOOL_GROUP_KEYS[number]
/** A mention starts a word, and Chinese sentences are written without spaces. */
const mentionPattern = /(?:^|[^\w@\/])@([^\s]*)$/
/** A slash command begins a word anywhere in the message. */
const slashPattern = /(?:^|\s)\/([^\s]*)$/

type SlashCommand = { id: string; label: string; name: string; hint: string; icon: typeof Paperclip; kind: "action" | "block"; contributed?: DashboardComposerCommand }

function slashCommands(language: string, contributed: DashboardComposerCommand[] = []): SlashCommand[] {
  const builtins: SlashCommand[] = language === "zh"
    ? [
        { id: "file", label: "文件", name: "file", hint: "上传文件到当前消息", icon: Paperclip, kind: "block" },
        { id: "stored-file", label: "选择附件", name: "files", hint: "从文件库选择已上传附件", icon: FileText, kind: "block" },
        { id: "compact", label: "压缩会话", name: "compact", hint: "压缩以上对话内容", icon: Sparkles, kind: "action" },
      ]
    : [
        { id: "file", label: "File", name: "file", hint: "Upload a file to this message", icon: Paperclip, kind: "block" },
        { id: "stored-file", label: "Choose attachment", name: "files", hint: "Choose an uploaded attachment", icon: FileText, kind: "block" },
        { id: "compact", label: "Compact session", name: "compact", hint: "Compact the conversation above", icon: Sparkles, kind: "action" },
      ]
  return [...builtins, ...contributed.map((command): SlashCommand => ({
    id: command.id, name: command.name, label: command.label, hint: command.hint || "",
    icon: command.icon as typeof Paperclip || Wrench, kind: command.kind, contributed: command,
  }))]
}

function chatToolGroupItems(copy: ChatCopy): { key: ChatToolGroupKey; label: string; hint: string }[] {
  return [
    { key: "workspace", label: copy.toolGroupWorkspace, hint: copy.toolGroupWorkspaceHint },
    { key: "web", label: copy.toolGroupWeb, hint: copy.toolGroupWebHint },
    { key: "tasks", label: copy.toolGroupTasks, hint: copy.toolGroupTasksHint },
    { key: "ask_user", label: copy.toolGroupAskUser, hint: copy.toolGroupAskUserHint },
    { key: "memory", label: copy.toolGroupMemory, hint: copy.toolGroupMemoryHint },
  ]
}

function normalizeDisabledToolGroups(value: unknown): ChatToolGroupKey[] {
  if (!Array.isArray(value)) {
    return []
  }
  const groups: ChatToolGroupKey[] = []
  for (const item of value) {
    if (typeof item === "string" && (CHAT_TOOL_GROUP_KEYS as readonly string[]).includes(item) && !groups.includes(item as ChatToolGroupKey)) {
      groups.push(item as ChatToolGroupKey)
    }
  }
  return groups
}

interface AskUserPromptOption {
  label: string
  description?: string
}

interface AskUserPromptData {
  question: string
  options: AskUserPromptOption[]
  allowCustom: boolean
  multiSelect: boolean
}

function parseAskUserPrompt(result: string): AskUserPromptData | null {
  let raw: unknown
  try {
    raw = JSON.parse(result)
  } catch {
    return null
  }
  if (!raw || typeof raw !== "object") {
    return null
  }
  const record = raw as Record<string, unknown>
  const question = typeof record.question === "string" ? record.question.trim() : ""
  if (!question) {
    return null
  }
  const options: AskUserPromptOption[] = []
  if (Array.isArray(record.options)) {
    for (const item of record.options) {
      if (!item || typeof item !== "object") {
        continue
      }
      const option = item as Record<string, unknown>
      const label = typeof option.label === "string" ? option.label.trim() : ""
      if (!label) {
        continue
      }
      options.push({ label, description: typeof option.description === "string" ? option.description : undefined })
    }
  }
  return {
    question,
    options,
    allowCustom: record.allow_custom !== false,
    multiSelect: record.multi_select === true,
  }
}

function askUserPromptFromToolCalls(toolCalls: ChatToolCall[] | undefined): AskUserPromptData | null {
  if (!toolCalls || toolCalls.length === 0) {
    return null
  }
  for (let index = toolCalls.length - 1; index >= 0; index--) {
    const call = toolCalls[index]
    if (call.name === ASK_USER_TOOL_NAME && call.status === "ok" && typeof call.result === "string") {
      const prompt = parseAskUserPrompt(call.result)
      if (prompt) {
        return prompt
      }
    }
  }
  return null
}

function normalizeSessionTasks(value: unknown): SessionTask[] | null {
  if (!value || typeof value !== "object" || !Array.isArray((value as { tasks?: unknown }).tasks)) {
    return null
  }
  const tasks: SessionTask[] = []
  for (const item of (value as { tasks: unknown[] }).tasks) {
    if (!item || typeof item !== "object") {
      continue
    }
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === "string" ? raw.id : ""
    const title = typeof raw.title === "string" ? raw.title.trim() : ""
    if (!id || !title) {
      continue
    }
    const status = typeof raw.status === "string" && ["pending", "in_progress", "completed", "skipped"].includes(raw.status)
      ? raw.status as SessionTaskStatus
      : "pending"
    tasks.push({
      id,
      position: typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : tasks.length + 1,
      title,
      description: typeof raw.description === "string" ? raw.description : undefined,
      status,
      note: typeof raw.note === "string" ? raw.note : undefined,
    })
  }
  tasks.sort((a, b) => a.position - b.position)
  return tasks
}

function sessionTasksFromToolCall(name: unknown, status: unknown, result: unknown): SessionTask[] | null {
  if (typeof name !== "string" || !SESSION_TASK_TOOL_NAMES.has(name) || status !== "ok" || typeof result !== "string") {
    return null
  }
  try {
    return normalizeSessionTasks(JSON.parse(result))
  } catch {
    return null
  }
}

interface ChatMessage {
  id: string
  user_id?: number
  role: "user" | "assistant"
  content: string
  content_parts?: ChatContentPart[]
  records?: ConversationRecord[]
  created_at: string
  updated_at?: string
  processing_duration_ms?: number
  input_tokens?: number
  output_tokens?: number
  cached_input_tokens?: number
  tool_calls?: ChatToolCall[]
  composer_blocks?: ConversationComposerBlock[]
}

const EMPTY_CHAT_MESSAGES: ChatMessage[] = []
const EMPTY_CHAT_LIST: never[] = []

interface ChatSession {
  id: string
  folder_id?: string
  workspace_id?: string
  title: string
  messages: ChatMessage[]
  archived?: boolean
  sort_order?: number
  run_mode: ChatRunMode
  latest_run?: ChatRun
  agent_id?: string
  agent_group_id?: string
  skill_ids: string[]
  mcp_server_ids: string[]
	knowledge_base_ids: string[]
  connector_device_id?: string
  connector_workspace_path?: string
  cloud_sandbox_id?: string
  connector_auto_approve: boolean
  connector_approval_mode: ConnectorApprovalMode
  connector_windows_shell?: "cmd" | "pwsh"
  connector_command_prefixes: string[]
  model_name?: string
  user_channel_id?: number
  max_tokens?: number
  temperature?: number | null
  reasoning_effort?: string
  auto_compress_context: boolean
  disabled_tool_groups: ChatToolGroupKey[]
  created_at: string
  updated_at: string
}

interface ChatWorkspace {
  id: string
  name: string
  device_id: string
  path: string
  location?: string
}

function normalizeChatWorkspace(value: unknown): ChatWorkspace | null {
  if (!isRecord(value)) return null
  const id = stringFromUnknown(value.id)
  const name = stringFromUnknown(value.name).trim()
  if (!id || !name) return null
  return {
    id,
    name,
    device_id: stringFromUnknown(value.device_id),
    path: stringFromUnknown(value.path),
    location: stringFromUnknown(value.location),
  }
}

function workspaceFolderName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).at(-1) || "Workspace"
}

interface CloudSandboxOption {
  id: string
  name: string
  image: string
  status: string
}


interface ChatRun {
  id: string
  session_id: string
  assistant_message_id: string
  mode: ChatRunMode
  status: string
  status_message?: string
  current_round?: number
  error_message?: string
  tool_calls?: number
  tool_call_details?: ChatToolCall[]
  first_token_ms?: number
  first_token_count?: number
  created_at?: string
  updated_at?: string
  started_at?: string
  finished_at?: string
}

interface AgentWorkMessage {
  role: "user" | "assistant" | "tool" | "system" | string
  content: string
  status?: string
  tool?: string
  created_at?: string
}

interface AgentWorkStatus {
  agent_id: string
  agent_name: string
  agent_type: string
  group_id: string
  group_name: string
  status: string
  working: boolean
  updated_at?: string
  messages: AgentWorkMessage[]
}

interface AgentWorkConnectorTask {
  id: string
  device_id: string
  device_name: string
  action: string
  status: string
  workspace_path: string
  workspace_unrestricted?: boolean
  payload: Record<string, unknown>
  result?: string
  error_message?: string
  created_at: string
  updated_at?: string
  started_at?: string
  finished_at?: string
}

interface AgentWorkResponse {
  run_id: string
  session_id: string
  group_id: string
  group_name: string
  agents: AgentWorkStatus[]
  connector_tasks: AgentWorkConnectorTask[]
}

interface ChatAgent {
  id: string
  name: string
  prompt: string
  default_model: string
  user_channel_id?: number
  stream: boolean
	knowledge_base_ids: string[]
  created_at: string
  updated_at: string
}

interface ChatSkill {
  id: string
  name: string
  description: string
}

interface ChatAgentGroupAgent {
  id: string
  name: string
  type: "chief" | "worker" | "critic" | "reviewer" | string
}

interface ChatAgentGroup {
  id: string
  name: string
  agents: ChatAgentGroupAgent[]
}

interface MCPServer {
  id: string
  name: string
  type?: "http" | "connector" | string
  url?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  enabled: boolean
  request_mode: "backend" | "frontend" | string
}

interface ConnectorTypeInfo {
  id: string
  label: { zh: string; en: string }
  auto_connect: boolean
  creatable: boolean
  capabilities: string[]
}

interface ConnectorDevice {
  id: string
  name: string
  remark?: string
  hostname?: string
  os?: string
  arch?: string
  version?: string
  kind?: "cli" | "desktop" | string
  desktop_instance_id?: string
  status: string
  online: boolean
  last_seen_at?: string
}

interface ConnectorApprovalTask {
  id: string
  device_id: string
  device_name: string
  run_id: string
  action: string
  workspace_path: string
  payload: Record<string, unknown>
  created_at: string
}



interface WorkspaceDirectories {
  path: string
  directories: Array<{ name: string; path: string; kind?: "drive" }>
}

interface WorkspaceFileEntries {
  path: string
  entries: Array<{ name: string; path: string; type: string; size: number }>
}

interface TaskFileChange {
  path: string
  additions: number
  deletions: number
  entries: ReplacementEntry[]
  content?: string
}

interface TaskChangeSummary {
  files: TaskFileChange[]
  additions: number
  deletions: number
}

interface WorkspaceSkill {
  id: string
  name: string
  path: string
  content: string
  size: number
  truncated: boolean
}

interface AdvancedChatSettings {
  attachment_max_mb: number
  attachment_allowed_types: string[]
  file_storage_enabled: boolean
  file_storage_auto_save_images_enabled: boolean
  file_storage_auto_save_videos_enabled: boolean
  mcp_servers: MCPServer[]
  builtin_mcp_servers: MCPServer[]
  custom_mcp_servers: MCPServer[]
  assistant_mode_enabled: boolean
  assistant_mcp_tools_enabled: boolean
  assistant_connector_list_files_enabled: boolean
  assistant_connector_read_file_enabled: boolean
  assistant_connector_write_file_enabled: boolean
  assistant_connector_replace_text_enabled: boolean
  assistant_connector_run_command_enabled: boolean
  assistant_connector_web_search_enabled: boolean
  connector_approval_agent_id: string
}

interface ChatAttachment {
  id: string
  storage_id?: string
  name: string
  type: string
  size: number
  text?: string
  binary?: boolean
  truncated?: boolean
}

interface ParsedMessageAttachment {
  name: string
  type: string
  sizeLabel: string
  storageID?: string
  body: string
  truncated: boolean
  binary: boolean
}

interface StoredFile {
  id: string
  name: string
  type: string
  size: number
  source: string
  text_available: boolean
  created_at: string
  updated_at: string
}

interface StoredFileListResponse {
  files: StoredFile[]
}

interface StoredFileContent {
  id: string
  text: string
  binary: boolean
  truncated: boolean
}

interface ChatKnowledgeBase { id: string; name: string; description: string; vectorized: boolean }

interface EnterpriseSharedPool {
  id: number
  scope_type: "task" | "department" | string
  name: string
  department_id?: number
  task_id?: number
}

interface EnterprisePoolDevice {
  external_device_id: string
}

type ChatRunMode = "chat" | "assistant" | "agent_group"
// The approval level is a value chat stores and shows; what it *means* belongs
// to the connector device plugin (`@velocelab/connector`, `@velocelab/device-local`,
// `@velocelab/device-ssh`). `manual` is a retired name for the sandbox bargain.
type ConnectorApprovalMode = "sandbox" | "full_access" | "assistant"
type SessionConfigTab = "basic" | "advanced" | "skills" | "knowledge" | "mcp" | "device"
type SessionCapabilityPicker = "skills" | "knowledge" | "mcp" | null
type AttachmentTarget = "composer" | "editor"
type WorkspacePickerTarget = "session" | "pending" | "new_workspace"
type SessionGroupMode = "workspace" | "list"
type SessionSortMode = "recent" | "manual"
type SessionArchiveFilter = "hide" | "all" | "only"

interface ChatStoreKeys {
  sessions: string
  selectedSession: string
  model: string
  userChannel: string
}

interface ParsedSSEEvent {
  type: string
  payload: any
}

const selectedAgentStoreKey = "windypear.advanced_chat.selected_agent.v1"
const recentAgentStoreKey = "windypear.advanced_chat.recent_agents.v1"
const sessionGroupModeStorageKey = "windypear.chat.session_group_mode.v1"
const sessionSortModeStorageKey = "windypear.chat.session_sort_mode.v1"
const sessionArchiveFilterStorageKey = "windypear.chat.session_archive_filter.v1"
const defaultAgentID = "default"
const agentsQueryKey = ["advanced-chat-agents"] as const
const skillsQueryKey = ["advanced-chat-skills"] as const
const advancedSessionsQueryKey = ["advanced-chat-sessions"] as const
const advancedWorkspacesQueryKey = ["advanced-chat-workspaces"] as const
const advancedFilesQueryKey = ["advanced-chat-files"] as const
const connectorDevicesQueryKey = ["advanced-chat-connector-devices"] as const
const connectorTypesQueryKey = ["advanced-chat-connector-types"] as const
/** Action names the connector type of `kind` answers; empty when unknown. */
function connectorTypeCapabilities(types: ConnectorTypeInfo[], kind?: string) {
  return types.find((type) => type.id === kind)?.capabilities || []
}
const connectorApprovalsQueryKey = (runID: string) => ["advanced-chat-connector-approvals", runID] as const
const agentWorkQueryKey = (runID: string) => ["advanced-chat-agent-work", runID] as const
const agentGroupsQueryKey = ["advanced-chat-agent-groups"] as const
const defaultAdvancedChatSettings: AdvancedChatSettings = {
  attachment_max_mb: 10,
  attachment_allowed_types: ["text/plain", "text/markdown", "application/json", "text/csv", "image/png", "image/jpeg", "application/pdf"],
  file_storage_enabled: true,
  file_storage_auto_save_images_enabled: true,
  file_storage_auto_save_videos_enabled: true,
  mcp_servers: [],
  builtin_mcp_servers: [],
  custom_mcp_servers: [],
  assistant_mode_enabled: true,
  assistant_mcp_tools_enabled: true,
  assistant_connector_list_files_enabled: true,
  assistant_connector_read_file_enabled: true,
  assistant_connector_write_file_enabled: true,
  assistant_connector_replace_text_enabled: true,
  assistant_connector_run_command_enabled: true,
  assistant_connector_web_search_enabled: true,
  connector_approval_agent_id: "",
}

const chatStoreKeys: ChatStoreKeys = {
    sessions: "windypear.advanced_chat.sessions.v1",
    selectedSession: "windypear.advanced_chat.selected_session.v1",
    model: "windypear.advanced_chat.model.v1",
    userChannel: "windypear.advanced_chat.user_channel_id.v1",
}

type SessionRowActions = {
  select: (sessionID: string) => void
  requestDelete: (session: ChatSession) => void
  rename: (session: ChatSession) => void
  regenerate: (session: ChatSession) => void
  moveToWorkspace: (sessionID: string) => void
  clearMessages: (session: ChatSession) => void
  archive: (session: ChatSession) => void
  unarchive: (session: ChatSession) => void
}

/**
 * Memoised because the sidebar re-renders whenever the page does, and a run
 * commits around sixty times a second. Each row is a Radix context menu plus a
 * delete button, so rebuilding twenty of them per frame was the most expensive
 * part of the sidebar that has nothing to do with the streaming text. Every
 * prop is a primitive, a stable reference, or the session itself, so only the
 * row belonging to the session that actually changed re-renders.
 */
const SessionSidebarRow = memo(function SessionSidebarRow({
  session,
  isActive,
  isSharedRow,
  isAdvanced,
  language,
  copy,
  regenerating,
  actions,
  manualSort,
  dragging,
  dragOver,
  indent,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  session: ChatSession
  isActive: boolean
  isSharedRow: boolean
  isAdvanced: boolean
  language: ReturnType<typeof useI18n>["language"]
  copy: ChatCopy
  regenerating: boolean
  actions: SessionRowActions
  manualSort: boolean
  dragging: boolean
  dragOver: boolean
  indent: number
  onDragStart: (sessionID: string) => void
  onDragOver: (sessionID: string) => void
  onDrop: (draggedID: string, targetID: string) => void
  onDragEnd: () => void
}) {
  // A row cached from an older server still carries SQLite's 1/0.
  const archived = session.archived === true || Number(session.archived) === 1
  const archiveLabel = archived
    ? (language === "zh" ? "取消归档" : "Unarchive")
    : (language === "zh" ? "归档" : "Archive")
  const item = <div
    draggable={manualSort && !isSharedRow}
    onDragStart={(event) => {
      if (!manualSort || isSharedRow) return
      event.dataTransfer.effectAllowed = "move"
      event.dataTransfer.setData("text/plain", session.id)
      onDragStart(session.id)
    }}
    onDragOver={(event) => {
      if (!manualSort || isSharedRow) return
      event.preventDefault()
      event.dataTransfer.dropEffect = "move"
      onDragOver(session.id)
    }}
    onDrop={(event) => {
      if (!manualSort || isSharedRow) return
      event.preventDefault()
      const draggedID = event.dataTransfer.getData("text/plain")
      if (draggedID) onDrop(draggedID, session.id)
    }}
    onDragEnd={onDragEnd}
    style={indent > 0 ? { marginLeft: indent * 14 } : undefined}
    className={cn(
      "group relative grid min-h-6 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 rounded-md border border-transparent px-1.5 py-0.5 transition-colors",
      isActive ? "border-primary/40 bg-primary/15 shadow-sm before:absolute before:bottom-1 before:left-0 before:top-1 before:w-0.5 before:rounded-r before:bg-primary" : "hover:bg-muted",
      manualSort && !isSharedRow && "cursor-grab",
      dragging && "opacity-40",
      dragOver && !dragging && "border-primary/50 bg-primary/10"
    )}
    onContextMenu={(event) => event.stopPropagation()}
  >
    <button type="button" className="min-w-0 text-left" onClick={() => actions.select(session.id)}>
      <div className="flex min-w-0 items-center gap-1.5">
        {/* The same spinner a running tool shows, so "this conversation is working"
            reads the same wherever it appears; a rotating refresh arrow looked like
            a button that had been pressed. */}
        {isRunActive(session.latest_run) && <Loader2 size={13} className="shrink-0 animate-spin text-primary" aria-label={language === "zh" ? "任务运行中" : "Task running"} />}
        <div className={cn("truncate text-xs font-medium", isActive ? "text-primary" : "text-foreground")}>{session.title || copy.untitledSession}</div>
        {archived && (
          <span className="shrink-0 rounded-sm bg-muted px-1 py-0.5 text-[10px] font-normal text-muted-foreground">
            {language === "zh" ? "已归档" : "Archived"}
          </span>
        )}
      </div>
    </button>
    {!isSharedRow && (
      <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={(event) => { event.stopPropagation(); (archived ? actions.unarchive : actions.archive)(session) }}
          title={archiveLabel}
          aria-label={archiveLabel}
        >
          {archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
        </Button>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={(event) => { event.stopPropagation(); actions.requestDelete(session) }} title={copy.deleteSession} aria-label={copy.deleteSession}>
          <Trash2 size={13} />
        </Button>
      </div>
    )}
  </div>
  if (isSharedRow) {
    return item
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{item}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onSelect={() => (archived ? actions.unarchive : actions.archive)(session)}>
          {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
          {archiveLabel}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.rename(session)}>{copy.customTitle}</ContextMenuItem>
        <ContextMenuItem disabled={!isAdvanced || regenerating} onSelect={() => actions.regenerate(session)}>
          {regenerating ? copy.regeneratingTitle : copy.regenerateTitle}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.moveToWorkspace(session.id)}><FolderOpen size={14} />{language === "zh" ? "移动到工作区" : "Move to workspace"}</ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.clearMessages(session)}><Eraser size={14} />{language === "zh" ? "清空消息" : "Clear messages"}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

/**
 * How often buffered assistant text is committed while a run streams.
 *
 * Every commit re-renders the conversation and re-parses the message as
 * markdown, and a fast model can emit far more tokens than a screen can show.
 * Roughly twelve commits a second still reads as smooth typing while cutting
 * that work by most of it; the first token of a burst is never delayed.
 */
const assistantTextFlushMs = 80

/**
 * `Date.parse` on an ISO string is not free, and the session list sorts and
 * groups on every streaming commit. Parsing each distinct timestamp once keeps
 * that work out of the frame budget.
 */
const sessionTimeCache = new Map<string, number>()
function sessionTimestamp(session: ChatSession): number {
  const raw = session.updated_at || session.created_at
  if (!raw) {
    return NaN
  }
  const cached = sessionTimeCache.get(raw)
  if (cached !== undefined) {
    return cached
  }
  const parsed = Date.parse(raw)
  if (sessionTimeCache.size > 4096) {
    sessionTimeCache.clear()
  }
  sessionTimeCache.set(raw, parsed)
  return parsed
}

const Chat = memo(function Chat({
  tabPath,
  tabId,
  isPrimaryPane = true,
  isActive = true,
  visible = true,
}: {
  tabPath?: string
  tabId?: string
  isPrimaryPane?: boolean
  isActive?: boolean
  visible?: boolean
} = {}) {
  const isAdvanced = true
  const isDesktop = isDesktopTarget()
  const storeKeys = chatStoreKeys
  const queryClient = useQueryClient()
  const routerNavigate = useNavigate()
  const location = useLocation()
  const initialSessionID = useMemo(() => {
    if (!isAdvanced) return ""
    if (tabPath) {
      return sessionIDFromAdvancedChatPath(tabPath.split("?")[0])
    }
    return sessionIDFromAdvancedChatPath(location.pathname)
  }, [])
  const [virtualSessionID, setVirtualSessionID] = useState(initialSessionID)
  useEffect(() => {
    if (!isAdvanced || !tabPath) return
    const clean = tabPath.split("?")[0]
    const sid = sessionIDFromAdvancedChatPath(clean)
    if (sid) {
      setVirtualSessionID((cur) => (cur === sid ? cur : sid))
    } else if (tabPath.includes("new_session=1")) {
      setVirtualSessionID("")
    }
  }, [isAdvanced, tabPath])
  const navigate = (to: string | number, options?: { replace?: boolean }) => {
    if (
      isAdvanced &&
      typeof to === "string" &&
      (to === "/chat" || to.startsWith("/chat/session/") || to.startsWith("/chat?"))
    ) {
      const clean = to.split("?")[0]
      const sid = sessionIDFromAdvancedChatPath(clean)
      // When an empty "New" tab creates its first session (or replaces its own path),
      // bind the session to this exact tab in-place instead of hijacking another split pane.
      if (tabId && (options?.replace || (sid && (!virtualSessionID || virtualSessionID === sid)))) {
        setVirtualSessionID(sid)
        window.dispatchEvent(
          new CustomEvent("veloce:framework-update-tab-path", {
            detail: { tabId, path: to, sessionId: sid },
          }),
        )
        return
      }
      if (!tabId) {
        setVirtualSessionID(sid)
      }
      window.dispatchEvent(
        new CustomEvent("veloce:framework-open-tab", {
          detail: { path: to, sessionId: sid },
        }),
      )
      return
    }
    routerNavigate(to as any, options)
  }
  useEffect(() => {
    if (!isAdvanced) return
    const onSelectSession = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; tabId?: string }>).detail
      if (detail?.tabId && tabId && detail.tabId !== tabId) return
      const activeId = (window as unknown as { __veloceActiveTabId?: string }).__veloceActiveTabId
      if (!detail?.tabId && tabId && activeId && activeId !== tabId) return
      setVirtualSessionID(String(detail?.sessionId ?? ""))
    }
    window.addEventListener("veloce:framework-select-session", onSelectSession)
    return () => window.removeEventListener("veloce:framework-select-session", onSelectSession)
  }, [isAdvanced, tabId])
  const routeSessionID = isAdvanced ? virtualSessionID : ""
  const effectiveSearch = tabPath && tabPath.includes("?") ? `?${tabPath.split("?")[1]}` : location.search
  const requestedAgentID = isAdvanced ? new URLSearchParams(effectiveSearch).get("agent_id") || "" : ""
  const newSessionRequest = isAdvanced ? new URLSearchParams(effectiveSearch).get("new_session") || "" : ""
  const { language, t } = useI18n()
  const { data: currentUser } = useQuery<{ username?: string; email?: string }>({
    queryKey: ["me"],
    queryFn: async () => (await api.get("/user/me")).data,
  })
  const { data: publicSettingsData } = useQuery<PublicSettings>({ queryKey: ["public-settings"], queryFn: async () => (await api.get("/public/settings")).data })
  const enterpriseMode = String(withPublicSettingsDefaults(publicSettingsData).system_mode).toLowerCase() === "enterprise"
  const copy = useMemo(() => buildChatCopy(t), [t])
	const knowledgeCopy = language === "zh" ? { label: "知识库", manage: "管理知识库", empty: "未添加知识库", select: "选择已向量化的知识库", add: "添加" } : { label: "Knowledge bases", manage: "Manage knowledge bases", empty: "No knowledge bases added", select: "Select a vectorized knowledge base", add: "Add" }
  const fileCopy = useMemo(() => (language === "zh" ? zhFileAttachmentCopy : enFileAttachmentCopy), [language])
  const agentGroupCopy = useMemo(() => (language === "zh" ? zhAgentGroupCopy : enAgentGroupCopy), [language])
  const approvalModeCopy = useMemo(() => (language === "zh" ? zhConnectorApprovalModeCopy : enConnectorApprovalModeCopy), [language])
  const newSessionGreeting = `${greetingForHour(language)}${currentUser?.username ? `${language === "zh" ? "，" : language === "ja" ? "、" : ", "}${currentUser.username}` : ""}`
  const recentAgentsLabel = language === "zh" ? "最近助理" : language === "ja" ? "最近のアシスタント" : "Recent assistants"
  const workspaceEditorCopy = language === "zh" ? { openInVSCode: "在 VS Code 中打开", openVSCodeFailed: "无法在 VS Code 中打开工作区" } : { openInVSCode: "Open in VS Code", openVSCodeFailed: "Failed to open the workspace in VS Code" }
  const workspacePickerCopy = useMemo(() => (language === "zh" ? zhWorkspacePickerCopy : enWorkspacePickerCopy), [language])
  const taskChangeCopy = useMemo(() => (language === "zh" ? zhTaskChangeCopy : enTaskChangeCopy), [language])
  const sessionSidebarCopy = useMemo(() => (language === "zh" ? zhSessionSidebarCopy : enSessionSidebarCopy), [language])
  const { error, success } = useToast()
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [draftSession, setDraftSession] = useState<ChatSession>(() => createSession())
  const [storedActiveSessionID, setStoredActiveSessionID] = useState(() => localStorage.getItem(storeKeys.selectedSession) || "")
  const activeSessionID = isAdvanced ? routeSessionID : storedActiveSessionID
  const setActiveSessionID = (sessionID: string) => {
    if (!isAdvanced) {
      setStoredActiveSessionID(sessionID)
    }
  }
  const [modelName, setModelName] = useState(() => localStorage.getItem(storeKeys.model) || "")
  const [selectedUserChannelID, setSelectedUserChannelID] = useState(() => Number(localStorage.getItem(storeKeys.userChannel) || 0))
  const [selectedAgentID, setSelectedAgentID] = useState(() => (isAdvanced ? localStorage.getItem(selectedAgentStoreKey) || "" : ""))
  const [recentAgentIDs, setRecentAgentIDs] = useState(() => (isAdvanced ? readRecentAgentIDs() : []))
  const [isConfigOpen, setIsConfigOpen] = useState(false)
  const [isAgentWorkOpen, setIsAgentWorkOpen] = useState(false)
  const [selectedWorkAgentID, setSelectedWorkAgentID] = useState("")
  const [, setIsSessionsSidebarOpen] = useState(false)
  const [desktopSessionsSidebarHost, setDesktopSessionsSidebarHost] = useState<HTMLElement | null>(null)
  const [visibleSessionCount, setVisibleSessionCount] = useState(20)
  const [sessionGroupMode, setSessionGroupMode] = useState<SessionGroupMode>(readSessionGroupMode)
  const [sessionSortMode, setSessionSortMode] = useState<SessionSortMode>(readSessionSortMode)
  const [sessionArchiveFilter, setSessionArchiveFilter] = useState<SessionArchiveFilter>(readSessionArchiveFilter)
  const [draggingSessionID, setDraggingSessionID] = useState("")
  const [dragOverSessionID, setDragOverSessionID] = useState("")
  const [newWorkspaceDialogOpen, setNewWorkspaceDialogOpen] = useState(false)
  const [newWorkspaceName, setNewWorkspaceName] = useState("")
  const [newWorkspaceDeviceID, setNewWorkspaceDeviceID] = useState("")
  const [newWorkspacePath, setNewWorkspacePath] = useState("")
  const [configTab, setConfigTab] = useState<SessionConfigTab>("basic")
  const [pendingAgentID, setPendingAgentID] = useState("")
  const [sessionCapabilityPicker, setSessionCapabilityPicker] = useState<SessionCapabilityPicker>(null)
  const [pendingConnectorDeviceID, setPendingConnectorDeviceID] = useState("")
  const [pendingConnectorWorkspace, setPendingConnectorWorkspace] = useState("")
  const [pendingCloudSandboxID, setPendingCloudSandboxID] = useState("")
  const [savingConnectorShell, setSavingConnectorShell] = useState(false)
  const [pendingConnectorWindowsShell, setPendingConnectorWindowsShell] = useState<"cmd" | "pwsh">("cmd")
  const [pendingConnectorApprovalMode, setPendingConnectorApprovalMode] = useState<ConnectorApprovalMode>("sandbox")
  const [pendingConnectorCommandPrefixes, setPendingConnectorCommandPrefixes] = useState("")
  const [isWorkspacePickerOpen, setIsWorkspacePickerOpen] = useState(false)
  const [isPickingWorkspaceFolder, setIsPickingWorkspaceFolder] = useState(false)
  const [workspacePickerDeviceID, setWorkspacePickerDeviceID] = useState("")
  const [workspacePickerPath, setWorkspacePickerPath] = useState("")
  const [workspacePickerTarget, setWorkspacePickerTarget] = useState<WorkspacePickerTarget>("session")
  const [isTaskChangesOpen, setIsTaskChangesOpen] = useState(false)
  const [selectedTaskChangePath, setSelectedTaskChangePath] = useState("")
  const [markdownFilePath, setMarkdownFilePath] = useState("")
  const [markdownFileContent, setMarkdownFileContent] = useState("")
  const [markdownFileLoading, setMarkdownFileLoading] = useState(false)
  const [workspaceSkills, setWorkspaceSkills] = useState<WorkspaceSkill[]>([])
  const [isRefreshingWorkspaceSkills, setIsRefreshingWorkspaceSkills] = useState(false)
  const [decidingConnectorTaskID, setDecidingConnectorTaskID] = useState("")
  const [prompt, setPromptState] = useState("")
  const promptRef = useRef("")
  const [composerBlocks, setComposerBlocks] = useState<ConversationComposerBlock[]>([])
  const [registeredComposerCommands, setRegisteredComposerCommands] = useState(() => composerCommands())
  const [slashMenuOpen, setSlashMenuOpen] = useState(false)
  const [slashMenuIndex, setSlashMenuIndex] = useState(0)
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false)
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [isFilePickerOpen, setIsFilePickerOpen] = useState(false)
  const [sessionPendingDeletion, setSessionPendingDeletion] = useState<ChatSession | null>(null)
  const [workspacePendingDeletion, setWorkspacePendingDeletion] = useState<ChatWorkspace | null>(null)
  const [sessionPendingClear, setSessionPendingClear] = useState<ChatSession | null>(null)
  const [chatForkEnabled, setChatForkEnabled] = useState(false)
  const [isUploadingAttachments, setIsUploadingAttachments] = useState(false)
  const [selectingFileID, setSelectingFileID] = useState("")
  const [messageSelectionMenu, setMessageSelectionMenu] = useState<{ text: string } | null>(null)
  const [regeneratingTitleSessionID, setRegeneratingTitleSessionID] = useState("")
  const [renamingSession, setRenamingSession] = useState<ChatSession | null>(null)
  const [renamedTitle, setRenamedTitle] = useState("")
  const [isCustomReasoningDialogOpen, setIsCustomReasoningDialogOpen] = useState(false)
  const [customReasoningDraft, setCustomReasoningDraft] = useState("")
  const requestsRef = useRef(new Map<string, { controller: AbortController; stream: boolean }>())
  const [requests, setRequests] = useState(() => new Map(requestsRef.current))
  const [stoppingRunID, setStoppingRunID] = useState("")
  const [, setProcessingTick] = useState(0)
  const beginRequest = (sessionID: string, stream = false) => {
    requestsRef.current.get(sessionID)?.controller.abort()
    const controller = new AbortController()
    requestsRef.current.set(sessionID, { controller, stream })
    setRequests(new Map(requestsRef.current))
    return controller
  }
  const finishRequest = (sessionID: string, controller: AbortController) => {
    if (requestsRef.current.get(sessionID)?.controller !== controller) return
    requestsRef.current.delete(sessionID)
    setRequests(new Map(requestsRef.current))
  }
  const handledNewSessionRequestRef = useRef("")
  const observedTaskRunStatesRef = useRef<Map<string, { runID: string; status: string }>>(new Map())
  const hasObservedTaskRunStatesRef = useRef(false)
  const notifiedConnectorApprovalTaskIDsRef = useRef(new Set<string>())
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const messagesViewportRef = useRef<HTMLDivElement | null>(null)
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerFileInputRef = useRef<HTMLInputElement | null>(null)
  const [chatHeaderActionsHost, setChatHeaderActionsHost] = useState<HTMLElement | null>(null)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)
  const [sessionTasks, setSessionTasks] = useState<SessionTask[]>([])
  const [isTaskPlanOpen, setIsTaskPlanOpen] = useState(true)
  const [editingMessageID, setEditingMessageID] = useState("")
  const [editingText, setEditingText] = useState("")
  const [editingAttachments, setEditingAttachments] = useState<ChatAttachment[]>([])
  const [filePickerTarget, setFilePickerTarget] = useState<AttachmentTarget>("composer")
  const [selectedSharedPoolID, setSelectedSharedPoolID] = useState("")
  const [loadingSharedSessionID, setLoadingSharedSessionID] = useState("")
  const [sharedSessionID, setSharedSessionID] = useState("")
  const [sharedSessionPoolID, setSharedSessionPoolID] = useState("")
  const [loadedSharedSession, setLoadedSharedSession] = useState<ChatSession | null>(null)
  const [workspaceSelectionOpen, setWorkspaceSelectionOpen] = useState(false)
  const [workspaceMoveSessionID, setWorkspaceMoveSessionID] = useState("")
  const [workspaceRenameTarget, setWorkspaceRenameTarget] = useState<ChatWorkspace | null>(null)
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("")
  const [workspaceCreateForSessionID, setWorkspaceCreateForSessionID] = useState("")

  useEffect(() => subscribeComposerCommands(() => setRegisteredComposerCommands(composerCommands())), [])

  const setPrompt = (next: string | ((current: string) => string)) => {
    const value = typeof next === "function" ? next(promptRef.current) : next
    promptRef.current = value
    setPromptState(value)
    const textarea = composerTextareaRef.current
    if (textarea && textarea.value !== value) {
      textarea.value = value
      requestAnimationFrame(() => {
        if (composerTextareaRef.current !== textarea) return
        textarea.style.height = "32px"
        textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 32), 160)}px`
      })
    }
  }

  useEffect(() => {
    if (!isPrimaryPane) {
      setDesktopSessionsSidebarHost(null)
      return
    }
    const existing = document.getElementById("chat-sessions-sidebar-slot")
    if (existing) {
      setDesktopSessionsSidebarHost(existing)
      return
    }
    const observer = new MutationObserver(() => {
      const found = document.getElementById("chat-sessions-sidebar-slot")
      if (found) {
        setDesktopSessionsSidebarHost(found)
        observer.disconnect()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [isPrimaryPane])
  const { data: catalog = EMPTY_CHAT_LIST } = useQuery<UpstreamChannelCatalog[]>({
    queryKey: ["catalog"],
    queryFn: async () => {
      const res = await api.get("/user/catalog")
      return Array.isArray(res.data) ? res.data.map(normalizeCatalogItem) : []
    },
  })

  const { data: agents = EMPTY_CHAT_LIST, isFetched: agentsFetched } = useQuery<ChatAgent[]>({
    queryKey: agentsQueryKey,
    // This used to be disabled, so the picker stayed empty unless some other
    // page happened to load the list first — "选择代理" showed nothing, and the
    // default agent could not be chosen at all.
    enabled: isAdvanced,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/agents")
      return Array.isArray(res.data)
        ? res.data.map(normalizeAgent).filter((agent): agent is ChatAgent => Boolean(agent))
        : []
    },
  })

  const { data: skills = EMPTY_CHAT_LIST } = useQuery<ChatSkill[]>({
    queryKey: skillsQueryKey,
    enabled: isAdvanced,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/skills")
      return Array.isArray(res.data)
        ? res.data.map(normalizeSkill).filter((skill): skill is ChatSkill => Boolean(skill))
        : []
    },
  })

  const { data: advancedSettings } = useQuery<AdvancedChatSettings>({
    queryKey: ["advanced-chat-user-settings"],
    enabled: isAdvanced,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/settings")
      return normalizeAdvancedChatSettings(res.data)
    },
  })

  const { data: knowledgeBases = EMPTY_CHAT_LIST } = useQuery<ChatKnowledgeBase[]>({
    queryKey: ["knowledge-bases"],
    enabled: isAdvanced,
    queryFn: async () => normalizeKnowledgeBases((await api.get("/user/advanced-chat/knowledge-bases")).data).filter((base) => base.vectorized),
  })

  const { data: sharedPools = EMPTY_CHAT_LIST } = useQuery<EnterpriseSharedPool[]>({
    queryKey: ["enterprise-shared-pools", "chat"],
    enabled: isAdvanced && enterpriseMode,
    queryFn: async () => {
      const res = await api.get("/user/enterprise/shared-pools")
      const items = isRecord(res.data) && Array.isArray(res.data.pools) ? res.data.pools : []
      return items.map(normalizeSharedPool).filter((pool): pool is EnterpriseSharedPool => Boolean(pool))
    },
  })

  const selectedSharedPool = useMemo(
    () => sharedPools.find((pool) => String(pool.id) === selectedSharedPoolID),
    [selectedSharedPoolID, sharedPools]
  )

  const { data: sharedPoolSessions = EMPTY_CHAT_LIST } = useQuery<ChatSession[]>({
    queryKey: ["enterprise-shared-pool-sessions", selectedSharedPoolID],
    enabled: isAdvanced && enterpriseMode && Boolean(selectedSharedPoolID),
    queryFn: async () => {
      const res = await api.get(`/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/sessions`)
      const items = isRecord(res.data) && Array.isArray(res.data.sessions) ? res.data.sessions : []
      return items.map(normalizeSession).filter((session): session is ChatSession => Boolean(session))
    },
  })

  const {
    data: serverSessions = EMPTY_CHAT_LIST,
    isFetched: serverSessionsFetched,
    refetch: refetchAdvancedSessions,
  } = useQuery<ChatSession[]>({
    queryKey: advancedSessionsQueryKey,
    enabled: isAdvanced,
    refetchInterval: isPrimaryPane ? 4000 : false,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/sessions")
      return Array.isArray(res.data) ? res.data.map(normalizeSession).filter((session): session is ChatSession => Boolean(session)) : []
    },
  })

  const { data: workspaces = EMPTY_CHAT_LIST, refetch: refetchWorkspaces } = useQuery<ChatWorkspace[]>({
    queryKey: advancedWorkspacesQueryKey,
    enabled: isAdvanced,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspaces")
      return Array.isArray(res.data) ? res.data.map(normalizeChatWorkspace).filter((item): item is ChatWorkspace => Boolean(item)) : []
    },
  })

  const { data: connectorDevices = EMPTY_CHAT_LIST } = useQuery<ConnectorDevice[]>({
    queryKey: connectorDevicesQueryKey,
    enabled: isAdvanced,
    refetchInterval: isPrimaryPane ? 10000 : false,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/devices")
      return Array.isArray(res.data) ? res.data.map(normalizeConnectorDevice).filter((device): device is ConnectorDevice => Boolean(device)) : []
    },
  })

  const { data: connectorTypes = EMPTY_CHAT_LIST } = useQuery<ConnectorTypeInfo[]>({
    queryKey: connectorTypesQueryKey,
    enabled: isAdvanced,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/connector-types")
      return Array.isArray(res.data) ? res.data.map(normalizeConnectorType).filter((entry): entry is ConnectorTypeInfo => Boolean(entry)) : []
    },
  })

  const { data: cloudSandboxes = EMPTY_CHAT_LIST } = useQuery<CloudSandboxOption[]>({
    queryKey: ["chat-cloud-sandboxes"],
    enabled: false,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/cloud-sandboxes")
      if (!Array.isArray(res.data)) {
        return []
      }
      return res.data.flatMap((item: unknown) => {
        if (!isRecord(item)) {
          return []
        }
        const id = stringFromUnknown(item.id)
        if (!id) {
          return []
        }
        return [{
          id,
          name: stringFromUnknown(item.name) || id,
          image: stringFromUnknown(item.image) || "",
          status: stringFromUnknown(item.status) || "",
        }]
      })
    },
  })

  const modelOptions = useMemo(() => uniqueModels(catalog), [catalog])
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionID) || (loadedSharedSession?.id === activeSessionID ? loadedSharedSession : undefined),
    [sessions, activeSessionID, loadedSharedSession]
  )
  // `sessions` gets a new array on every streaming commit while only the active
  // session is a new object, so normalising the list wholesale rebuilt every
  // message of every session per frame. Reuse the last result per session.
  const normalizedSessionCache = useRef(new WeakMap<ChatSession, ChatSession>())
  const displaySessions = useMemo(
    () => sessions.map((session) => {
      const cached = normalizedSessionCache.current.get(session)
      if (cached) return cached
      const normalized = normalizeRuntimeSession(session)
      normalizedSessionCache.current.set(session, normalized)
      return normalized
    }),
    [sessions]
  )
  const filteredSessions = useMemo(
    () => displaySessions.filter((session) => {
      const archived = session.archived === true || Number(session.archived) === 1
      if (sessionArchiveFilter === "only") {
        return archived
      }
      if (sessionArchiveFilter === "hide") {
        return !archived
      }
      return true
    }),
    [displaySessions, sessionArchiveFilter]
  )
  const orderedSessions = useMemo(() => {
    const next = [...filteredSessions]
    if (sessionSortMode === "manual") {
      // Sessions created before manual ordering existed have sort_order 0, so
      // creation time is the tiebreaker and new rows start at the end.
      next.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || sessionTimestamp(a) - sessionTimestamp(b))
    } else {
      next.sort((a, b) => sessionTimestamp(b) - sessionTimestamp(a))
    }
    return next
  }, [filteredSessions, sessionSortMode])
  const visibleSessionGroups = useMemo(() => {
    type SessionListGroup = { label: string; sessions: ChatSession[]; workspaceId?: string }
    const sessions = orderedSessions.slice(0, visibleSessionCount)
    const groups: SessionListGroup[] = []
    if (sessionGroupMode === "list") {
      if (sessions.length > 0) {
        groups.push({ label: "", sessions })
      }
      return groups
    }

    const workspaceByID = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
    const noWorkspaceLabel = language === "zh" ? "未选择工作区" : "No workspace"
    if (sessionGroupMode === "workspace") {
      for (const session of sessions) {
        const workspace = workspaceByID.get(session.workspace_id || "")
        const key = session.workspace_id || "__no_workspace__"
        const group = groups.find((item) => (item.workspaceId || "__no_workspace__") === key)
        if (group) {
          group.sessions.push(session)
        } else {
          groups.push({ label: workspace?.name || noWorkspaceLabel, sessions: [session], workspaceId: session.workspace_id })
        }
      }
      // An empty workspace still belongs in the list. Deriving the groups from
      // sessions alone hid a newly created workspace until something was
      // started in it, which also left no row to rename or delete it from.
      for (const workspace of workspaces) {
        if (!groups.some((group) => group.workspaceId === workspace.id)) {
          groups.push({ label: workspace.name, sessions: [], workspaceId: workspace.id })
        }
      }
      return groups
    }

    const unassigned = sessions.filter((session) => !session.workspace_id || !workspaceByID.has(session.workspace_id))
    if (unassigned.length > 0) {
      groups.push({ label: noWorkspaceLabel, sessions: unassigned })
    }
    return groups
  }, [language, orderedSessions, sessionGroupMode, visibleSessionCount, workspaces])

  // Manual order is a drag over the rendered list. The order is global, so a
  // drop inside one workspace never moves a row out of another workspace.
  const reorderSessionsRef = useRef<(draggedID: string, targetID: string) => void>(() => {})
  reorderSessionsRef.current = (draggedID, targetID) => {
    if (sessionSortMode !== "manual" || !draggedID || !targetID || draggedID === targetID) {
      return
    }
    const dragged = sessions.find((session) => session.id === draggedID)
    const target = sessions.find((session) => session.id === targetID)
    if (!dragged || !target) {
      return
    }
    if (sessionGroupMode !== "list" && (dragged.workspace_id || "") !== (target.workspace_id || "")) {
      return
    }
    const order = orderedSessions.map((session) => session.id)
    const from = order.indexOf(draggedID)
    const to = order.indexOf(targetID)
    if (from < 0 || to < 0) {
      return
    }
    order.splice(from, 1)
    order.splice(to, 0, draggedID)
    const positions = new Map(order.map((id, index) => [id, index]))
    setSessions((current) => current.map((session) => {
      const position = positions.get(session.id)
      return position === undefined ? session : { ...session, sort_order: position }
    }))
    void api.put("/user/advanced-chat/session-order", { ids: order }).catch((err) => {
      error(apiErrorMessage(err, language === "zh" ? "会话排序保存失败" : "Could not save the session order"))
      void refetchAdvancedSessions()
    })
  }
  const handleReorderSessions = useCallback((draggedID: string, targetID: string) => reorderSessionsRef.current(draggedID, targetID), [])
  const handleDragStartSession = useCallback((id: string) => {
    setDraggingSessionID(id)
    setDragOverSessionID("")
  }, [])
  const handleDragOverSession = useCallback((id: string) => {
    setDragOverSessionID((current) => (current === id ? current : id))
  }, [])
  const handleDragEndSession = useCallback(() => {
    setDraggingSessionID("")
    setDragOverSessionID("")
  }, [])
  const currentSessionRaw = activeSession || (isAdvanced && routeSessionID ? undefined : draftSession)
  const currentSession = useMemo(
    () => currentSessionRaw ? normalizeRuntimeSession(currentSessionRaw) : undefined,
    [currentSessionRaw]
  )
  const isSharedSession = Boolean(currentSession?.id && currentSession.id === sharedSessionID && sharedSessionPoolID)
  const currentMessages = currentSession?.messages || EMPTY_CHAT_MESSAGES
  const latestMessage = currentMessages[currentMessages.length - 1]
  const welcomeSuggestions = useMemo(
    () => welcomeSuggestionsFor(language, currentSession?.id || draftSession.id),
    [currentSession?.id, draftSession.id, language]
  )
  const recentAgents = useMemo(() => {
    if (!isAdvanced) {
      return []
    }
    const agentIDsFromSessions = [...displaySessions]
      .filter((session) => session.messages.length > 0 && Boolean(session.agent_id))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .map((session) => session.agent_id || "")
    const seen = new Set<string>()
    return [...recentAgentIDs, ...agentIDsFromSessions]
      .filter((agentID) => {
        if (!agentID || seen.has(agentID)) return false
        seen.add(agentID)
        return true
      })
      .map((agentID) => agents.find((agent) => agent.id === agentID))
      .filter((agent): agent is ChatAgent => Boolean(agent))
      .slice(0, 5)
  }, [agents, displaySessions, isAdvanced, recentAgentIDs])

  useEffect(() => {
    if (!isDesktopTarget()) {
      return
    }
    const title = (currentSession?.title || copy.untitledSession).trim()
    window.parent?.postMessage({ type: "veloce-desktop-tab-title", title }, "*")
  }, [copy.untitledSession, currentSession?.title])

  const latestMessageSignal = useMemo(() => {
    const calls = latestMessage?.tool_calls
    const lastCall = calls?.length ? calls[calls.length - 1] : undefined
    return [
      currentSession?.id || "",
      currentMessages.length,
      latestMessage?.id || "",
      latestMessage?.content?.length || 0,
      calls?.length || 0,
      lastCall?.id || "",
      lastCall?.status || "",
      lastCall?.result?.length || 0,
    ].join("|")
  }, [currentSession?.id, currentMessages.length, latestMessage?.id, latestMessage?.content?.length, latestMessage?.tool_calls])
  const currentAdvancedSettings = useMemo<AdvancedChatSettings>(
    () => ({ ...defaultAdvancedChatSettings, ...(advancedSettings ?? {}) }),
    [advancedSettings]
  )
  const { data: storedFilesResponse } = useQuery<StoredFileListResponse | StoredFile[]>({
    queryKey: advancedFilesQueryKey,
    enabled: isAdvanced && currentAdvancedSettings.file_storage_enabled,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/files")
      return normalizeStoredFilesResponse(res.data)
    },
  })
  const storedFiles = Array.isArray(storedFilesResponse) ? storedFilesResponse : storedFilesResponse?.files || []
  const { data: sharedPoolFiles = EMPTY_CHAT_LIST } = useQuery<StoredFile[]>({
    queryKey: ["enterprise-shared-pool-files", selectedSharedPoolID],
    enabled: isAdvanced && enterpriseMode && Boolean(selectedSharedPoolID),
    queryFn: async () => {
      const res = await api.get(`/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/files`)
      const items = isRecord(res.data) && Array.isArray(res.data.files) ? res.data.files : []
      return items.map(normalizeStoredFile).filter((file): file is StoredFile => Boolean(file))
    },
  })
  const { data: sharedPoolDevices = EMPTY_CHAT_LIST, isFetched: sharedPoolDevicesFetched } = useQuery<EnterprisePoolDevice[]>({
    queryKey: ["enterprise-shared-pool-devices", sharedSessionPoolID],
    enabled: isAdvanced && enterpriseMode && Boolean(sharedSessionPoolID),
    queryFn: async () => {
      const res = await api.get(`/user/enterprise/shared-pools/${encodeURIComponent(sharedSessionPoolID)}/devices`)
      if (!isRecord(res.data) || !Array.isArray(res.data.devices)) {
        return []
      }
      return res.data.devices.filter(isRecord).flatMap((device): EnterprisePoolDevice[] => {
        const externalDeviceID = stringFromUnknown(device.external_device_id)
        return externalDeviceID ? [{ external_device_id: externalDeviceID }] : []
      })
    },
  })
  const selectableStoredFiles = selectedSharedPoolID ? sharedPoolFiles : storedFiles
  const assistantModeEnabled = !isAdvanced || currentAdvancedSettings.assistant_mode_enabled
  const assistantConnectorToolsEnabled =
    currentAdvancedSettings.assistant_connector_list_files_enabled ||
    currentAdvancedSettings.assistant_connector_read_file_enabled ||
    currentAdvancedSettings.assistant_connector_write_file_enabled ||
    currentAdvancedSettings.assistant_connector_replace_text_enabled ||
    currentAdvancedSettings.assistant_connector_run_command_enabled ||
    currentAdvancedSettings.assistant_connector_web_search_enabled
  const selectedAgent = useMemo(() => {
    if (!isAdvanced) {
      return undefined
    }
    const agentID = currentSession?.agent_id || defaultAgentID
    return agents.find((agent) => agent.id === agentID)
  }, [currentSession?.agent_id, agents, isAdvanced])
  /**
   * The default agent is stored under the name the Go implementation gave it
   * ("Default"), which says nothing in a Chinese UI. Show the translated name
   * until the user renames it, then show their name.
   */
  const agentDisplayName = (agent: ChatAgent) =>
    agent.id === defaultAgentID && agent.name === "Default"
      ? t("chat.defaultAgent")
      : agent.name || agent.id
  const activeRunMode: ChatRunMode = isAdvanced && assistantModeEnabled ? currentSession?.run_mode || "chat" : "chat"
  const activeRun = isAdvanced ? currentSession?.latest_run : undefined
  const isActiveRunRunning = isRunActive(activeRun)
  const activeRunID = activeRun?.id || ""
  const request = currentSession && requests.get(currentSession.id)
  const isSending = Boolean(request)
  const isStreamActive = request?.stream === true
  const isStopping = Boolean(stoppingRunID && stoppingRunID === activeRunID)
  const isProcessingLive = isSending || isActiveRunRunning
  // Ticking a counter re-renders once a second; the elapsed time itself is read
  // from the clock during render so the first frame is already correct.
  useEffect(() => {
    if (!isProcessingLive || !visible) {
      return
    }
    const timer = window.setInterval(() => setProcessingTick((tick) => tick + 1), 1000)
    return () => window.clearInterval(timer)
  }, [isProcessingLive, visible])
  const liveProcessingUserMessageIndex = isProcessingLive ? lastUserMessageIndex(currentMessages) : -1
  const taskChangeMessage = useMemo(() => {
    if (activeRun?.assistant_message_id) {
      const activeMessage = currentMessages.find((message) => message.id === activeRun.assistant_message_id)
      if (activeMessage) {
        return activeMessage
      }
    }
    return [...currentMessages].reverse().find((message) => message.role === "assistant")
  }, [activeRun?.assistant_message_id, currentMessages])
  const taskChangeSummary = useMemo(
    () => taskChangeSummaryFromToolCalls(taskChangeMessage?.tool_calls?.length ? taskChangeMessage.tool_calls : activeRun?.tool_call_details || []),
    [activeRun?.tool_call_details, taskChangeMessage?.tool_calls]
  )
  useEffect(() => {
    const openLocalFile = (event: Event) => {
      const activeId = (window as unknown as { __veloceActiveTabId?: string }).__veloceActiveTabId
      if (tabId && activeId && activeId !== tabId) return
      const path = (event as CustomEvent<string>).detail
      const root = currentSession?.connector_workspace_path || ""
      const deviceID = currentSession?.connector_device_id || ""
      if (!root || !deviceID || typeof path !== "string") return
      const normalized = resolveMarkdownWorkspacePath(root, path)
      if (!normalized) return
      setMarkdownFilePath(normalized)
      setMarkdownFileContent("")
      setMarkdownFileLoading(true)
      setIsTaskChangesOpen(true)
      const changedFile = taskChangeSummary.files.find((file) => normalizeWorkspacePath(file.path) === normalizeWorkspacePath(normalized))
      setSelectedTaskChangePath(changedFile?.path || normalized)
      void api.get("/explorer/read", { params: { device_id: deviceID, workspace_path: root, path: normalized } })
        .then(({ data }) => setMarkdownFileContent(typeof data?.content === "string" ? data.content : ""))
        .catch((cause) => error(apiErrorMessage(cause, copy.sendFailed)))
        .finally(() => setMarkdownFileLoading(false))
    }
    window.addEventListener("advanced-chat:open-local-markdown-link", openLocalFile)
    return () => window.removeEventListener("advanced-chat:open-local-markdown-link", openLocalFile)
  }, [copy.sendFailed, currentSession?.connector_device_id, currentSession?.connector_workspace_path, isActive, taskChangeSummary.files])
  useEffect(() => {
    if (!taskChangeSummary.files.some((file) => file.path === selectedTaskChangePath)) {
      setSelectedTaskChangePath(taskChangeSummary.files[0]?.path || "")
    }
  }, [selectedTaskChangePath, taskChangeSummary.files])
  const showAgentWorkStatus = isAdvanced && activeRunMode === "agent_group"
  const { data: agentWork } = useQuery<AgentWorkResponse | undefined>({
    queryKey: agentWorkQueryKey(activeRunID),
    enabled: showAgentWorkStatus && Boolean(activeRunID) && (isAgentWorkOpen || isActiveRunRunning),
    refetchInterval: isActiveRunRunning ? 1000 : false,
    queryFn: async () => {
      const res = await api.get(`/user/advanced-chat/runs/${encodeURIComponent(activeRunID)}/agent-work`)
      return normalizeAgentWorkResponse(res.data)
    },
  })
  const {
    data: pendingConnectorApprovals = EMPTY_CHAT_LIST,
    refetch: refetchConnectorApprovals,
  } = useQuery<ConnectorApprovalTask[]>({
    queryKey: connectorApprovalsQueryKey(activeRunID),
    enabled: isAdvanced && Boolean(activeRunID),
    refetchInterval: isActiveRunRunning ? 1500 : false,
    queryFn: async () => {
      const res = await api.get(`/user/advanced-chat/runs/${encodeURIComponent(activeRunID)}/connector-tasks/pending`)
      return Array.isArray(res.data)
        ? res.data.map(normalizeConnectorApprovalTask).filter((task): task is ConnectorApprovalTask => Boolean(task))
        : []
    },
  })
  useEffect(() => {
    if (!notificationEnabled("connectorApproval")) {
      return
    }
    for (const task of pendingConnectorApprovals) {
      if (notifiedConnectorApprovalTaskIDsRef.current.has(task.id)) {
        continue
      }
      notifiedConnectorApprovalTaskIDsRef.current.add(task.id)
      const action = task.action || (language === "zh" ? "操作" : "action")
      const deviceName = task.device_name || (language === "zh" ? "连接器" : "Connector")
      const workspace = `\n${connectorApprovalTaskSubtitle(task)}`
      // A notification is easy to approve without reading, so an escalation says
      // so in the body instead of looking like an ordinary command.
      const escalation = connectorApprovalEscalation(task)
        ? `\n⚠ ${copy.escalationApprovalHint}`
        : ""
      void sendWebNotification({ title: language === "zh" ? "需要审批" : "Approval required", body: language === "zh" ? `${deviceName} 请求执行 ${action}${workspace}${escalation}` : `${deviceName} requests ${action}${workspace}${escalation}`, tag: `connector-approval:${task.id}`, url: "/chat" })
    }
  }, [copy, isDesktop, language, pendingConnectorApprovals])
  const activeModelName = isAdvanced ? currentSession?.model_name || selectedAgent?.default_model || modelName : modelName
  const selectedUserChannel = useMemo(
    () => catalog.find((channel) => channel.id === selectedUserChannelID) || catalog[0],
    [catalog, selectedUserChannelID]
  )
  // The model picker lists models grouped by the upstream channel that serves
  // them, so a model is chosen together with the channel it comes from.
  const modelChannelGroups = useMemo(
    () => groupModelsByChannel(catalog, selectedUserChannelID, activeModelName),
    [activeModelName, catalog, selectedUserChannelID]
  )
  const mcpServers = useMemo(() => {
    if (currentAdvancedSettings.mcp_servers.length > 0) {
      return currentAdvancedSettings.mcp_servers
    }
    return mergeMCPServers(currentAdvancedSettings.builtin_mcp_servers, currentAdvancedSettings.custom_mcp_servers)
  }, [currentAdvancedSettings])
  const enabledMCPServers = useMemo(
    () => currentAdvancedSettings.assistant_mcp_tools_enabled ? mcpServers.filter((server) => server.enabled) : [],
    [currentAdvancedSettings.assistant_mcp_tools_enabled, mcpServers]
  )
  const selectedSkills = useMemo(() => {
    const selectedIDs = currentSession?.skill_ids || []
    return skills.filter((skill) => selectedIDs.includes(skill.id))
  }, [currentSession?.skill_ids, skills])
  const availableSkillsToAdd = useMemo(() => {
    const selectedIDs = new Set(currentSession?.skill_ids || [])
    return skills.filter((skill) => !selectedIDs.has(skill.id))
  }, [currentSession?.skill_ids, skills])
	const sessionKnowledgeBases = useMemo(() => {
		const selectedIDs = new Set(currentSession?.knowledge_base_ids || [])
		return knowledgeBases.filter((base) => selectedIDs.has(base.id))
	}, [currentSession?.knowledge_base_ids, knowledgeBases])
	const availableKnowledgeBasesToAdd = useMemo(() => {
		const selectedIDs = new Set(currentSession?.knowledge_base_ids || [])
		return knowledgeBases.filter((base) => !selectedIDs.has(base.id))
	}, [currentSession?.knowledge_base_ids, knowledgeBases])
  const sessionMCPServers = useMemo(() => {
    const selectedIDs = new Set(currentSession?.mcp_server_ids || [])
    return enabledMCPServers.filter((server) => selectedIDs.has(server.id))
  }, [currentSession?.mcp_server_ids, enabledMCPServers])
  const availableMCPServersToAdd = useMemo(() => {
    const selectedIDs = new Set(currentSession?.mcp_server_ids || [])
    return enabledMCPServers.filter((server) => !selectedIDs.has(server.id))
  }, [currentSession?.mcp_server_ids, enabledMCPServers])
  const selectedConnectorDevice = useMemo(
    () => connectorDevices.find((device) => device.id === currentSession?.connector_device_id),
    [currentSession?.connector_device_id, connectorDevices]
  )
  const selectedCloudSandbox = useMemo(
    () => cloudSandboxes.find((sandbox) => sandbox.id === currentSession?.cloud_sandbox_id),
    [currentSession?.cloud_sandbox_id, cloudSandboxes]
  )
  const sharedPoolDeviceIDs = useMemo(() => new Set(sharedPoolDevices.map((device) => device.external_device_id)), [sharedPoolDevices])
  const selectableConnectorDevices = useMemo(
    () => assistantConnectorToolsEnabled
      ? (isSharedSession ? connectorDevices.filter((device) => sharedPoolDeviceIDs.has(device.id)) : connectorDevices)
      : EMPTY_CHAT_LIST,
    [assistantConnectorToolsEnabled, connectorDevices, isSharedSession, sharedPoolDeviceIDs]
  )
  const currentConnectorDeviceID = currentSession?.connector_device_id || ""
  const pendingConnectorOS = selectableConnectorDevices.find((device) => device.id === pendingConnectorDeviceID)?.os?.toLowerCase()
  const pendingConnectorIsWindows = pendingConnectorOS === "windows" || pendingConnectorOS === "win32"
  const currentConnectorDevice = connectorDevices.find((device) => device.id === currentConnectorDeviceID)
  const localDesktopConnectorDevice = useMemo(
    () => connectorDevices.find((device) => device.kind === "local"),
    [connectorDevices]
  )
  const isCurrentConnectorLocal = Boolean(
    isDesktop &&
    currentConnectorDevice?.kind === "local"
  )
  const canOpenWorkspaceInVSCode = Boolean(isAdvanced && isCurrentConnectorLocal && currentSession?.connector_workspace_path)
  const workspacePickerDevice = connectorDevices.find((device) => device.id === workspacePickerDeviceID)
  // A connector can offer its own folder window — the local one opens a native
  // dialog on the machine running the instance. Which connectors can is the
  // connector type's business, so it is read from the type table.
  const canPickFolderOnDevice = Boolean(workspacePickerDevice && connectorTypeCapabilities(connectorTypes, workspacePickerDevice.kind).includes("pick_directory"))
  const pickFolderOnDevice = async () => {
    if (!workspacePickerDeviceID || isPickingWorkspaceFolder) {
      return
    }
    setIsPickingWorkspaceFolder(true)
    try {
      const res = await api.post(`/user/advanced-chat/devices/${encodeURIComponent(workspacePickerDeviceID)}/pick-directory`, { path: workspacePickerPath })
      const picked = typeof res.data?.path === "string" ? res.data.path : ""
      if (res.data?.cancelled === true || !picked) {
        return
      }
      setWorkspacePickerPath(picked)
      await queryClient.invalidateQueries({ queryKey: ["advanced-chat-workspace-directories"] })
    } catch (err) {
      error(apiErrorMessage(err, workspacePickerCopy.pickFolderFailed))
    } finally {
      setIsPickingWorkspaceFolder(false)
    }
  }
  const workspaceDirectoriesQuery = useQuery<WorkspaceDirectories>({
    queryKey: ["advanced-chat-workspace-directories", workspacePickerDeviceID, workspacePickerPath],
    enabled: isWorkspacePickerOpen && Boolean(workspacePickerDeviceID),
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspace/directories", {
        params: {
          connector_device_id: workspacePickerDeviceID,
          path: workspacePickerPath,
        },
      })
      return normalizeWorkspaceDirectories(res.data)
    },
  })
  // A slash command begins a word, wherever that word happens to be. Anchoring it
  // to the first character meant the menu went dead the moment anything was typed
  // before it.
  const slashCommandMatch = slashPattern.exec(prompt)
  const slashCommandQuery = slashCommandMatch?.[1] ?? ""
  const mentionMatch = mentionPattern.exec(prompt)
  const mentionToken = mentionMatch?.[1] || ""
  const mentionSlash = mentionToken.lastIndexOf("/")
  const mentionDirectory = mentionSlash >= 0 ? mentionToken.slice(0, mentionSlash + 1) : ""
  const mentionFilter = mentionSlash >= 0 ? mentionToken.slice(mentionSlash + 1).toLowerCase() : mentionToken.toLowerCase()
  const mentionFilesQuery = useQuery<WorkspaceFileEntries>({
    queryKey: ["advanced-chat-workspace-mention-files", currentConnectorDeviceID, currentSession?.connector_workspace_path || "", mentionDirectory],
    enabled: isAdvanced && mentionMenuOpen && Boolean(currentConnectorDeviceID && currentSession?.connector_workspace_path),
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspace/files", { params: { connector_device_id: currentConnectorDeviceID, connector_workspace_path: currentSession?.connector_workspace_path || "", path: mentionDirectory || currentSession?.connector_workspace_path || "" } })
      return { path: String(res.data?.path || ""), entries: Array.isArray(res.data?.entries) ? res.data.entries : [] }
    },
  })
  const { data: agentGroups = EMPTY_CHAT_LIST, isFetching: isFetchingAgentGroups } = useQuery<ChatAgentGroup[]>({
    queryKey: agentGroupsQueryKey,
    enabled: isAdvanced,
    refetchInterval: isPrimaryPane ? 10000 : false,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/agent-groups")
      const rawGroups: unknown[] = Array.isArray(res.data?.groups) ? res.data.groups : Array.isArray(res.data) ? res.data : []
      return rawGroups.map(normalizeChatAgentGroup).filter((group): group is ChatAgentGroup => Boolean(group))
    },
  })
  const currentAgentGroup = useMemo(
    () => agentGroups.find((group) => group.id === currentSession?.agent_group_id),
    [agentGroups, currentSession?.agent_group_id]
  )
  const fallbackAgentWork = useMemo<AgentWorkResponse | undefined>(() => {
    if (!currentAgentGroup || activeRunMode !== "agent_group") {
      return undefined
    }
    return {
      run_id: activeRunID,
      session_id: currentSession?.id || "",
      group_id: currentAgentGroup.id,
      group_name: currentAgentGroup.name,
      agents: currentAgentGroup.agents.map((agent) => ({
        agent_id: agent.id,
        agent_name: agent.name,
        agent_type: agent.type || "worker",
        group_id: currentAgentGroup.id,
        group_name: currentAgentGroup.name,
        status: "idle",
        working: false,
        messages: [],
      })),
      connector_tasks: [],
    }
  }, [activeRunID, activeRunMode, currentAgentGroup, currentSession?.id])
  useEffect(() => {
    if (configTab === "device" && activeRunMode === "chat") {
      setConfigTab("basic")
    }
  }, [activeRunMode, configTab])

  useEffect(() => {
    localStorage.setItem(sessionGroupModeStorageKey, sessionGroupMode)
  }, [sessionGroupMode])

  useEffect(() => {
    localStorage.setItem(sessionSortModeStorageKey, sessionSortMode)
  }, [sessionSortMode])

  useEffect(() => {
    localStorage.setItem(sessionArchiveFilterStorageKey, sessionArchiveFilter)
    setVisibleSessionCount(20)
  }, [sessionArchiveFilter])

  const recentWorkspacePaths = useMemo(() => {
    if (!currentConnectorDeviceID) {
      return []
    }
    return uniqueStrings(
      displaySessions
        .filter((session) => session.connector_device_id === currentConnectorDeviceID && session.connector_workspace_path)
        .map((session) => session.connector_workspace_path || "")
    ).slice(0, 6)
  }, [currentConnectorDeviceID, displaySessions])

  useEffect(() => {
    if (isAdvanced) {
      return
    }
    localStorage.setItem(storeKeys.sessions, JSON.stringify(sessions))
  }, [isAdvanced, sessions, storeKeys.sessions])

  useEffect(() => {
    if (!isAdvanced || !serverSessionsFetched || serverSessions.length === 0) {
      return
    }
    setSessions((current) => mergeServerSessions(current, serverSessions, activeSessionID))
  }, [activeSessionID, isAdvanced, serverSessions, serverSessionsFetched])

  useEffect(() => {
    if (!isAdvanced || !notificationEnabled("taskCompleted")) {
      return
    }
    const nextStates = new Map<string, { runID: string; status: string }>()
    for (const session of sessions) {
      const run = session.latest_run
      if (!run?.status) {
        continue
      }
      const nextState = { runID: run.id, status: run.status }
      const previousState = observedTaskRunStatesRef.current.get(session.id)
      if (hasObservedTaskRunStatesRef.current && previousState && isRunActiveStatus(previousState.status) && run.status === "completed") {
        const sessionTitle = (session.title || copy.untitledSession).trim()
        const title = language === "zh" ? "任务已完成" : "Task complete"
        const body = language === "zh" ? `${sessionTitle} 已完成` : `${sessionTitle} is complete`
        const notificationID = [session.id, run.id || previousState.runID, run.finished_at || run.updated_at || run.status].join(":")
        void sendWebNotification({ title, body, tag: `task-completed:${notificationID}`, url: `/chat/session/${encodeURIComponent(session.id)}` })
      }
      nextStates.set(session.id, nextState)
    }
    observedTaskRunStatesRef.current = nextStates
    hasObservedTaskRunStatesRef.current = true
  }, [copy.untitledSession, isAdvanced, isDesktop, language, sessions])

  useEffect(() => {
    if (isAdvanced) {
      return
    }
    if (activeSessionID && !sessions.some((session) => session.id === activeSessionID) && sessions[0]) {
      setActiveSessionID(sessions[0].id)
      return
    }
    if (activeSessionID && sessions.length === 0) {
      setActiveSessionID("")
    }
  }, [activeSessionID, isAdvanced, sessions])

  useEffect(() => {
    if (isAdvanced) {
      return
    }
    if (activeSessionID) {
      localStorage.setItem(storeKeys.selectedSession, activeSessionID)
    } else {
      localStorage.removeItem(storeKeys.selectedSession)
    }
  }, [activeSessionID, isAdvanced, storeKeys.selectedSession])

  const messagesScrollElement = () => {
    if (messagesViewportRef.current) {
      return messagesViewportRef.current
    }
    const marker = messagesEndRef.current
    if (marker) {
      const main = marker.closest("main")
      if (main instanceof HTMLElement) {
        return main
      }
    }
    return (document.scrollingElement as HTMLElement | null) || document.documentElement
  }

  const messagesAtBottom = () => {
    const marker = messagesEndRef.current
    if (!marker) {
      return true
    }
    const container = messagesScrollElement()
    const markerBottom = marker.getBoundingClientRect().bottom
    const containerBottom = container === document.scrollingElement || container === document.documentElement
      ? window.innerHeight
      : container.getBoundingClientRect().bottom
    return markerBottom - containerBottom < 120
  }

  const scrollMessagesToLatest = (behavior: ScrollBehavior = "smooth") => {
    const container = messagesScrollElement()
    if (container === document.scrollingElement || container === document.documentElement) {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior })
    } else {
      container.scrollTo({ top: container.scrollHeight, behavior })
    }
    setShowJumpToLatest(false)
  }

  useEffect(() => {
    setShowJumpToLatest(false)
    requestAnimationFrame(() => scrollMessagesToLatest("auto"))
  }, [currentSession?.id])

  useEffect(() => {
    setSessionTasks([])
    setIsTaskPlanOpen(true)
    const sessionID = currentSession?.id
    if (!isAdvanced || !sessionID) {
      return
    }
    let cancelled = false
    api.get(`/user/advanced-chat/sessions/${encodeURIComponent(sessionID)}/tasks`)
      .then((res) => {
        if (!cancelled) {
          setSessionTasks(normalizeSessionTasks(res.data) || [])
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isAdvanced, currentSession?.id])

  // Assistant and agent-group runs surface tool calls through run polling
  // instead of the completion stream, so mirror task updates from there too.
  useEffect(() => {
    const details = activeRun?.tool_call_details
    if (!isAdvanced || !details || details.length === 0) {
      return
    }
    for (let index = details.length - 1; index >= 0; index--) {
      const call = details[index]
      const tasks = sessionTasksFromToolCall(call.name, call.status, call.result)
      if (tasks) {
        setSessionTasks(tasks)
        return
      }
    }
  }, [isAdvanced, activeRun?.tool_call_details])

  // The ask_user card is interactive only while the newest message is the
  // assistant's question; once the user answers, the reply becomes the last
  // message and the card disappears.
  const pendingAskUserPrompt = useMemo(() => {
    if (!isAdvanced || isStreamActive || isSending || isActiveRunRunning) {
      return null
    }
    const messages = currentSession?.messages || []
    const lastMessage = messages[messages.length - 1]
    if (!lastMessage || lastMessage.role !== "assistant") {
      return null
    }
    return askUserPromptFromToolCalls(lastMessage.tool_calls)
  }, [isAdvanced, isStreamActive, isSending, isActiveRunRunning, currentSession?.messages])

  useEffect(() => {
    const container = messagesScrollElement()
    const target: HTMLElement | Window = container === document.scrollingElement || container === document.documentElement
      ? window
      : container
    const handleScroll = () => setShowJumpToLatest(!messagesAtBottom())
    target.addEventListener("scroll", handleScroll, { passive: true })
    requestAnimationFrame(handleScroll)
    return () => target.removeEventListener("scroll", handleScroll)
  }, [currentSession?.id])

  useEffect(() => {
    if (!showJumpToLatest) {
      // Streaming updates can arrive for every token. Repeated smooth scrolls
      // queue animations faster than the browser can finish them and may leave
      // the last lines underneath the composer. Use an immediate correction
      // while a run is active and wait one more frame for markdown layout.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scrollMessagesToLatest(isStreamActive || isActiveRunRunning ? "auto" : "smooth")
        })
      })
    }
  }, [latestMessageSignal, showJumpToLatest, isStreamActive, isActiveRunRunning])

  useEffect(() => {
    if (!isAdvanced || !isPrimaryPane) {
      setChatHeaderActionsHost(null)
      return
    }
    setChatHeaderActionsHost(document.getElementById("chat-header-actions-slot"))
  }, [isAdvanced, isPrimaryPane])

  useEffect(() => {
    const textarea = composerTextareaRef.current
    if (!isAdvanced || !textarea) {
      return
    }
    textarea.style.height = "32px"
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 32), 160)}px`
  }, [currentSession?.id, currentSession?.messages.length, isAdvanced])

  useEffect(() => {
    if (modelName) {
      localStorage.setItem(storeKeys.model, modelName)
    }
  }, [modelName, storeKeys.model])

  useEffect(() => {
    if (!isAdvanced) {
      return
    }
    if (!selectedUserChannel && selectedUserChannelID !== 0) {
      setSelectedUserChannelID(0)
      return
    }
    if (!selectedUserChannelID && selectedUserChannel) {
      setSelectedUserChannelID(selectedUserChannel.id)
    }
  }, [isAdvanced, selectedUserChannel, selectedUserChannelID])

  useEffect(() => {
    if (isAdvanced && selectedUserChannelID) {
      localStorage.setItem(storeKeys.userChannel, String(selectedUserChannelID))
    }
  }, [isAdvanced, selectedUserChannelID, storeKeys.userChannel])

  useEffect(() => {
    if (!isAdvanced || !currentSession?.user_channel_id || currentSession.user_channel_id === selectedUserChannelID) {
      return
    }
    setSelectedUserChannelID(currentSession.user_channel_id)
  }, [currentSession?.id, currentSession?.user_channel_id, isAdvanced, selectedUserChannelID])

  useEffect(() => {
    if (!modelName && modelOptions.length > 0) {
      setModelName(modelOptions[0])
    }
  }, [modelName, modelOptions])

  useEffect(() => {
    if (!isAdvanced) {
      return
    }
    if (!agentsFetched) {
      return
    }
    if (selectedAgentID && agents.some((agent) => agent.id === selectedAgentID)) {
      localStorage.setItem(selectedAgentStoreKey, selectedAgentID)
      return
    }
    const defaultAgent = agents.find((agent) => agent.id === defaultAgentID) || agents[0]
    if (defaultAgent) {
      setSelectedAgentID(defaultAgent.id)
      localStorage.setItem(selectedAgentStoreKey, defaultAgent.id)
      return
    }
    setSelectedAgentID("")
    localStorage.removeItem(selectedAgentStoreKey)
  }, [agents, agentsFetched, isAdvanced, selectedAgentID])

  useEffect(() => {
    if (!isAdvanced || !agentsFetched || !currentSession || currentSession.agent_id) {
      return
    }
    const defaultAgent = agents.find((agent) => agent.id === defaultAgentID) || agents[0]
    if (!defaultAgent) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      agent_id: defaultAgent.id,
      model_name: session.model_name || defaultAgent.default_model || modelName || modelOptions[0] || "",
    }))
  }, [agents, agentsFetched, currentSession?.agent_id, currentSession?.id, isAdvanced, modelName, modelOptions])

  useEffect(() => {
    if (!isAdvanced || !requestedAgentID || !agentsFetched) {
      return
    }
    const agent = agents.find((item) => item.id === requestedAgentID)
    if (!agent) {
      navigate("/chat", { replace: true })
      return
    }
    const session = createSession({
      agentID: agent.id,
      modelName: modelName || agent.default_model || modelOptions[0] || "",
    })
    setDraftSession(session)
    setActiveSessionID("")
    setSelectedAgentID(agent.id)
    setIsSessionsSidebarOpen(false)
    setPrompt("")
    setAttachments([])
    cancelEdit()
    navigate("/chat", { replace: true })
  }, [agents, agentsFetched, isAdvanced, modelName, modelOptions, navigate, requestedAgentID])

  useEffect(() => {
    if (!isAdvanced || !currentSession || currentSession.model_name || modelOptions.length === 0) {
      return
    }
    const defaultModel = selectedAgent?.default_model || modelName || modelOptions[0]
    updateSession(currentSession.id, (session) => ({ ...session, model_name: defaultModel }))
  }, [currentSession, isAdvanced, modelName, modelOptions, selectedAgent?.default_model])

  useEffect(() => {
    const defaultAgent = agents.find((agent) => agent.id === defaultAgentID) || agents[0]
    if (!pendingAgentID && defaultAgent) {
      setPendingAgentID(defaultAgent.id)
      return
    }
    if (pendingAgentID && !agents.some((agent) => agent.id === pendingAgentID)) {
      setPendingAgentID(defaultAgent?.id || "")
    }
  }, [agents, pendingAgentID])

  useEffect(() => {
    if (pendingConnectorDeviceID && !selectableConnectorDevices.some((device) => device.id === pendingConnectorDeviceID)) {
      setPendingConnectorDeviceID("")
    }
  }, [selectableConnectorDevices, pendingConnectorDeviceID])

  const createSessionInWorkspace = (workspace: ChatWorkspace) => {
    const defaultAgent = agents.find((agent) => agent.id === defaultAgentID) || agents[0]
    const session = createSession({
      agentID: defaultAgent?.id,
      modelName: modelName || defaultAgent?.default_model || modelOptions[0] || "",
    })
    const nextSession = {
      ...session,
      workspace_id: workspace.id,
      connector_device_id: workspace.device_id || undefined,
      connector_workspace_path: workspace.path || undefined,
    }
    setDraftSession(nextSession)
    setActiveSessionID("")
    setIsSessionsSidebarOpen(false)
    setPrompt("")
    setAttachments([])
    setWorkspaceSelectionOpen(false)
    cancelEdit()
    if (location.pathname !== "/chat") navigate("/chat")
  }

  const selectWorkspace = (workspace: ChatWorkspace) => {
    if (workspaceMoveSessionID) {
      void moveSessionToWorkspace(workspaceMoveSessionID, workspace.id)
      return
    }
    createSessionInWorkspace(workspace)
  }

  const assignWorkspaceToCurrentSession = (workspace: ChatWorkspace) => {
    if (!currentSession) return
    updateSession(currentSession.id, (session) => ({
      ...session,
      workspace_id: workspace.id,
      connector_device_id: workspace.device_id || undefined,
      connector_workspace_path: workspace.path || undefined,
      cloud_sandbox_id: undefined,
    }), { persist: true })
    setPendingConnectorDeviceID(workspace.device_id)
    setPendingConnectorWorkspace(workspace.path)
    setPendingCloudSandboxID("")
  }

  const createWorkspace = async () => {
    const name = newWorkspaceName.trim()
    if (!name || !newWorkspaceDeviceID || !newWorkspacePath) return
    try {
      const res = await api.post("/user/advanced-chat/workspaces", {
        name,
        location: "device",
        device_id: newWorkspaceDeviceID,
        path: newWorkspacePath,
      })
      const workspace = normalizeChatWorkspace(res.data)
      if (!workspace) throw new Error("Invalid workspace response")
      await refetchWorkspaces()
      setNewWorkspaceDialogOpen(false)
      setNewWorkspaceName("")
      setNewWorkspacePath("")
      if (workspaceCreateForSessionID) {
        const targetSession = sessions.find((session) => session.id === workspaceCreateForSessionID) || (currentSession?.id === workspaceCreateForSessionID ? currentSession : undefined)
        if (targetSession) {
          updateSession(targetSession.id, (session) => ({ ...session, workspace_id: workspace.id, connector_device_id: workspace.device_id || undefined, connector_workspace_path: workspace.path || undefined }), { persist: true })
        }
        setWorkspaceCreateForSessionID("")
      } else if (workspaceMoveSessionID) {
        await moveSessionToWorkspace(workspaceMoveSessionID, workspace.id)
      } else {
        createSessionInWorkspace(workspace)
      }
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "创建工作区失败" : "Failed to create workspace"))
    }
  }

  const createNewSession = async (context: { poolID?: string } = {}) => {
    setSharedSessionID("")
    setSharedSessionPoolID(context.poolID || "")
    setSelectedSharedPoolID(context.poolID || "")
    setLoadedSharedSession(null)
    const defaultAgent = isAdvanced ? agents.find((agent) => agent.id === defaultAgentID) || agents[0] : undefined
    if (isAdvanced && context.poolID) {
      try {
        const res = await api.post(`/user/enterprise/shared-pools/${encodeURIComponent(context.poolID)}/sessions/new`, {
          agent_id: defaultAgent?.id || "",
          model_name: modelName || defaultAgent?.default_model || modelOptions[0] || "",
          user_channel_id: selectedUserChannelID ? Number(selectedUserChannelID) : 0,
        })
        const payload = isRecord(res.data) ? res.data : {}
        const sharedSession = normalizeSession(payload.session)
        if (!sharedSession) {
          throw new Error(language === "zh" ? "共享会话创建失败" : "Failed to create shared session")
        }
        setLoadedSharedSession(sharedSession)
        setSharedSessionID(sharedSession.id)
        setSharedSessionPoolID(context.poolID)
        setActiveSessionID(sharedSession.id)
        setPrompt("")
        setAttachments([])
        setIsSessionsSidebarOpen(false)
        cancelEdit()
        await queryClient.invalidateQueries({ queryKey: ["enterprise-shared-pool-sessions", context.poolID] })
        if (location.pathname !== "/chat") {
          navigate("/chat")
        }
      } catch (err) {
        setSharedSessionPoolID("")
        setSelectedSharedPoolID("")
        error(apiErrorMessage(err, language === "zh" ? "无法在该文件夹中新建会话" : "Unable to create a session in this folder"))
      }
      return
    }
    const session = createSession({
      agentID: defaultAgent?.id,
      modelName: modelName || defaultAgent?.default_model || modelOptions[0] || "",
    })
    setDraftSession(session)
    setActiveSessionID("")
    setIsSessionsSidebarOpen(false)
    setPrompt("")
    setAttachments([])
    setWorkspaceMoveSessionID("")
    cancelEdit()
    if (location.pathname !== "/chat") navigate("/chat")
  }

  useEffect(() => {
    if (!newSessionRequest) {
      handledNewSessionRequestRef.current = ""
      return
    }
    if (handledNewSessionRequestRef.current === newSessionRequest) {
      return
    }
    handledNewSessionRequestRef.current = newSessionRequest
    void createNewSession()
    navigate("/chat", { replace: true })
  }, [newSessionRequest])

  const startBrowserPageConversation = (title: string, url: string) => {
    const pageURL = url.trim()
    if (!pageURL) {
      return
    }
    const defaultAgent = isAdvanced ? agents.find((agent) => agent.id === defaultAgentID) || agents[0] : undefined
    const session = createSession({
      agentID: defaultAgent?.id,
      modelName: isAdvanced ? modelName || defaultAgent?.default_model || modelOptions[0] || "" : undefined,
    })
    setDraftSession(session)
    setActiveSessionID("")
    setIsSessionsSidebarOpen(false)
    setPrompt(language === "zh"
      ? `请帮我阅读并回答这个页面：${title.trim() || pageURL}\n${pageURL}\n`
      : `Please read and answer questions about this page: ${title.trim() || pageURL}\n${pageURL}\n`)
    setAttachments([])
    cancelEdit()
    if (isAdvanced && location.pathname !== "/chat") {
      navigate("/chat")
    }
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0)
  }

  useEffect(() => {
    if (!isPrimaryPane) return
    const receiveBrowserPage = (event: MessageEvent) => {
      const data = event.data
      if (!data || typeof data !== "object" || data.type !== "veloce-browser-ask-page") {
        return
      }
      startBrowserPageConversation(typeof data.title === "string" ? data.title : "", typeof data.url === "string" ? data.url : "")
    }
    window.addEventListener("message", receiveBrowserPage)
    return () => window.removeEventListener("message", receiveBrowserPage)
  }, [agents, isAdvanced, isPrimaryPane, language, location.pathname, modelName, modelOptions])

  useEffect(() => {
    if (!isAdvanced) { setChatForkEnabled(false); return }
    void api.get("/user/advanced-chat/fork").then((res) => setChatForkEnabled(res.data?.enabled === true)).catch(() => setChatForkEnabled(false))
  }, [isAdvanced])

  const chooseWelcomeSuggestion = (promptText: string) => {
    setPrompt(promptText)
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0)
  }

  const openCurrentWorkspaceInVSCode = async () => {
    const workspacePath = currentSession?.connector_workspace_path || ""
    if (!canOpenWorkspaceInVSCode || !window.veloceDesktop?.openInVSCode) {
      return
    }
    try {
      const result = await window.veloceDesktop.openInVSCode(workspacePath)
      if (!result.ok) {
        error(result.message || workspaceEditorCopy.openVSCodeFailed)
      }
    } catch (err) {
      error(apiErrorMessage(err, workspaceEditorCopy.openVSCodeFailed))
    }
  }

  const setSessionArchived = (session: ChatSession, archived: boolean) => {
    // Optimistic: the row leaves the list immediately, and a refetch restores
    // it if the write failed.
    setSessions((current) => current.map((item) => item.id === session.id ? { ...item, archived } : item))
    void api.put(`/user/advanced-chat/sessions/${encodeURIComponent(session.id)}/archive`, { archived })
      .then(() => {
        success(archived
          ? (language === "zh" ? "会话已归档" : "Session archived")
          : (language === "zh" ? "已取消归档" : "Session unarchived"))
        void refetchAdvancedSessions()
      })
      .catch((err) => {
        error(apiErrorMessage(err, language === "zh" ? "归档会话失败" : "Could not archive the session"))
        void refetchAdvancedSessions()
      })
  }
  const clearSessionMessages = (sessionID: string) => {
    // The session stays, so only its contents are dropped locally; refetching keeps the
    // server and the list in step if anything could not be deleted.
    setSessions((current) => current.map((session) => session.id === sessionID
      ? { ...session, messages: [], latest_run: undefined }
      : session))
    void api.delete(`/user/advanced-chat/sessions/${encodeURIComponent(sessionID)}/messages`)
      .then(() => refetchAdvancedSessions())
      .catch(() => undefined)
  }
  const deleteWorkspace = async (workspace: ChatWorkspace) => {
    // The server removes the sessions in it, so drop them here too rather than leaving
    // rows pointing at a workspace that no longer exists.
    const removed = sessions.filter((session) => session.workspace_id === workspace.id)
    await api.delete(`/user/advanced-chat/workspaces/${encodeURIComponent(workspace.id)}`).catch(() => undefined)
    setSessions((current) => current.filter((session) => session.workspace_id !== workspace.id))
    void refetchAdvancedSessions()
    void refetchWorkspaces()
    if (removed.some((session) => session.id === routeSessionID)) navigate("/chat")
  }
  const deleteSession = (sessionID: string) => {
    if (isAdvanced) {
      void api.delete(`/user/advanced-chat/sessions/${encodeURIComponent(sessionID)}`).then(() => refetchAdvancedSessions()).catch(() => undefined)
    }
    const nextSessions = sessions.filter((session) => session.id !== sessionID)
    setSessions(nextSessions)
    if (isAdvanced) {
      if (routeSessionID === sessionID) {
        const nextID = nextSessions[0]?.id || ""
        navigate(nextID ? `/chat/session/${encodeURIComponent(nextID)}` : "/chat", { replace: true })
      }
    } else if (activeSessionID === sessionID || !nextSessions.some((session) => session.id === activeSessionID)) {
      setActiveSessionID(nextSessions[0]?.id || "")
    }
    cancelEdit()
  }

  const moveSessionToWorkspace = async (sessionID: string, workspaceID: string) => {
    try {
      await api.put(`/user/advanced-chat/sessions/${encodeURIComponent(sessionID)}/workspace`, { workspace_id: workspaceID })
      const workspace = workspaces.find((item) => item.id === workspaceID)
      setSessions((current) => current.map((session) => session.id === sessionID ? { ...session, workspace_id: workspaceID, connector_device_id: workspace?.device_id, connector_workspace_path: workspace?.path } : session))
      void refetchAdvancedSessions()
      setWorkspaceSelectionOpen(false)
      setWorkspaceMoveSessionID("")
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "移动到工作区失败" : "Failed to move session to workspace"))
    }
  }

  const renameWorkspace = async () => {
    if (!workspaceRenameTarget || !workspaceRenameDraft.trim()) return
    try {
      await api.put(`/user/advanced-chat/workspaces/${encodeURIComponent(workspaceRenameTarget.id)}`, { name: workspaceRenameDraft.trim() })
      await refetchWorkspaces()
      setWorkspaceRenameTarget(null)
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "重命名工作区失败" : "Failed to rename workspace"))
    }
  }

  const openWorkspaceInFileManager = async (workspace: ChatWorkspace) => {
    try {
      await api.post("/explorer/open", {
        action: "open_file_manager",
        device_id: workspace.device_id,
        workspace_path: workspace.path,
        path: workspace.path,
      })
      success(language === "zh" ? "已在文件管理器中打开" : "Opened in file manager")
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "无法打开工作区" : "Could not open workspace"))
    }
  }

  const renameSessionTitle = (session: ChatSession) => {
    setRenamingSession(session)
    setRenamedTitle(session.title || copy.untitledSession)
  }

  const saveSessionTitle = () => {
    const title = renamedTitle.trim()
    if (!title) {
      return
    }
    if (renamingSession) {
      updateSession(renamingSession.id, (current) => ({ ...current, title }), { persist: true })
    }
    setRenamingSession(null)
  }

  const regenerateSessionTitle = async (session: ChatSession) => {
    if (!isAdvanced || session.id === sharedSessionID) {
      return
    }
    setRegeneratingTitleSessionID(session.id)
    try {
      const res = await api.post(`/user/advanced-chat/sessions/${encodeURIComponent(session.id)}/title/regenerate`)
      const saved = normalizeSession(res.data?.session)
      if (saved) {
        setSessions((current) => upsertSession(current, saved))
      } else if (typeof res.data?.title === "string" && res.data.title.trim()) {
        updateSession(session.id, (current) => ({ ...current, title: res.data.title.trim() }))
      }
      void refetchAdvancedSessions()
    } catch (err) {
      error(apiErrorMessage(err, copy.regenerateTitleFailed))
    } finally {
      setRegeneratingTitleSessionID("")
    }
  }

  const persistAdvancedSession = (session: ChatSession) => {
    if (!isAdvanced || isRunActive(session.latest_run)) {
      return
    }
    saveAdvancedSessionSnapshot(session)
      .then((saved) => {
        if (saved) {
          setSessions((current) => {
            const local = current.find((row) => row.id === saved.id)
            return upsertSession(current, local ? { ...saved, connector_windows_shell: local.connector_windows_shell } : saved)
          })
          if (selectedSharedPoolID) {
            void api.post(`/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/sessions`, { id: saved.id })
              .then(() => queryClient.invalidateQueries({ queryKey: ["enterprise-shared-pool-sessions", selectedSharedPoolID] }))
              .catch(() => undefined)
          }
        }
      })
      .catch((err) => error(apiErrorMessage(err, err instanceof Error ? err.message : copy.sendFailed)))
  }

  const updateSession = (sessionID: string, updater: (session: ChatSession) => ChatSession, options: { persist?: boolean; materialize?: boolean } = {}) => {
    const existingSession = sessions.find((session) => session.id === sessionID)
    const sharedSession = loadedSharedSession?.id === sessionID ? loadedSharedSession : undefined
    const baseSession = existingSession || sharedSession || (draftSession.id === sessionID ? draftSession : undefined)
    // Only build the snapshot that can actually leave this function. The updater
    // re-normalises every message in the session, so paying for it on each
    // streaming token when nothing is persisted was most of the cost of a run.
    const persistable = options.persist === true || options.materialize === true
    const persistedSession = persistable && baseSession ? normalizeRuntimeSession({ ...updater(normalizeRuntimeSession(baseSession)), updated_at: new Date().toISOString() }) : undefined
    setSessions((current) => {
      const index = current.findIndex((session) => session.id === sessionID)
      if (index >= 0) {
        // Replace the target only. Re-normalising the untouched sessions handed
        // every consumer a brand new object on every update, so nothing
        // downstream could skip a render and the session list rebuilt itself on
        // every streaming token.
        const next = current.slice()
        const base = current[index]
        const updated = updater(normalizeRuntimeSession(base))
        // A streaming run commits around sixty times a second. Stamping a fresh
        // `updated_at` on every one of those invalidated the ordering every
        // downstream consumer sorts on, so the session list re-sorted and
        // rebuilt itself on each frame. One stamp a second still keeps the row at
        // the top; a persisted update stamps immediately.
        const previousStamp = Date.parse(base.updated_at || base.created_at || "")
        const stampNow = persistable || !Number.isFinite(previousStamp) || Date.now() - previousStamp >= 1000
        next[index] = normalizeRuntimeSession({
          ...updated,
          updated_at: stampNow ? new Date().toISOString() : base.updated_at,
        })
        return next
      }
      if (options.materialize && persistedSession) {
        return [persistedSession, ...current]
      }
      return current
    })
    if (sharedSession) {
      setLoadedSharedSession((current) => current?.id === sessionID
        ? normalizeRuntimeSession({ ...updater(normalizeRuntimeSession(current)), updated_at: new Date().toISOString() })
        : current)
    }
    if (draftSession.id === sessionID) {
      setDraftSession((current) => current.id === sessionID ? normalizeRuntimeSession({ ...updater(normalizeRuntimeSession(current)), updated_at: new Date().toISOString() }) : normalizeRuntimeSession(current))
    }
    if (options.materialize) {
      setActiveSessionID(sessionID)
      if (isAdvanced && !routeSessionID) {
        navigate(`/chat/session/${encodeURIComponent(sessionID)}`, { replace: true })
      }
    }
    if (options.persist && persistedSession && existingSession) {
      persistAdvancedSession(persistedSession)
    }
  }

  const updateSessionRef = useRef(updateSession)
  updateSessionRef.current = updateSession

  const openCustomReasoningDialog = () => {
    setCustomReasoningDraft(currentSession?.reasoning_effort || "")
    setIsCustomReasoningDialogOpen(true)
  }

  const saveCustomReasoning = () => {
    const value = customReasoningDraft.trim()
    if (!currentSession || !value) {
      return
    }
    updateSession(currentSession.id, (session) => ({ ...session, reasoning_effort: value }), { persist: true })
    setIsCustomReasoningDialogOpen(false)
  }

  const autoLocalAssistantSessionIDsRef = useRef(new Set<string>())

  useEffect(() => {
    if (!isAdvanced || !isDesktop || activeRunMode !== "assistant" || !currentSession || !localDesktopConnectorDevice) {
      return
    }
    if (currentSession.cloud_sandbox_id || currentSession.connector_device_id === localDesktopConnectorDevice.id || autoLocalAssistantSessionIDsRef.current.has(currentSession.id)) {
      return
    }
    autoLocalAssistantSessionIDsRef.current.add(currentSession.id)
    updateSession(currentSession.id, (session) => ({
      ...session,
      connector_device_id: localDesktopConnectorDevice.id,
      connector_workspace_path: session.connector_device_id === localDesktopConnectorDevice.id ? session.connector_workspace_path : undefined,
    }), { persist: true })
  }, [activeRunMode, currentSession, isAdvanced, isDesktop, localDesktopConnectorDevice])

  const selectSession = (sessionID: string) => {
    if (sessionID !== sharedSessionID) {
      setSharedSessionID("")
      setSharedSessionPoolID("")
      setLoadedSharedSession(null)
    }
    setActiveSessionID(sessionID)
    if (isAdvanced) {
      navigate(`/chat/session/${encodeURIComponent(sessionID)}`)
    }
    setIsSessionsSidebarOpen(false)
    cancelEdit()
  }

  const setSessionAgent = (agentID: string) => {
    const nextAgentID = agentID || defaultAgentID
    setSelectedAgentID(nextAgentID)
    setRecentAgentIDs((current) => {
      const next = [nextAgentID, ...current.filter((id) => id !== nextAgentID)].slice(0, 5)
      localStorage.setItem(recentAgentStoreKey, JSON.stringify(next))
      return next
    })
    const agent = agents.find((item) => item.id === nextAgentID)
    const nextModel = agent?.default_model || modelName || modelOptions[0] || ""
    if (nextModel) {
      setModelName(nextModel)
    }
    setSelectedUserChannelID(agent?.user_channel_id || 0)
    if (!currentSession) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      agent_id: nextAgentID,
      user_channel_id: agent?.user_channel_id || undefined,
      model_name: nextModel,
    }), { persist: true })
  }

  const removeAgentFromSession = () => {
    if (!currentSession) {
      return
    }
    const defaultAgent = agents.find((agent) => agent.id === defaultAgentID)
    setSelectedAgentID(defaultAgentID)
    updateSession(currentSession.id, (session) => ({
      ...session,
      agent_id: defaultAgentID,
      user_channel_id: defaultAgent?.user_channel_id || undefined,
    }), { persist: true })
  }

  const handleSessionModelChange = (value: string) => {
    if (activeRunMode === "agent_group") {
      return
    }
    if (value.trim()) {
      setModelName(value.trim())
    }
    if (isAdvanced && currentSession) {
      updateSession(currentSession.id, (session) => ({ ...session, model_name: value }), { persist: true })
      return
    }
    setModelName(value)
  }

  // Picking a model from a channel's group also pins that channel: the model
  // name alone is ambiguous when two channels serve it, and the run has to know
  // which upstream to call.
  const handleGroupedModelChange = (value: string) => {
    const model = value === "__shadcn_empty__" ? "" : value
    const groupID = channelIDForModel(modelChannelGroups, model)
    if (groupID && groupID !== selectedUserChannelID) {
      setSelectedUserChannelID(groupID)
      if (isAdvanced && currentSession) {
        updateSession(currentSession.id, (session) => ({ ...session, user_channel_id: groupID || undefined, model_name: model }), { persist: true })
        setModelName(model)
        return
      }
    }
    handleSessionModelChange(model)
  }

  const setSessionRunMode = (mode: ChatRunMode) => {
    if (!isAdvanced || !currentSession) {
      return
    }
    const hasStarted = currentMessages.length > 0 || isRunActive(currentSession.latest_run)
    if (currentSession.run_mode !== "chat" && mode === "chat" && hasStarted) {
      return
    }
    if ((mode === "assistant" || mode === "agent_group") && !assistantModeEnabled) {
      error(copy.assistantModeDisabled)
      return
    }
    const localDeviceID = mode === "assistant" && isDesktop ? localDesktopConnectorDevice?.id || "" : ""
    if (mode === "assistant" && localDeviceID) {
      autoLocalAssistantSessionIDsRef.current.add(currentSession.id)
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      run_mode: mode,
      agent_id: mode === "agent_group" ? undefined : session.agent_id || defaultAgentID,
      agent_group_id: mode === "agent_group" ? session.agent_group_id : undefined,
      connector_device_id: mode === "chat" || session.cloud_sandbox_id ? undefined : localDeviceID || session.connector_device_id,
      connector_workspace_path: mode === "chat" || session.cloud_sandbox_id ? undefined : localDeviceID && session.connector_device_id !== localDeviceID ? undefined : session.connector_workspace_path,
      cloud_sandbox_id: mode === "chat" ? undefined : session.cloud_sandbox_id,
      connector_auto_approve: mode === "chat" ? false : session.connector_auto_approve,
      connector_approval_mode: mode === "chat" ? "sandbox" : connectorApprovalModeFor(session),
      connector_command_prefixes: mode === "chat" ? [] : session.connector_command_prefixes || [],
      model_name: mode === "agent_group" ? undefined : session.model_name,
    }), { persist: true })
  }

  const addSessionSkill = (skillID: string) => {
    if (!currentSession) {
      return
    }
    if ((currentSession.skill_ids || []).includes(skillID)) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      skill_ids: [...(session.skill_ids || []), skillID],
    }), { persist: true })
  }

  const removeSessionSkill = (skillID: string) => {
    if (!currentSession) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      skill_ids: (session.skill_ids || []).filter((id) => id !== skillID),
    }), { persist: true })
  }

  const addSessionMCPServer = (serverID: string) => {
    if (!currentSession) {
      return
    }
    if (!currentAdvancedSettings.assistant_mcp_tools_enabled) {
      error(copy.assistantMCPToolsDisabled)
      return
    }
    if ((currentSession.mcp_server_ids || []).includes(serverID)) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      mcp_server_ids: [...(session.mcp_server_ids || []), serverID],
    }), { persist: true })
  }

  const removeSessionMCPServer = (serverID: string) => {
    if (!currentSession) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      mcp_server_ids: (session.mcp_server_ids || []).filter((id) => id !== serverID),
    }), { persist: true })
  }

  const selectConnectorWindowsShell = async (shell: "cmd" | "pwsh") => {
    if (!currentSession || savingConnectorShell) return
    const sessionID = currentSession.id
    const previous = currentSession.connector_windows_shell || "cmd"
    setPendingConnectorWindowsShell(shell)
    const applyShell = (session: ChatSession) => ({ ...session, connector_windows_shell: shell })
    if (!isAdvanced || (!activeSession && draftSession.id === sessionID)) {
      updateSession(sessionID, applyShell)
      return
    }
    setSavingConnectorShell(true)
    try {
      const url = '/user/advanced-chat/sessions/' + encodeURIComponent(sessionID) + '/windows-shell'
      const payload = { connector_windows_shell: shell }
      try {
        await api.put(url, payload)
      } catch (err) {
        // A locally materialized session may not have reached the server yet.
        if (!isRecord(err) || !isRecord(err.response) || err.response.status !== 404 ||
            currentSession.messages.length || !await saveAdvancedSessionSnapshot(applyShell(currentSession))) throw err
        await api.put(url, payload)
      }
      await queryClient.cancelQueries({ queryKey: advancedSessionsQueryKey })
      queryClient.setQueryData<ChatSession[]>(advancedSessionsQueryKey, (list) =>
        list?.map((session) => session.id === sessionID ? applyShell(session) : session))
      updateSession(sessionID, applyShell)
    } catch (err) {
      setPendingConnectorWindowsShell(previous)
      error(apiErrorMessage(err, copy.sendFailed))
    } finally {
      setSavingConnectorShell(false)
    }
  }

  const setSessionConnector = (deviceID: string, workspacePath: string, approvalMode: ConnectorApprovalMode, commandPrefixes: string[]) => {
    if (!currentSession) {
      return
    }
    if (!assistantConnectorToolsEnabled) {
      error(copy.assistantWorkspaceToolsDisabled)
      return
    }
    if (isSharedSession && deviceID && !sharedPoolDeviceIDs.has(deviceID)) {
      error(language === "zh" ? "共享会话只能使用此池分配的设备" : "Shared sessions can only use devices assigned to this pool")
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      connector_device_id: deviceID || undefined,
      connector_workspace_path: workspacePath || undefined,
      cloud_sandbox_id: deviceID ? undefined : session.cloud_sandbox_id,
      connector_auto_approve: approvalMode === "full_access",
      connector_approval_mode: approvalMode,
      connector_command_prefixes: uniqueStrings(commandPrefixes),
    }), { persist: true })
  }

  const setSessionCloudSandbox = (sandboxID: string) => {
    if (!currentSession) {
      return
    }
    if (!assistantConnectorToolsEnabled) {
      error(copy.assistantWorkspaceToolsDisabled)
      return
    }
    // A cloud sandbox is an isolated machine of its own, so the session runs
    // with full access on it — the same terms as before the sandbox existed;
    // the host's own policy is what actually governs the work there.
    updateSession(currentSession.id, (session) => ({
      ...session,
      cloud_sandbox_id: sandboxID || undefined,
      connector_device_id: undefined,
      connector_workspace_path: undefined,
      connector_auto_approve: Boolean(sandboxID),
      connector_approval_mode: sandboxID ? "full_access" : session.connector_approval_mode,
    }), { persist: true })
    setPendingCloudSandboxID(sandboxID)
    setPendingConnectorDeviceID("")
    setPendingConnectorWorkspace("")
    setWorkspaceSkills([])
  }

  const setSessionConnectorDevice = (deviceID: string) => {
    if (!currentSession) {
      return
    }
    if (!assistantConnectorToolsEnabled) {
      error(copy.assistantWorkspaceToolsDisabled)
      return
    }
    if (isSharedSession && deviceID && !sharedPoolDeviceIDs.has(deviceID)) {
      error(language === "zh" ? "共享会话只能使用此池分配的设备" : "Shared sessions can only use devices assigned to this pool")
      return
    }
    const keepWorkspace = currentSession.connector_device_id === deviceID ? currentSession.connector_workspace_path : ""
    updateSession(currentSession.id, (session) => ({
      ...session,
      connector_device_id: deviceID || undefined,
      connector_workspace_path: keepWorkspace || undefined,
      cloud_sandbox_id: deviceID ? undefined : session.cloud_sandbox_id,
    }), { persist: true })
    setPendingConnectorDeviceID(deviceID)
    setPendingConnectorWorkspace(keepWorkspace || "")
  }

	const addSessionKnowledgeBase = (knowledgeBaseID: string) => {
		if (!currentSession || (currentSession.knowledge_base_ids || []).includes(knowledgeBaseID)) return
		updateSession(currentSession.id, (session) => ({ ...session, knowledge_base_ids: [...(session.knowledge_base_ids || []), knowledgeBaseID] }), { persist: true })
	}

	const removeSessionKnowledgeBase = (knowledgeBaseID: string) => {
		if (!currentSession) return
		updateSession(currentSession.id, (session) => ({ ...session, knowledge_base_ids: (session.knowledge_base_ids || []).filter((id) => id !== knowledgeBaseID) }), { persist: true })
	}

  useEffect(() => {
    if (!isSharedSession || !sharedPoolDevicesFetched || !currentSession?.connector_device_id || sharedPoolDeviceIDs.has(currentSession.connector_device_id)) {
      return
    }
    updateSessionRef.current(currentSession.id, (session) => ({ ...session, connector_device_id: undefined, connector_workspace_path: undefined }), { persist: true })
    setPendingConnectorDeviceID("")
    setPendingConnectorWorkspace("")
  }, [currentSession?.connector_device_id, currentSession?.id, isSharedSession, sharedPoolDeviceIDs, sharedPoolDevicesFetched])

  const setSessionAgentGroup = (groupID: string) => {
    if (!currentSession) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      agent_group_id: groupID || undefined,
    }), { persist: true })
  }

  const setSessionWorkspacePath = (workspacePath: string, overrideDeviceID?: string) => {
    if (!currentSession) {
      return
    }
    const path = workspacePath.trim()
    const deviceID = (overrideDeviceID ?? currentSession.connector_device_id) || ""
    if (!deviceID) {
      return
    }
    setSessionConnector(
      deviceID,
      path,
      connectorApprovalModeFor(currentSession),
      currentSession.connector_command_prefixes || commandPrefixesFromText(pendingConnectorCommandPrefixes)
    )
    setPendingConnectorDeviceID(deviceID)
    setPendingConnectorWorkspace(path)
  }

  const openWorkspacePicker = async (target: WorkspacePickerTarget = "session") => {
    void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey })
    const deviceID = target === "new_workspace"
      ? newWorkspaceDeviceID
      : target === "session" ? currentSession?.connector_device_id || "" : pendingConnectorDeviceID
    const device = connectorDevices.find((item) => item.id === deviceID)
    const currentPath = target === "new_workspace"
      ? newWorkspacePath
      : target === "session" ? currentSession?.connector_workspace_path || "" : pendingConnectorWorkspace.trim()
    const isCurrentDesktopDevice = Boolean(device && isDesktop && device.kind === "local")
    if (isCurrentDesktopDevice && window.veloceDesktop?.chooseDesktopFolder) {
      try {
        const selectedPath = (await window.veloceDesktop.chooseDesktopFolder(currentPath)).trim()
        if (!selectedPath) {
          return
        }
        if (target === "pending") {
          setPendingConnectorDeviceID(deviceID)
          setPendingConnectorWorkspace(selectedPath)
        } else if (target === "new_workspace") {
          setNewWorkspaceDeviceID(deviceID)
          setNewWorkspacePath(selectedPath)
          if (!newWorkspaceName.trim()) setNewWorkspaceName(workspaceFolderName(selectedPath))
        } else {
          setSessionWorkspacePath(selectedPath, deviceID)
        }
      } catch (err) {
        error(err instanceof Error ? err.message : workspacePickerCopy.title)
      }
      return
    }
    setWorkspacePickerTarget(target)
    setWorkspacePickerDeviceID(device ? deviceID : "")
    setWorkspacePickerPath(device ? (currentPath || (device.os?.toLowerCase() === "windows" ? "" : "/")) : "")
    setIsWorkspacePickerOpen(true)
  }

  const selectWorkspacePickerPath = () => {
    if (!workspacePickerDeviceID || !workspacePickerPath) {
      return
    }
    if (workspacePickerTarget === "pending") {
      setPendingConnectorDeviceID(workspacePickerDeviceID)
      setPendingConnectorWorkspace(workspacePickerPath)
    } else if (workspacePickerTarget === "new_workspace") {
      setNewWorkspaceDeviceID(workspacePickerDeviceID)
      setNewWorkspacePath(workspacePickerPath)
      if (!newWorkspaceName.trim()) setNewWorkspaceName(workspaceFolderName(workspacePickerPath))
    } else {
      setSessionWorkspacePath(workspacePickerPath, workspacePickerDeviceID)
    }
    setIsWorkspacePickerOpen(false)
  }

  const clearSessionConnector = () => {
    if (!currentSession) {
      return
    }
    updateSession(currentSession.id, (session) => ({
      ...session,
      connector_device_id: undefined,
      connector_workspace_path: undefined,
      cloud_sandbox_id: undefined,
      agent_group_id: undefined,
      connector_auto_approve: false,
      connector_approval_mode: "sandbox",
      connector_command_prefixes: [],
    }), { persist: true })
    setPendingCloudSandboxID("")
    setWorkspaceSkills([])
  }

  const refreshWorkspaceSkills = async () => {
    const deviceID = currentSession?.connector_device_id || pendingConnectorDeviceID
    const workspacePath = currentSession?.connector_workspace_path || pendingConnectorWorkspace.trim()
    if (!deviceID) {
      error(copy.noDeviceSelected)
      return
    }
    setIsRefreshingWorkspaceSkills(true)
    try {
      const res = await api.post("/user/advanced-chat/workspace-skills/refresh", {
        connector_device_id: deviceID,
        connector_workspace_path: workspacePath || undefined,
      })
      const rawSkills: unknown[] = Array.isArray(res.data?.skills) ? res.data.skills : []
      const skills = rawSkills.map(normalizeWorkspaceSkill).filter((skill): skill is WorkspaceSkill => Boolean(skill))
      setWorkspaceSkills(skills)
    } catch (err) {
      error(apiErrorMessage(err, copy.workspaceSkillsRefreshFailed))
    } finally {
      setIsRefreshingWorkspaceSkills(false)
    }
  }

  const decideConnectorApproval = async (taskID: string, approved: boolean) => {
    if (!taskID || decidingConnectorTaskID) {
      return
    }
    setDecidingConnectorTaskID(taskID)
    try {
      await api.post(`/user/advanced-chat/connector-tasks/${encodeURIComponent(taskID)}/decision`, { approved })
      void window.veloceDesktop?.dismissConnectorApproval(taskID)
      if (activeSessionID) {
        updateSession(activeSessionID, (session) => ({
          ...session,
          messages: session.messages.map((message) => ({
            ...message,
            tool_calls: (message.tool_calls || []).map((toolCall) =>
              stringArgument(toolCall.arguments, "connector_task_id") === taskID
                ? { ...toolCall, status: approved ? "running" : "error" }
                : toolCall
            ),
          })),
        }))
      }
      await refetchConnectorApprovals()
      void refetchAdvancedSessions()
    } catch (err) {
      await refetchConnectorApprovals()
      error(apiErrorMessage(err, copy.connectorApprovalFailed))
    } finally {
      setDecidingConnectorTaskID("")
    }
  }

  const openAdvancedConfig = (tab: SessionConfigTab = configTab) => {
    if (tab === "mcp" && !currentAdvancedSettings.assistant_mcp_tools_enabled) {
      tab = "basic"
    }
    if (tab === "device" && !assistantConnectorToolsEnabled) {
      tab = "basic"
    }
    if (tab === "device") {
      void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey })
      setPendingCloudSandboxID(currentSession?.cloud_sandbox_id || "")
      setPendingConnectorWindowsShell(currentSession?.connector_windows_shell || "cmd")
      setPendingConnectorDeviceID(currentSession?.connector_device_id || "")
      setPendingConnectorWorkspace(currentSession?.connector_workspace_path || "")
      setPendingConnectorApprovalMode(connectorApprovalModeFor(currentSession))
      setPendingConnectorCommandPrefixes((currentSession?.connector_command_prefixes || []).join("\n"))
    }
    setConfigTab(tab)
    setIsConfigOpen(true)
  }

  const stopActiveTask = async () => {
    if (isStopping || !currentSession) {
      return
    }
    requestsRef.current.get(currentSession.id)?.controller.abort()
    if (activeRunID && (isActiveRunRunning || pendingConnectorApprovals.length > 0)) {
      setStoppingRunID(activeRunID)
      try {
        const res = await api.post(`/user/advanced-chat/runs/${encodeURIComponent(activeRunID)}/stop`)
        const stoppedRun = normalizeRun(res.data)
        updateSession(currentSession.id, (current) => current.latest_run?.id === activeRunID ? ({
          ...current,
          latest_run: stoppedRun || { ...current.latest_run, status: "cancelled", status_message: "cancelled" },
        }) : current)
        void refetchAdvancedSessions()
        void refetchConnectorApprovals()
      } catch (err) {
        error(apiErrorMessage(err, copy.stopFailed))
      } finally {
        setStoppingRunID((id) => id === activeRunID ? "" : id)
      }
    }
  }

  const handleComposerPromptChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.currentTarget.value
    const previousValue = promptRef.current
    promptRef.current = value
    const match = slashPattern.exec(value)
    const nextSlashMenuOpen = Boolean(match)
    // Same rule as the token above: a mention may follow punctuation or a CJK
    // character, because sentences in Chinese are written without spaces.
    const nextMentionMenuOpen = mentionPattern.test(value)
    const promptNeedsPageUpdate = Boolean(match)
      || nextMentionMenuOpen
      || slashPattern.test(previousValue)
      || mentionPattern.test(previousValue)
      || Boolean(previousValue.trim()) !== Boolean(value.trim())
    if (promptNeedsPageUpdate) {
      setPromptState(value)
      setSlashMenuOpen(nextSlashMenuOpen)
      setMentionMenuOpen(nextMentionMenuOpen)
      setSlashMenuIndex(0)
    }
    const textarea = event.currentTarget
    textarea.style.height = "32px"
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 32), 160)}px`
  }

  const handleComposerPromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const query = slashCommandQuery.toLowerCase()
    const commands = slashCommands(language, registeredComposerCommands).filter((command) => command.name.toLowerCase().startsWith(query))
    if (slashMenuOpen && commands.length > 0 && event.key === "ArrowDown") {
      event.preventDefault()
      setSlashMenuIndex((current) => (current + 1) % commands.length)
      return
    }
    if (slashMenuOpen && commands.length > 0 && event.key === "ArrowUp") {
      event.preventDefault()
      setSlashMenuIndex((current) => (current - 1 + commands.length) % commands.length)
      return
    }
    if (slashMenuOpen && commands.length > 0 && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void selectSlashCommand(commands[slashMenuIndex]?.id)
      return
    }
    if (event.key === "Backspace" && composerBlocks.length > 0 && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0) {
      event.preventDefault()
      setComposerBlocks((current) => current.slice(0, -1))
      return
    }
    if (event.key === "Backspace" && !promptRef.current && attachments.length > 0) {
      event.preventDefault()
      setAttachments((current) => current.slice(0, -1))
      return
    }
    if (event.key === "Escape" && slashMenuOpen) {
      event.preventDefault()
      setSlashMenuOpen(false)
      return
    }
    if (event.key === "Escape" && mentionMenuOpen) {
      event.preventDefault()
      setMentionMenuOpen(false)
      return
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      setSlashMenuOpen(false)
      sendMessage()
    }
  }

  // Drops only the command token, so a command typed after other text does not
  // take the rest of the message with it.
  const dropSlashToken = (current: string) => current.replace(slashPattern, "").trimEnd()
  const selectSlashCommand = async (id?: string) => {
    setSlashMenuOpen(false)
    const command = slashCommands(language, registeredComposerCommands).find((item) => item.id === id)
    if (command?.contributed) {
      const context = { language }
      try {
        if (command.kind === "action") {
          await command.contributed.onSelect?.(context)
          setPrompt(dropSlashToken)
        } else if (command.contributed.createBlock) {
          setComposerBlocks((current) => [...current, command.contributed!.createBlock!(context)])
          setPrompt(dropSlashToken)
        }
      } catch (cause) {
        error(apiErrorMessage(cause, language === "zh" ? "指令执行失败" : "Command failed"))
      }
      return
    }
    if (id === "file") {
      setPrompt(dropSlashToken)
      composerFileInputRef.current?.click()
      return
    }
    if (id === "stored-file") {
      setPrompt(dropSlashToken)
      openFilePicker("composer")
      return
    }
    if (id === "compact") {
      setPrompt(dropSlashToken)
      void compactCurrentSession()
    }
  }

  const compactCurrentSession = async () => {
    const session = currentSession
    if (!session || isSending) return
    const resolvedModel = activeModelName.trim() || session.model_name || ""
    if (!session.messages.length) {
      error(language === "zh" ? "当前没有可压缩的对话消息" : "No messages to compact")
      return
    }
    const placeholderId = createID()
    const startedAt = new Date().toISOString()
    const pendingMessage: ChatMessage = {
      ...createMessage("assistant", "", []),
      id: placeholderId,
      records: [
        {
          id: createID(),
          kind: "operation",
          round: 1,
          operation: {
            id: createID(),
            type: "context_compact.request",
            source: "model",
            round: 1,
            title: resolvedModel || (language === "zh" ? "压缩对话" : "Compacting"),
            status: "running",
            input: { model: resolvedModel, message_count: session.messages.length },
            createdAt: startedAt,
            updatedAt: startedAt,
          },
        },
      ],
    }
    updateSession(session.id, (current) => ({
      ...current,
      messages: [...current.messages, pendingMessage],
    }))
    const controller = beginRequest(session.id)
    try {
      const { data } = await api.post(`/user/advanced-chat/sessions/${encodeURIComponent(session.id)}/compact`, {
        model: resolvedModel || undefined,
      })
      const serverMsg = normalizeMessage(data?.message)
      updateSession(session.id, (current) => ({
        ...current,
        messages: current.messages.map((m) =>
          m.id === placeholderId
            ? (serverMsg ?? {
                ...pendingMessage,
                records: Array.isArray(data?.operations)
                  ? data.operations.map((op: unknown) => ({ kind: "operation" as const, round: 1, operation: op as any }))
                  : pendingMessage.records,
              })
            : m,
        ),
      }))
      const saved = Number(data?.saved_tokens ?? 0)
      success(
        language === "zh"
          ? `对话上下文已压缩${saved > 0 ? `（节省约 ${saved} tokens）` : ""}`
          : `Context compacted${saved > 0 ? ` (~${saved} tokens saved)` : ""}`,
      )
      void refetchAdvancedSessions()
    } catch (cause) {
      updateSession(session.id, (current) => ({
        ...current,
        messages: current.messages.filter((m) => m.id !== placeholderId),
      }))
      const msg = (cause as { response?: { data?: { error?: string } } })?.response?.data?.error
        || (cause instanceof Error ? cause.message : String(cause))
      error(msg || (language === "zh" ? "压缩对话失败" : "Failed to compact conversation"))
    } finally {
      finishRequest(session.id, controller)
    }
  }

  const selectMentionEntry = (entry: WorkspaceFileEntries["entries"][number]) => {
    if (entry.type === "directory") {
      const token = `${mentionDirectory}${entry.name}/`
      setPrompt((current) => current.replace(/@[^\s]*$/, `@${token}`))
      setMentionMenuOpen(true)
      return
    }
    const relative = `${mentionDirectory}${entry.name}`
    const root = currentSession?.connector_workspace_path || ""
    setComposerBlocks((current) => [...current, {
      id: createID(), commandId: "builtin.workspace-file", kind: "file", label: relative,
      value: { path: relative },
      context: language === "zh" ? `工作区文件：${root ? `${root.replace(/[\\/]+$/, "")}/${relative}` : relative}` : `Workspace file: ${root ? `${root.replace(/[\\/]+$/, "")}/${relative}` : relative}`,
    }])
    setPrompt((current) => current.replace(/@[^\s]*$/, "").trimEnd())
    setMentionMenuOpen(false)
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0)
  }

  const sendMessage = async () => sendMessageWithContent(null)

  // rawText comes from interactive cards (e.g. ask_user answers); it bypasses
  // the composer draft and leaves staged attachments untouched.
  const sendMessageWithContent = async (rawText: string | null, baseMessages?: ChatMessage[], compactSession = false) => {
    if (savingConnectorShell || (rawText === null && isUploadingAttachments)) return
    const content = (rawText ?? promptRef.current).trim()
    const activeAttachments = rawText == null ? attachments : []
    const activeComposerBlocks = rawText == null ? [...composerBlocks] : []
    const session = currentSession
    const resolvedModel = activeModelName.trim()
    if (!session) {
      return
    }
    if (isSharedSession) {
      if (!content && activeAttachments.length === 0 && activeComposerBlocks.length === 0) {
        return
      }
      const messageContent = messageContentWithAttachments(content, activeAttachments)
      const nextTitle = session.title || titleFromMessage(content || activeAttachments[0]?.name || copy.attachmentMessageTitle, copy)
      if (requestsRef.current.has(session.id)) return
      const controller = beginRequest(session.id)
      try {
        const res = await api.post(`/user/enterprise/shared-pools/${encodeURIComponent(sharedSessionPoolID)}/sessions/${encodeURIComponent(session.id)}/messages`, {
          content: contextContentFromBlocks(messageContent, activeComposerBlocks),
          title: nextTitle,
        })
        const payload = isRecord(res.data) ? res.data : {}
        const sharedSession = normalizeSession({ ...(isRecord(payload.session) ? payload.session : {}), messages: payload.messages })
        if (!sharedSession) {
          throw new Error("Shared session not found")
        }
        setLoadedSharedSession(sharedSession)
        if (rawText == null) {
          setPrompt("")
          setAttachments([])
        }
        cancelEdit()
      } catch (err) {
        error(apiErrorMessage(err, language === "zh" ? "发送共享消息失败" : "Failed to send shared message"))
      } finally {
        finishRequest(session.id, controller)
      }
      return
    }
    if (!resolvedModel && activeRunMode !== "agent_group") {
      error(copy.modelRequired)
      return
    }
    if (isAdvanced && activeRunMode !== "agent_group" && !selectedAgent) {
      error(copy.agentSelectRequired)
      return
    }
    if (!selectedAgent?.default_model && activeRunMode !== "agent_group") {
      setModelName(resolvedModel)
    }
    if (isAdvanced && !selectedUserChannel) {
      error(copy.channelRequired)
      return
    }
    if (isAdvanced && (activeRunMode === "assistant" || activeRunMode === "agent_group")) {
      if (!assistantModeEnabled) {
        error(copy.assistantModeDisabled)
        return
      }
      if (activeRunMode === "agent_group") {
        if (!session.agent_group_id) {
          error(agentGroupCopy.groupRequired)
          return
        }
      }
      if (!currentAdvancedSettings.assistant_mcp_tools_enabled && (session.mcp_server_ids || []).length > 0) {
        error(copy.assistantMCPToolsDisabled)
        return
      }
      if (!assistantConnectorToolsEnabled && (session.connector_device_id || session.connector_workspace_path || session.cloud_sandbox_id)) {
        error(copy.assistantWorkspaceToolsDisabled)
        return
      }
    }
    if (!content && activeAttachments.length === 0 && activeComposerBlocks.length === 0) {
      return
    }

    const composerContext = { language }
    const effectiveBlocks: ConversationComposerBlock[] = []
    for (const block of activeComposerBlocks) {
      const command = registeredComposerCommands.find((item) => item.id === block.commandId)
      if (command?.kind === "block" && command.submit === "execute" && command.onSubmit) {
        try {
          const contextText = await command.onSubmit(block, composerContext)
          effectiveBlocks.push(typeof contextText === "string" ? { ...block, context: contextText } : block)
        } catch (cause) {
          error(apiErrorMessage(cause, language === "zh" ? `${block.label}执行失败` : `${block.label} failed`))
          return
        }
      } else effectiveBlocks.push(block)
    }

    const processingStartedAt = Date.now()
    const messageContent = messageContentWithAttachments(content, activeAttachments)
    const userMessage = createMessage("user", messageContent)
    userMessage.composer_blocks = effectiveBlocks
    userMessage.records = conversationRecords(messageContent.trim() ? [{ round: 1, content: messageContent }] : [], [], effectiveBlocks)
    const nextMessages = [...(baseMessages ?? session.messages), userMessage]
    const nextTitle = session.title || titleFromMessage(content || activeAttachments[0]?.name || copy.attachmentMessageTitle, copy)
    updateSession(session.id, (current) => ({
      ...current,
      title: nextTitle,
      messages: nextMessages,
      agent_id: activeRunMode === "agent_group" ? undefined : current.agent_id || defaultAgentID,
      model_name: activeRunMode === "agent_group" ? undefined : resolvedModel,
    }), { materialize: true })
    if (rawText == null) {
      setPrompt("")
      setAttachments([])
      setComposerBlocks([])
    }
    const controller = beginRequest(session.id, activeRunMode === "chat")
    cancelEdit()

    const recordProcessingDuration = () => {
      const duration = Math.max(0, Date.now() - processingStartedAt)
      updateSession(session.id, (current) => ({
        ...current,
        messages: current.messages.map((message) => message.id === userMessage.id ? { ...message, processing_duration_ms: duration } : message),
      }))
    }

    try {
      if (isAdvanced) {
        if (activeRunMode === "assistant" || activeRunMode === "agent_group") {
          const assistantMessage = createMessage("assistant", "", [])
          updateSession(session.id, (current) => ({
            ...current,
            user_channel_id: selectedUserChannel?.id || current.user_channel_id,
            messages: [...current.messages, assistantMessage],
            latest_run: {
              id: "",
              session_id: session.id,
              assistant_message_id: assistantMessage.id,
              mode: activeRunMode,
              status: "queued",
              status_message: "assistant_started",
            },
          }))
          try {
            const res = await api.post("/user/advanced-chat/completions", {
              session_id: session.id,
              title: nextTitle,
              model: activeRunMode === "agent_group" ? "" : resolvedModel,
              channel_id: selectedUserChannel?.id || 0,
              mode: activeRunMode,
              messages: advancedMessagePayload([userMessage]),
              agent_id: activeRunMode === "agent_group" ? "" : session.agent_id || defaultAgentID,
              agent_group_id: session.agent_group_id || "",
              skill_ids: session.skill_ids,
              mcp_server_ids: session.mcp_server_ids,
				knowledge_base_ids: session.knowledge_base_ids,
              connector_device_id: session.cloud_sandbox_id ? "" : session.connector_device_id || "",
              connector_workspace_path: session.cloud_sandbox_id ? "" : session.connector_workspace_path || "",
              workspace_id: session.workspace_id || "",
              cloud_sandbox_id: session.cloud_sandbox_id || "",
              connector_auto_approve: session.connector_auto_approve,
              connector_windows_shell: session.connector_windows_shell || "cmd",
              connector_approval_mode: connectorApprovalModeFor(session),
              connector_command_prefixes: session.connector_command_prefixes,
              max_tokens: session.max_tokens || 0,
              temperature: session.temperature ?? null,
              reasoning_effort: session.reasoning_effort || "",
              auto_compress_context: session.auto_compress_context,
              disabled_tool_groups: session.disabled_tool_groups || [],
              stream: false,
            }, { signal: controller.signal })
            const serverSession = normalizeSession(res.data?.session)
            if (serverSession) {
              setSessions((current) => upsertSession(current, serverSession))
              setActiveSessionID(serverSession.id)
              navigate(`/chat/session/${encodeURIComponent(serverSession.id)}`, { replace: true })
            }
            void refetchAdvancedSessions()
          } catch (err) {
            if (controller.signal.aborted) return
            updateSession(session.id, (current) => ({
              ...current,
              latest_run: undefined,
              messages: current.messages.filter((message) => message.id !== assistantMessage.id),
            }))
            throw err
          }
          return
        }

        const assistantMessage = createMessage("assistant", "", [])
        let assistantMessageID = assistantMessage.id
        const upsertAssistantMessage = (updater: (message: ChatMessage) => ChatMessage) => {
          updateSession(session.id, (current) => {
            const existing = current.messages.find((message) => message.id === assistantMessageID)
            const updatedMessage = updater(existing || { ...assistantMessage, id: assistantMessageID })
            const existingOperations = (updatedMessage.records || []).flatMap((record) => record.kind === "operation" ? [record.operation] : [])
            const nextMessage = {
              ...updatedMessage,
              records: conversationRecords(updatedMessage.content_parts || [], updatedMessage.tool_calls || [], [], existingOperations),
              updated_at: new Date().toISOString(),
            }
            return {
              ...current,
              messages: existing
                ? current.messages.map((message) => message.id === assistantMessageID ? nextMessage : message)
                : [...current.messages, nextMessage],
            }
          })
        }

        let accumulatedText = ""
        // Text arrives one delta per token and every commit re-renders the
        // conversation, so applying a delta as it landed meant a full rebuild per
        // token. Text is the only high-frequency event: buffer it and commit at
        // most once per `assistantTextFlushMs`. Status changes, tool calls and
        // the final message still commit immediately so ordering is unchanged.
        let pendingTextDeltas: Array<{ round: number; delta: string }> = []
        let pendingTimer = 0
        let lastFlushAt = 0
        const flushAssistantText = () => {
          if (pendingTimer) {
            window.clearTimeout(pendingTimer)
            pendingTimer = 0
          }
          if (!pendingTextDeltas.length) {
            return
          }
          lastFlushAt = Date.now()
          const deltas = pendingTextDeltas
          pendingTextDeltas = []
          // `accumulatedText` is the full text so far, so it is always ahead of
          // whatever is buffered; reading it at flush time cannot drop a delta.
          const text = accumulatedText
          upsertAssistantMessage((message) => ({
            ...message,
            content: text,
            content_parts: deltas.reduce((parts, item) => appendContentPart(parts, item.round, item.delta), message.content_parts || []),
          }))
        }
        const scheduleAssistantText = () => {
          if (pendingTimer) {
            return
          }
          // Leading edge first: the first token of a burst shows up right away,
          // the rest of the burst rides along until the interval has passed.
          const wait = Math.max(0, assistantTextFlushMs - (Date.now() - lastFlushAt))
          pendingTimer = window.setTimeout(() => {
            pendingTimer = 0
            flushAssistantText()
          }, wait)
        }
        try {
          const token = getAuthToken()
          const response = await fetch(apiURL("/api/user/advanced-chat/completions"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              session_id: session.id,
              title: nextTitle,
              model: resolvedModel,
              channel_id: selectedUserChannel?.id || 0,
              mode: activeRunMode,
              messages: advancedMessagePayload([userMessage]),
              agent_id: session.agent_id || defaultAgentID,
              agent_group_id: session.agent_group_id || "",
              skill_ids: session.skill_ids,
              mcp_server_ids: session.mcp_server_ids,
				knowledge_base_ids: session.knowledge_base_ids,
              connector_device_id: "",
              connector_workspace_path: "",
              workspace_id: session.workspace_id || "",
              connector_auto_approve: false,
              connector_approval_mode: "sandbox",
              connector_command_prefixes: [],
              max_tokens: session.max_tokens || 0,
              temperature: session.temperature ?? null,
              reasoning_effort: session.reasoning_effort || "",
              auto_compress_context: session.auto_compress_context,
              disabled_tool_groups: session.disabled_tool_groups || [],
              stream: selectedAgent?.stream === true,
              progress_stream: true,
            }),
            signal: controller.signal,
          })
          if (!response.ok) {
            // 402 is the quota gate rejecting the run before it starts. Show the reason
            // instead of the `quota_exceeded` machine code the body carries.
            if (response.status === 402) {
              throw new Error(language === "zh" ? "额度已用尽，请联系管理员调整额度。" : "Your quota is used up. Ask an administrator to raise it.")
            }
            throw new Error(await responseErrorMessage(response))
          }
          if (!response.body) {
            throw new Error(copy.emptyResponse)
          }

          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          const handleStreamEvent = (event: ParsedSSEEvent | null) => {
            if (!event || controller.signal.aborted) {
              return
            }
            if (event.type === "text") {
              const delta = typeof event.payload.delta === "string" ? event.payload.delta : ""
              if (!delta) {
                return
              }
              const round = typeof event.payload.round === "number" && Number.isFinite(event.payload.round) ? event.payload.round : 1
              accumulatedText += delta
              pendingTextDeltas.push({ round, delta })
              scheduleAssistantText()
            } else if (event.type === "status") {
              flushAssistantText()
              const serverMessageID = stringFromUnknown(event.payload.assistant_message_id)
              if (serverMessageID && serverMessageID !== assistantMessageID) {
                const previousID = assistantMessageID
                assistantMessageID = serverMessageID
                updateSession(session.id, (current) => ({
                  ...current,
                  messages: current.messages.some((message) => message.id === previousID)
                    ? current.messages.filter((message) => message.id !== serverMessageID).map((message) => message.id === previousID ? { ...message, id: serverMessageID } : message)
                    : current.messages,
                }))
              }
              const runID = stringFromUnknown(event.payload.run_id)
              if (runID) updateSession(session.id, (current) => ({
                ...current,
                latest_run: {
                  id: runID, session_id: session.id, assistant_message_id: assistantMessageID,
                  mode: activeRunMode, status: "running", current_round: 0, tool_call_details: [],
                },
              }))
              const statusText = streamStatusText(event.payload, copy, language)
              if (!statusText || accumulatedText) {
                return
              }
              upsertAssistantMessage((message) => ({ ...message, content: statusText }))
            } else if (event.type === "tool_call") {
              flushAssistantText()
              const streamedTasks = sessionTasksFromToolCall(event.payload.name, event.payload.status, event.payload.result)
              if (streamedTasks) {
                setSessionTasks(streamedTasks)
              }
              const nextToolCalls = normalizeToolCalls([event.payload])
              if (nextToolCalls.length === 0) {
                return
              }
              upsertAssistantMessage((message) => ({ ...message, tool_calls: mergeToolCalls(message.tool_calls || [], nextToolCalls) }))
            } else if (event.type === "operation") {
              flushAssistantText()
              const op = event.payload as unknown as ConversationOperation
              if (!op || typeof op.id !== "string" || typeof op.type !== "string") {
                return
              }
              upsertAssistantMessage((message) => {
                const currentOps = (message.records || []).flatMap((record) => record.kind === "operation" ? [record.operation] : [])
                const mergedOps = mergeConversationOperations(currentOps, [op])
                return {
                  ...message,
                  records: conversationRecords(message.content_parts || [], message.tool_calls || [], [], mergedOps),
                }
              })
            } else if (event.type === "done") {
              // The final message carries the complete text and parts, so a
              // buffered delta would only add a redundant commit.
              if (pendingTimer) {
                window.clearTimeout(pendingTimer)
                pendingTimer = 0
              }
              pendingTextDeltas = []
              const reportedContent = typeof event.payload.message?.content === "string" ? event.payload.message.content : ""
              const finalContent = preferCompleteText(accumulatedText, reportedContent)
              const finalParts = normalizeContentParts(event.payload.message?.content_parts, finalContent)
              const finalToolCalls = normalizeToolCalls(event.payload.tool_call_details)
              const finalRecords = readConversationRecords(event.payload.message?.records)
              const finalOperations = finalRecords.flatMap((record) => record.kind === "operation" ? [record.operation] : [])
              // A turn that ran out of tool rounds is paused, not finished; saying so
              // is the difference between "done" and "gave up without a word".
              if (event.payload.finish_reason === "tool_round_limit") {
                error(language === "zh" ? "本轮工具调用已达上限，回复“继续”可以让它接着做。" : "This turn hit its tool-call limit. Reply “continue” to let it carry on.")
              }
              upsertAssistantMessage((message) => {
                const currentOps = (message.records || []).flatMap((record) => record.kind === "operation" ? [record.operation] : [])
                const mergedOps = finalOperations.length ? finalOperations : currentOps
                return {
                  ...message,
                  content: finalContent || copy.emptyResponse,
                  content_parts: finalParts,
                  tool_calls: finalToolCalls,
                  records: conversationRecords(finalParts, finalToolCalls, [], mergedOps),
                  input_tokens: tokenCountFromPayload(event.payload.input_tokens),
                  output_tokens: tokenCountFromPayload(event.payload.output_tokens),
                  cached_input_tokens: tokenCountFromPayload(event.payload.cached_input_tokens),
                }
              })
              updateSession(session.id, (current) => current.latest_run?.assistant_message_id === assistantMessageID
                ? { ...current, latest_run: { ...current.latest_run, status: "completed", finished_at: new Date().toISOString() } }
                : current)
            } else if (event.type === "error") {
              throw new Error(typeof event.payload.error === "string" ? event.payload.error : copy.sendFailed)
            }
          }
          for (;;) {
            const { done, value } = await reader.read()
            if (done) {
              break
            }
            buffer += decoder.decode(value, { stream: true })
            const parts = buffer.split(/\r?\n\r?\n/)
            buffer = parts.pop() || ""
            for (const part of parts) {
              handleStreamEvent(parseSSEEvent(part))
            }
          }
          // TextDecoder keeps an incomplete UTF-8 sequence between reads.
          // Flush it before parsing the final SSE frame so the last characters
          // cannot disappear when the upstream closes the stream.
          buffer += decoder.decode()
          if (buffer.trim()) {
            handleStreamEvent(parseSSEEvent(buffer))
          }
        } catch (err) {
          // Commit anything still buffered: the abort and error paths below
          // inspect message.content, which would otherwise look empty mid-frame.
          flushAssistantText()
          if (err instanceof DOMException && err.name === "AbortError") {
            updateSession(session.id, (current) => ({
              ...current,
              messages: current.messages.map((message) =>
                message.id === assistantMessageID && !message.content.trim()
                  ? { ...message, content: copy.stopped }
                  : message
              ),
            }))
          } else {
            // While a run starts, its bubble carries the "thinking" status line as
            // its content. That is not an answer, so a turn that failed before
            // saying anything must not be kept as if it had.
            const said = (message: ChatMessage) =>
              Boolean(message.content.trim()) && message.content.trim() !== copy.streamThinking
            updateSession(session.id, (current) => ({
              ...current,
              messages: current.messages.filter((message) => message.id !== assistantMessageID || said(message) || (message.tool_calls || []).length > 0),
            }))
            error(apiErrorMessage(err, err instanceof Error ? err.message : copy.sendFailed))
          }
        } finally {
          // A timer outliving the stream would commit into a session that has
          // already been finalised.
          if (pendingTimer) {
            window.clearTimeout(pendingTimer)
            pendingTimer = 0
          }
          pendingTextDeltas = []
          if (requestsRef.current.get(session.id)?.controller === controller) void refetchAdvancedSessions()
        }
        return
      }

    } catch (err) {
      error(apiErrorMessage(err, err instanceof Error ? err.message : copy.sendFailed))
    } finally {
      recordProcessingDuration()
      finishRequest(session.id, controller)
    }
  }

  const beginEditMessage = (message: ChatMessage) => {
    if (message.role !== "user") return
    setEditingMessageID(message.id)
    const parsed = parseMessageAttachments(message.content)
    setEditingText(parsed.text)
    setEditingAttachments(parsed.attachments.map(chatAttachmentFromParsed))
  }

  const saveEditedMessage = async () => {
    const content = messageContentWithAttachments(editingText.trim(), editingAttachments)
    if (isSharedSession || !currentSession || !editingMessageID || !content.trim()) return
    const editedIndex = currentSession.messages.findIndex((message) => message.id === editingMessageID && message.role === "user")
    if (editedIndex < 0) return
    const retained = currentSession.messages.slice(0, editedIndex)
    await stopActiveTask()
    try {
      if (isAdvanced)
        await api.post(`/user/advanced-chat/sessions/${encodeURIComponent(currentSession.id)}/messages/${encodeURIComponent(editingMessageID)}/restart`)
      updateSession(currentSession.id, (session) => ({ ...session, messages: retained, latest_run: undefined }), { persist: false })
      cancelEdit()
      await sendMessageWithContent(content, retained)
    } catch (err) {
      error(apiErrorMessage(err, copy.sendFailed))
    }
  }

  const copyMessage = async (message: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(messageDisplayContent(message, activeRun, copy))
      success(copy.messageCopied)
    } catch {
      error(copy.copyFailed)
    }
  }

  const forkMessage = async (message: ChatMessage) => {
    if (!currentSession || !chatForkEnabled) return
    try {
      const result = await api.post(`/user/advanced-chat/sessions/${encodeURIComponent(currentSession.id)}/fork`, { message_id: message.id })
      const sessionID = String(result.data?.id ?? "")
      if (!sessionID) throw Error("Forked session was not returned")
      await refetchAdvancedSessions()
      navigate(`/chat/session/${encodeURIComponent(sessionID)}`)
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "创建分支失败" : "Could not create chat fork"))
    }
  }

  // The rows below are memoised, so their callbacks have to keep a stable
  // identity or every commit re-renders the whole conversation. Each wrapper
  // calls through a ref instead of closing over the handler, so it stays fresh
  // without the wrapper itself changing.
  const chatActionsRef = useRef({ copyMessage, forkMessage, decideConnectorApproval })
  chatActionsRef.current = { copyMessage, forkMessage, decideConnectorApproval }
  const onCopyMessage = useCallback((message: ChatMessage) => void chatActionsRef.current.copyMessage(message), [])
  const onForkMessage = useCallback((message: ChatMessage) => void chatActionsRef.current.forkMessage(message), [])
  const onDecideConnectorApproval = useCallback((taskID: string, approved: boolean) => void chatActionsRef.current.decideConnectorApproval(taskID, approved), [])

  const sessionRowActionsRef = useRef({ selectSession, setSessionPendingDeletion, setSessionPendingClear, renameSessionTitle, regenerateSessionTitle, setWorkspaceMoveSessionID, setWorkspaceSelectionOpen, setSessionArchived })
  sessionRowActionsRef.current = { selectSession, setSessionPendingDeletion, setSessionPendingClear, renameSessionTitle, regenerateSessionTitle, setWorkspaceMoveSessionID, setWorkspaceSelectionOpen, setSessionArchived }
  const sessionRowActions = useMemo<SessionRowActions>(() => ({
    select: (sessionID) => sessionRowActionsRef.current.selectSession(sessionID),
    requestDelete: (session) => sessionRowActionsRef.current.setSessionPendingDeletion(session),
    rename: (session) => sessionRowActionsRef.current.renameSessionTitle(session),
    regenerate: (session) => void sessionRowActionsRef.current.regenerateSessionTitle(session),
    moveToWorkspace: (sessionID) => {
      sessionRowActionsRef.current.setWorkspaceMoveSessionID(sessionID)
      sessionRowActionsRef.current.setWorkspaceSelectionOpen(true)
    },
    clearMessages: (session) => sessionRowActionsRef.current.setSessionPendingClear(session),
    archive: (session) => sessionRowActionsRef.current.setSessionArchived(session, true),
    unarchive: (session) => sessionRowActionsRef.current.setSessionArchived(session, false),
  }), [])

  const handleMessageSelectionContextMenu = () => {
    const selection = window.getSelection()
    const rawText = selection?.toString().replace(/\s+/g, " ").trim() || ""
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    if (!rawText || !range || !messagesViewportRef.current?.contains(range.commonAncestorContainer)) {
      return
    }
    setMessageSelectionMenu({ text: rawText.slice(0, 12000) })
  }

  const copySelectedMessageText = async () => {
    if (!messageSelectionMenu) {
      return
    }
    try {
      await navigator.clipboard.writeText(messageSelectionMenu.text)
      success(copy.messageCopied)
    } catch {
      error(copy.copyFailed)
    } finally {
      setMessageSelectionMenu(null)
    }
  }

  const quoteSelectedMessageText = () => {
    if (!messageSelectionMenu) {
      return
    }
    const text = messageSelectionMenu.text
    setComposerBlocks((current) => [...current, {
      id: createID(), commandId: "builtin.quote", kind: "quote",
      label: language === "zh" ? "引用" : "Quote", value: { text },
      context: language === "zh" ? `引用内容：\n${text}` : `Quoted text:\n${text}`,
    }])
    setMessageSelectionMenu(null)
    window.setTimeout(() => composerTextareaRef.current?.focus(), 0)
  }

  const searchSelectedMessageText = async (provider: "bing" | "google" | "baidu") => {
    if (!messageSelectionMenu) {
      return
    }
    const query = encodeURIComponent(messageSelectionMenu.text)
    const url = provider === "bing"
      ? `https://www.bing.com/search?q=${query}`
      : provider === "google"
        ? `https://www.google.com/search?q=${query}`
        : `https://www.baidu.com/s?wd=${query}`
    setMessageSelectionMenu(null)
    // In the desktop app a new window is a browser window we do not own, so the
    // search goes to the system browser instead.
    if (isDesktop && window.veloceDesktop?.openExternalURL) {
      await window.veloceDesktop.openExternalURL(url)
      return
    }
    window.open(url, "_blank", "noopener,noreferrer")
  }

  const handleAttachmentFiles = async (files: FileList | null, target: AttachmentTarget = "composer") => {
    if (!isAdvanced || !files?.length) {
      return
    }
    if (!currentAdvancedSettings.file_storage_enabled) {
      error(fileCopy.storageDisabled)
      return
    }
    if (isUploadingAttachments) {
      return
    }
    setIsUploadingAttachments(true)
    const next: ChatAttachment[] = []
    try {
      for (const file of Array.from(files)) {
        const validationError = validateAttachment(file, currentAdvancedSettings, copy)
        if (validationError) {
          error(validationError)
          continue
        }
        const data = await fileAsDataURL(file)
        const res = await api.post("/user/advanced-chat/files", {
          name: file.name,
          mime_type: file.type || "application/octet-stream",
          data,
          source: "upload",
        })
        const storedFile = normalizeStoredFile(res.data?.file)
        if (!storedFile) {
          continue
        }
        if (selectedSharedPoolID) {
          await api.post(`/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/files`, { id: storedFile.id })
        }
        next.push(attachmentFromStoredFile(storedFile, normalizeStoredFileContent(res.data?.content)))
      }
      if (next.length > 0) {
        appendAttachments(target, next)
        void queryClient.invalidateQueries({ queryKey: advancedFilesQueryKey })
        if (selectedSharedPoolID) {
          void queryClient.invalidateQueries({ queryKey: ["enterprise-shared-pool-files", selectedSharedPoolID] })
        }
        void queryClient.invalidateQueries({ queryKey: ["advanced-chat-user-settings"] })
      }
    } catch (err) {
      error(apiErrorMessage(err, fileCopy.uploadFailed))
    } finally {
      setIsUploadingAttachments(false)
    }
  }

  const selectStoredFile = async (file: StoredFile) => {
    const targetAttachments = filePickerTarget === "editor" ? editingAttachments : attachments
    if (targetAttachments.some((attachment) => attachment.storage_id === file.id)) {
      setIsFilePickerOpen(false)
      return
    }
    setSelectingFileID(file.id)
    try {
      const source = selectedSharedPoolID
        ? `/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/files/${encodeURIComponent(file.id)}/content`
        : `/user/advanced-chat/files/${encodeURIComponent(file.id)}/content`
      const res = await api.get(source)
      const content = normalizeStoredFileContent(res.data)
      appendAttachments(filePickerTarget, [attachmentFromStoredFile(file, content)])
      setIsFilePickerOpen(false)
    } catch (err) {
      error(apiErrorMessage(err, fileCopy.selectFailed))
    } finally {
      setSelectingFileID("")
    }
  }

  const appendAttachments = (target: AttachmentTarget, next: ChatAttachment[]) => {
    if (target === "editor") {
      setEditingAttachments((current) => mergeAttachments(current, next).slice(0, 8))
      return
    }
    setAttachments((current) => mergeAttachments(current, next).slice(0, 8))
  }

  const openFilePicker = (target: AttachmentTarget) => {
    setFilePickerTarget(target)
    setIsFilePickerOpen(true)
  }

  const selectSharedPoolSession = async (sessionID: string) => {
    if (!selectedSharedPoolID || loadingSharedSessionID) {
      return
    }
    setLoadingSharedSessionID(sessionID)
    try {
      const res = await api.get(`/user/enterprise/shared-pools/${encodeURIComponent(selectedSharedPoolID)}/sessions/${encodeURIComponent(sessionID)}`)
      const payload = isRecord(res.data) ? res.data : {}
      const session = normalizeSession({ ...(isRecord(payload.session) ? payload.session : {}), messages: payload.messages })
      if (!session) {
        throw new Error("Shared session not found")
      }
      setSessions((current) => current.filter((item) => item.id !== session.id && item.id !== sharedSessionID))
      setLoadedSharedSession(session)
      setSharedSessionID(session.id)
      setSharedSessionPoolID(selectedSharedPoolID)
      setActiveSessionID(session.id)
      navigate(`/chat/session/${encodeURIComponent(session.id)}`)
      setIsSessionsSidebarOpen(false)
      cancelEdit()
    } catch (err) {
      error(apiErrorMessage(err, language === "zh" ? "加载共享会话失败" : "Failed to load shared session"))
    } finally {
      setLoadingSharedSessionID("")
    }
  }

  const removeAttachment = (id: string) => {
    setAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }

  const removeEditingAttachment = (id: string) => {
    setEditingAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }

  const attachmentMenuButton = (target: AttachmentTarget, className = "") => {
    const disabled = !currentAdvancedSettings.file_storage_enabled
    return (
      <Button type="button" variant="ghost" size="icon" className={cn("h-5 w-5 shrink-0 rounded-full", className)} disabled={disabled} aria-label={copy.addAttachment} onClick={() => {
        setFilePickerTarget(target)
        setPrompt("/")
        setSlashMenuOpen(true)
        window.setTimeout(() => composerTextareaRef.current?.focus(), 0)
      }}>
        <Plus size={16} />
      </Button>
    )
  }

  const advancedComposerActionButton = (className = "") => {
    const canInterrupt = !isSharedSession && (isProcessingLive || pendingConnectorApprovals.length > 0)
    const hasDraft = Boolean(prompt.trim() || attachments.length || composerBlocks.length)
    const waitingForRun = canInterrupt && !isStreamActive && !activeRunID
    const stopTitle = waitingForRun ? copy.taskStarting : copy.stopTask
    const sendTitle = canInterrupt
      ? (language === "zh" ? "打断并发送" : language === "ja" ? "中断して送信" : "Interrupt and send")
      : activeRunMode === "assistant" ? copy.runAssistant : activeRunMode === "agent_group" ? agentGroupCopy.runAgentGroup : copy.send
    return (
      <span className="inline-flex items-center gap-1">
        {canInterrupt && (
          <>
          {waitingForRun && <span role="status" className="whitespace-nowrap text-xs text-muted-foreground">{stopTitle}</span>}
          <Button
            type="button"
            size="icon"
            className={className}
            disabled={isStopping || waitingForRun}
            onClick={stopActiveTask}
            title={stopTitle}
            aria-label={stopTitle}
          >
            {waitingForRun ? <Loader2 size={12} className="animate-spin" /> : <span className="h-2.5 w-2.5 rounded-[1px] bg-current" />}
          </Button>
          </>
        )}
        {(!canInterrupt || hasDraft) && (
          <Button
            type="button"
            size="icon"
            className={className}
            disabled={!hasDraft || isUploadingAttachments || (isSharedSession && isSending)}
            onClick={sendMessage}
            title={sendTitle}
            aria-label={sendTitle}
          >
            <ArrowUp size={16} />
          </Button>
        )}
      </span>
    )
  }

  const agentWorkStatusButton = (className = "") => {
    if (!showAgentWorkStatus) {
      return null
    }
    const workingCount = agentWork?.agents.filter((agent) => agent.working).length || 0
    const title = workingCount > 0
      ? agentGroupCopy.workStatusActive.replace("{count}", String(workingCount))
      : agentGroupCopy.workStatus
    return (
      <Button
        type="button"
        variant="outline"
        size="icon"
        className={cn(className, workingCount > 0 && "border-primary/40 bg-primary/5 text-primary")}
        onClick={() => setIsAgentWorkOpen(true)}
        title={title}
        aria-label={title}
      >
        <Activity size={16} />
      </Button>
    )
  }

  const composerModeControl = (compact = false) => {
    const chatLocked = Boolean((currentSession?.messages.length || 0) > 0 || isActiveRunRunning)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant={compact ? "ghost" : "outline"} className={compact ? "h-7 w-auto justify-start px-2 text-xs" : "h-8 w-full justify-between gap-2 px-2 text-xs"}>
            <span className="truncate">{runModeLabel(activeRunMode, copy, agentGroupCopy)}</span>
            {!compact && <ArrowDown className="h-3.5 w-3.5 rotate-180" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-40">
          <DropdownMenuRadioGroup value={activeRunMode} onValueChange={(value) => setSessionRunMode(value as ChatRunMode)}>
            {(["chat", "assistant", "agent_group"] as const).map((mode) => {
              const disabled = (mode === "chat" && chatLocked) || ((mode === "assistant" || mode === "agent_group") && !assistantModeEnabled)
              return <DropdownMenuRadioItem key={mode} value={mode} disabled={disabled}>{runModeLabel(mode, copy, agentGroupCopy)}</DropdownMenuRadioItem>
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const composerAgentControl = (compact = false) => {
    if (!isAdvanced || activeRunMode === "agent_group") {
      return null
    }
    const label = selectedAgent ? agentDisplayName(selectedAgent) : copy.selectAgent
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant={compact ? "ghost" : "outline"} className={compact ? "h-7 max-w-32 justify-start gap-1 px-2 text-xs" : "h-8 w-full justify-between gap-2 px-2 text-xs"} title={label}>
            <Bot size={14} className="shrink-0" />
            <span className="truncate">{label}</span>
            {!compact && <ArrowDown className="h-3.5 w-3.5 shrink-0 rotate-180" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="max-h-56 w-52">
          {agents.length === 0 ? (
            <div className="px-2 py-4 text-center text-xs text-muted-foreground">{copy.noAgents}</div>
          ) : (
            <DropdownMenuRadioGroup value={currentSession?.agent_id || defaultAgentID} onValueChange={setSessionAgent}>
              {agents.map((agent) => (
                <DropdownMenuRadioItem key={agent.id} value={agent.id} className="min-h-9">
                  <span className="truncate">{agentDisplayName(agent)}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const composerModelControl = () => {
    if (activeRunMode === "agent_group") {
      return null
    }
    const reasoningOptions = [
      { value: "", label: copy.reasoningDefault },
      { value: "minimal", label: copy.reasoningMinimal },
      { value: "low", label: copy.reasoningLow },
      { value: "medium", label: copy.reasoningMedium },
      { value: "high", label: copy.reasoningHigh },
      { value: "max", label: copy.reasoningMax },
    ]
    const selectedReasoning = currentSession?.reasoning_effort || ""
    const isKnownReasoning = reasoningOptions.some((option) => option.value === selectedReasoning)
    const reasoningSelection = isKnownReasoning ? (selectedReasoning || "__default__") : "__custom__"
    const reasoningLabel = reasoningOptions.find((option) => option.value === selectedReasoning)?.label || (selectedReasoning ? `${copy.reasoningCustom}: ${selectedReasoning}` : copy.reasoningDefault)
    const modelLabel = activeModelName || copy.selectModel
    const controlLabel = `${modelLabel} ${reasoningLabel}`
    const selectReasoning = (value: string) => {
      if (value === "__custom__") {
        openCustomReasoningDialog()
        return
      }
      if (currentSession) {
        updateSession(currentSession.id, (session) => ({ ...session, reasoning_effort: value }), { persist: true })
      }
    }
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" className="h-5 max-w-36 justify-between gap-1 rounded-lg px-2 text-[11px]" title={controlLabel}>
            <span className="min-w-0 truncate"><span>{modelLabel}</span><span className="ml-1 text-muted-foreground">{reasoningLabel}</span></span>
            <ChevronDown className="h-3 w-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-44">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-8 text-xs">{copy.selectModel}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-56 w-56 overflow-y-auto">
              <DropdownMenuRadioGroup value={activeModelName} onValueChange={handleGroupedModelChange}>
                {modelChannelGroups.map((group) => (
                  <div key={`${group.id}:${group.name}`}>
                    {group.name ? <DropdownMenuLabel className="text-[10px] font-medium text-muted-foreground">{group.name}</DropdownMenuLabel> : null}
                    {group.models.map((model) => <DropdownMenuRadioItem key={`${group.id}:${model}`} value={model} className="min-h-8 text-xs"><span className="truncate">{model}</span></DropdownMenuRadioItem>)}
                  </div>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="min-h-8 text-xs">{copy.reasoningEffort}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-44">
              <DropdownMenuRadioGroup value={reasoningSelection} onValueChange={(value) => selectReasoning(value === "__default__" ? "" : value)}>
                {reasoningOptions.map((option) => <DropdownMenuRadioItem key={option.value || "default"} value={option.value || "__default__"} className="min-h-8 text-xs">{option.label}</DropdownMenuRadioItem>)}
                <DropdownMenuRadioItem value="__custom__" className="min-h-8 text-xs">{copy.reasoningCustom}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const composerApprovalControl = (compact = false) => {
    if (activeRunMode === "chat") {
      return null
    }
    const approvalMode = connectorApprovalModeFor(currentSession)
    const selectApprovalMode = (nextMode: ConnectorApprovalMode) => {
      if (!currentSession) {
        return
      }
      if (nextMode === "assistant" && !currentAdvancedSettings.connector_approval_agent_id) {
        error(approvalModeCopy.agentRequired)
        return
      }
      updateSession(currentSession.id, (session) => ({
        ...session,
        connector_auto_approve: nextMode === "full_access",
        connector_approval_mode: nextMode,
      }), { persist: true })
    }
    const labels: Record<ConnectorApprovalMode, string> = {
      sandbox: approvalModeCopy.sandbox,
      full_access: approvalModeCopy.fullAccess,
      assistant: approvalModeCopy.assistant,
    }
    const icons = { sandbox: Shield, full_access: ShieldCheck, assistant: Bot }
    const ApprovalIcon = icons[approvalMode]
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={compact ? "ghost" : "outline"}
            className={compact ? "h-7 w-auto justify-start gap-1.5 px-2 text-xs" : "h-8 w-full justify-between gap-2 px-2 text-xs"}
          >
            {compact && <ApprovalIcon size={14} />}
            <span className="truncate">{labels[approvalMode]}</span>
            {!compact && <ChevronDown className="h-3.5 w-3.5" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuRadioGroup value={approvalMode} onValueChange={(value) => selectApprovalMode(value as ConnectorApprovalMode)}>
            {(["sandbox", "full_access", "assistant"] as const).map((mode) => {
              const disabled = mode === "assistant" && !currentAdvancedSettings.connector_approval_agent_id
              const ApprovalOptionIcon = icons[mode]
              return (
                <DropdownMenuRadioItem key={mode} value={mode} disabled={disabled} className="gap-2">
                  <ApprovalOptionIcon size={15} className="shrink-0" />
                  <span>{labels[mode]}</span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const composerAgentGroupControl = () => {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" className="h-8 w-full justify-between gap-2 px-2 text-xs" disabled={isFetchingAgentGroups}>
            <span className="truncate">{currentAgentGroup?.name || agentGroupCopy.selectGroup}</span>
            <ArrowDown className="h-3.5 w-3.5 rotate-180" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-64">
          {isFetchingAgentGroups ? (
            <div className="px-2 py-3 text-center text-xs text-muted-foreground">{agentGroupCopy.loadingGroups}</div>
          ) : agentGroups.length === 0 ? (
            <div className="px-2 py-3 text-center text-xs text-muted-foreground">{agentGroupCopy.noGroups}</div>
          ) : agentGroups.map((group) => (
            <DropdownMenuItem key={group.id} onSelect={() => setSessionAgentGroup(group.id)} className="min-h-10 justify-between">
              <span className="min-w-0 truncate">{group.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{agentGroupChiefCount(group)} chief</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  function cancelEdit() {
    setEditingMessageID("")
    setEditingText("")
    setEditingAttachments([])
    setFilePickerTarget("composer")
  }

  const composerEnvironmentControls = () => {
    const selectedWorkspace = workspaces.find((workspace) => workspace.id === currentSession?.workspace_id)
    const workspaceLabel = selectedWorkspace?.name || (language === "zh" ? "选择工作区" : "Select workspace")
    return (
      <div className="flex flex-wrap items-center gap-2 px-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" className="h-8 max-w-72 justify-start gap-1.5 rounded-lg px-2 text-xs" title={selectedWorkspace ? `${selectedWorkspace.name} · ${selectedWorkspace.path}` : workspaceLabel}>
              <Folder size={14} className="shrink-0 text-muted-foreground" />
              <span className="truncate">{workspaceLabel}</span>
              <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="max-h-72 w-80 overflow-y-auto">
            {workspaces.map((workspace) => (
              <DropdownMenuItem key={workspace.id} onSelect={() => assignWorkspaceToCurrentSession(workspace)} className="min-h-9 justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2"><FolderOpen size={14} className="shrink-0 text-muted-foreground" /><span className="truncate">{workspace.name}</span><span className="truncate font-mono text-[11px] text-muted-foreground">{workspace.path}</span></span>
                {workspace.id === currentSession?.workspace_id && <Check size={14} className="shrink-0 text-primary" />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => {
              void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey })
              setWorkspaceCreateForSessionID(currentSession?.id || "")
              setWorkspaceMoveSessionID("")
              setNewWorkspaceName("")
              setNewWorkspacePath("")
              setNewWorkspaceDeviceID("")
              setNewWorkspaceDialogOpen(true)
            }} className="mt-1 min-h-9 border-t border-border pt-2">
              <Plus size={14} />{language === "zh" ? "新建工作区" : "Create workspace"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  }

  const advancedComposer = () => (
    <>
      <div className="rounded-xl border border-border bg-card p-1 shadow-md">
        <div className="relative min-w-0 flex-1">
          {mentionMenuOpen && mentionMatch && currentConnectorDeviceID && (() => {
            const entries = (mentionFilesQuery.data?.entries || []).filter((entry) => entry.name.toLowerCase().startsWith(mentionFilter))
            return <div className="absolute bottom-full left-0 z-50 mb-2 max-h-[min(24rem,50vh)] w-full overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-xl animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-150" role="listbox" aria-label={language === "zh" ? "工作区文件" : "Workspace files"}>
              <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">{mentionDirectory ? `@${mentionDirectory}` : (language === "zh" ? "文件" : "Files")}</div>
              {mentionFilesQuery.isLoading ? <div className="px-2 py-4 text-sm text-muted-foreground">{language === "zh" ? "加载中..." : "Loading..."}</div> : entries.length === 0 ? <div className="px-2 py-4 text-sm text-muted-foreground">{language === "zh" ? "没有匹配文件" : "No matching files"}</div> : entries.slice(0, 80).map((entry) => <button key={entry.path} type="button" className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-left hover:bg-muted" onMouseDown={(event) => event.preventDefault()} onClick={() => selectMentionEntry(entry)}>
                {entry.type === "directory" ? <Folder size={16} className="shrink-0 text-primary" /> : <FileText size={16} className="shrink-0 text-muted-foreground" />}<span className="min-w-0 flex-1 truncate font-mono text-xs">{entry.name}</span><span className="text-[11px] text-muted-foreground">{entry.type === "directory" ? ">" : formatBytes(entry.size)}</span>
              </button>)}
            </div>
          })()}
          {slashMenuOpen && slashCommandMatch && (() => {
            const query = slashCommandQuery.toLowerCase()
            const commands = slashCommands(language, registeredComposerCommands).filter((command) => command.name.toLowerCase().startsWith(query))
            const filteredIndex = Math.min(slashMenuIndex, Math.max(0, commands.length - 1))
            if (commands.length === 0) return null
            return <div className="absolute bottom-full left-0 z-50 mb-2 max-h-[min(24rem,50vh)] w-full overflow-y-auto rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-xl animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-150" role="listbox" aria-label={language === "zh" ? "斜杠指令" : "Slash commands"}>
              <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">{language === "zh" ? "添加" : "Add"}</div>
              {commands.filter((command) => command.kind === "block").map((command) => {
                const index = commands.indexOf(command)
                const Icon = command.icon
                return <button key={command.id} type="button" role="option" aria-selected={filteredIndex === index} className={cn("flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left hover:bg-muted", filteredIndex === index && "bg-muted")} onMouseDown={(event) => event.preventDefault()} onClick={() => selectSlashCommand(command.id)}>
                  <Icon size={17} className="shrink-0 text-muted-foreground" /><span className="font-medium">{command.label}</span><span className="text-sm text-muted-foreground">{command.name}</span><span className="ml-auto truncate text-xs text-muted-foreground">{command.hint}</span>
                </button>
              })}
              <div className="px-2 pb-1 pt-3 text-xs font-medium text-muted-foreground">{language === "zh" ? "指令" : "Commands"}</div>
              {commands.filter((command) => command.kind === "action").map((command) => {
                const index = commands.indexOf(command)
                const Icon = command.icon
                return <button key={command.id} type="button" role="option" aria-selected={filteredIndex === index} className={cn("flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left hover:bg-muted", filteredIndex === index && "bg-muted")} onMouseDown={(event) => event.preventDefault()} onClick={() => selectSlashCommand(command.id)}>
                  <Icon size={17} className="shrink-0 text-muted-foreground" /><span className="font-medium">{command.label}</span><span className="text-sm text-muted-foreground">{command.name}</span><span className="ml-auto truncate text-xs text-muted-foreground">{command.hint}</span>
                </button>
              })}
            </div>
          })()}
          <Input ref={composerFileInputRef} type="file" multiple className="hidden" disabled={!currentAdvancedSettings.file_storage_enabled || isUploadingAttachments} onChange={(event) => { void handleAttachmentFiles(event.currentTarget.files, filePickerTarget); event.currentTarget.value = "" }} />
          <textarea
            ref={composerTextareaRef}
            className="h-8 max-h-40 min-h-8 w-full resize-none overflow-y-auto rounded-md border-0 bg-transparent px-3 py-1 text-sm leading-5 outline-none focus:ring-0"
            rows={1}
            defaultValue={prompt}
            placeholder={activeRunMode === "assistant" ? copy.assistantPromptPlaceholder : activeRunMode === "agent_group" ? agentGroupCopy.promptPlaceholder : copy.promptPlaceholder}
            onChange={handleComposerPromptChange}
            onKeyDown={handleComposerPromptKeyDown}
          />
          {composerBlocks.length > 0 && <div className="flex flex-wrap gap-1.5 px-2 pb-2">
            {composerBlocks.map((block) => <span key={block.id} className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-muted/60 px-2 py-1 text-xs">
              <span className="truncate">{block.label}</span>
              <button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={language === "zh" ? `移除${block.label}` : `Remove ${block.label}`} onClick={() => setComposerBlocks((current) => current.filter((item) => item.id !== block.id))}><X size={13} /></button>
            </span>)}
          </div>}
        </div>
        {isSharedSession && <div className="px-3 pb-2 text-xs text-muted-foreground">{language === "zh" ? "共享会话：参与者可追加任务消息；运行仅可使用本池分配的企业设备。" : "Shared session: participants can add task messages; runs may only use enterprise devices assigned to this pool."}</div>}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {attachmentMenuButton("composer")}
            <div className="hidden items-center gap-1 lg:flex">
              {composerModeControl(true)}
              {composerApprovalControl(true)}
              {composerAgentControl(true)}
            </div>
            {agentWorkStatusButton("h-5 w-5")}
          </div>
          <div className="flex items-center gap-1">
            <SessionTokenUsage session={currentSession} run={activeRun} language={language} />
            {composerModelControl()}
            {isAdvanced && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                onClick={() => openAdvancedConfig()}
                aria-label={copy.config}
                title={copy.config}
              >
                <Settings size={15} />
              </Button>
            )}
            {advancedComposerActionButton("h-5 w-5 rounded-full")}
          </div>
        </div>
      </div>
      <div className={cn("grid gap-2 lg:hidden", activeRunMode === "agent_group" || isAdvanced ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2")}>
        {composerModeControl()}
        {composerApprovalControl()}
        {composerAgentControl()}
        {activeRunMode === "agent_group" && composerAgentGroupControl()}
      </div>
    </>
  )

  const sessionCapabilityPickerConfig = sessionCapabilityPicker === "skills"
    ? {
        title: copy.skills,
        empty: copy.noSkills,
        items: availableSkillsToAdd.map((skill) => ({ id: skill.id, name: skill.name, description: skill.description })),
        onAdd: addSessionSkill,
      }
    : sessionCapabilityPicker === "knowledge"
      ? {
          title: knowledgeCopy.label,
          empty: language === "zh" ? "没有可添加的已向量化知识库" : "No vectorized knowledge bases available to add",
          items: availableKnowledgeBasesToAdd.map((base) => ({ id: base.id, name: base.name, description: base.description })),
          onAdd: addSessionKnowledgeBase,
        }
      : sessionCapabilityPicker === "mcp"
        ? {
            title: copy.mcpServers,
            empty: copy.noMCPServers,
            items: availableMCPServersToAdd.map((server) => ({ id: server.id, name: server.name, description: mcpServerSummary(server) })),
            onAdd: addSessionMCPServer,
          }
        : null

  const sessionsSidebar = (
    <aside className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden bg-transparent text-foreground">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/80 px-3">
        <div className="truncate text-xs font-semibold uppercase text-muted-foreground">{copy.sessions}</div>
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={sessionSidebarCopy.filters} title={sessionSidebarCopy.filters}>
                <ListFilter size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>{sessionSidebarCopy.groupMode}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sessionGroupMode} onValueChange={(value) => setSessionGroupMode(value === "list" ? "list" : "workspace")}>
                <DropdownMenuRadioItem value="workspace"><FolderOpen size={14} className="mr-2" />{sessionSidebarCopy.groupByWorkspace}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="list"><List size={14} className="mr-2" />{sessionSidebarCopy.groupByList}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{sessionSidebarCopy.sortMode}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sessionSortMode} onValueChange={(value) => setSessionSortMode(value === "manual" ? "manual" : "recent")}>
                <DropdownMenuRadioItem value="manual"><ArrowUpDown size={14} className="mr-2" />{sessionSidebarCopy.sortManual}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="recent"><Clock size={14} className="mr-2" />{sessionSidebarCopy.sortRecent}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{sessionSidebarCopy.archiveFilter}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sessionArchiveFilter} onValueChange={(value) => setSessionArchiveFilter(value === "all" || value === "only" ? value : "hide")}>
                <DropdownMenuRadioItem value="hide"><Archive size={14} className="mr-2" />{sessionSidebarCopy.archiveHide}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="all"><ArchiveRestore size={14} className="mr-2" />{sessionSidebarCopy.archiveAll}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="only"><Archive size={14} className="mr-2" />{sessionSidebarCopy.archiveOnly}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-2">
        {isAdvanced && enterpriseMode && sharedPools.length > 0 && (
          <div className="pb-3">
            <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">{language === "zh" ? "任务与部门会话" : "Task and department sessions"}</div>
            {sharedPools.map((pool) => {
              const expanded = String(pool.id) === selectedSharedPoolID
              return <div key={pool.id} className="pb-1">
                <button type="button" className="flex h-6 w-full items-center gap-1.5 rounded px-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-muted" onClick={() => setSelectedSharedPoolID(expanded ? "" : String(pool.id))}>
                  <ChevronRight size={14} className={cn("shrink-0 transition-transform", expanded && "rotate-90")} />
                  <Folder size={14} className="shrink-0 text-primary" />
                  <span className="truncate">{sharedPoolLabel(pool, language)}</span>
                </button>
                {expanded && <Button size="sm" variant="ghost" className="ml-7 h-7 text-xs" onClick={() => createNewSession({ poolID: String(pool.id) })}><MessageSquarePlus className="mr-1 h-3.5 w-3.5" />{language === "zh" ? "在此新建会话" : "New session here"}</Button>}
                {expanded && (sharedPoolSessions.length === 0 ? <div className="px-8 py-2 text-xs text-muted-foreground">{language === "zh" ? "池内暂无会话" : "No shared sessions in this pool"}</div> : sharedPoolSessions.map((session) => <button key={session.id} type="button" className={cn("flex h-6 w-full items-center gap-1.5 rounded-md py-0 pl-8 pr-2 text-left hover:bg-muted", session.id === activeSession?.id && isSharedSession && "bg-primary/10 text-primary")} disabled={loadingSharedSessionID === session.id} onClick={() => void selectSharedPoolSession(session.id)}><FileText size={12} className="shrink-0" /><span className="truncate text-xs font-medium">{session.title || copy.untitledSession}</span></button>))}
              </div>
            })}
          </div>
        )}
        {visibleSessionGroups.map((group) => (
          <div key={group.workspaceId ?? group.label} className="pb-2">
            {sessionGroupMode !== "list" ? (() => {
              const workspace = workspaces.find((item) => item.id === (group.workspaceId ?? group.sessions[0]?.workspace_id))
              const header = <div className="group/workspace flex h-9 items-center gap-1 rounded-md px-2 py-1 hover:bg-muted">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm" onClick={() => workspace && createSessionInWorkspace(workspace)}>
                  <FolderOpen size={17} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate font-medium">{group.label}</span>
                </button>
                {workspace && <>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-7 opacity-0 group-hover/workspace:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100" title={language === "zh" ? "工作区操作" : "Workspace actions"} aria-label={language === "zh" ? "工作区操作" : "Workspace actions"}><Ellipsis size={16} /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onSelect={() => { setWorkspaceRenameTarget(workspace); setWorkspaceRenameDraft(workspace.name) }}><Pencil size={15} />{language === "zh" ? "重命名" : "Rename"}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void openWorkspaceInFileManager(workspace)}><FolderOpen size={15} />{language === "zh" ? "在文件管理器中打开" : "Open in file manager"}</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setWorkspacePendingDeletion(workspace)}><Trash2 size={15} />{language === "zh" ? "删除工作区" : "Delete workspace"}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button type="button" variant="ghost" size="icon" className="size-7 opacity-0 group-hover/workspace:opacity-100 focus-visible:opacity-100" onClick={() => { setWorkspaceRenameTarget(workspace); setWorkspaceRenameDraft(workspace.name) }} title={language === "zh" ? "重命名工作区" : "Rename workspace"} aria-label={language === "zh" ? "重命名工作区" : "Rename workspace"}><Pencil size={14} /></Button>
                </>}
              </div>
              // Without this the right click fell through to the menu wrapped around the
              // whole sidebar, which had no items, so a workspace offered nothing.
              return workspace ? (
                <ContextMenu>
                  <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
                  <ContextMenuContent className="w-52">
                    <ContextMenuItem onSelect={() => createSessionInWorkspace(workspace)}><MessageSquarePlus size={15} />{language === "zh" ? "在此工作区新建会话" : "New session here"}</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => { setWorkspaceRenameTarget(workspace); setWorkspaceRenameDraft(workspace.name) }}><Pencil size={15} />{language === "zh" ? "重命名" : "Rename"}</ContextMenuItem>
                    <ContextMenuItem onSelect={() => void openWorkspaceInFileManager(workspace)}><FolderOpen size={15} />{language === "zh" ? "在文件管理器中打开" : "Open in file manager"}</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem className="text-destructive focus:text-destructive" onSelect={() => setWorkspacePendingDeletion(workspace)}><Trash2 size={15} />{language === "zh" ? "删除工作区" : "Delete workspace"}</ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ) : header
            })() : null}
            {group.sessions.length === 0 && (
              <div className="px-3 pb-1 text-xs text-muted-foreground">{language === "zh" ? "没有会话" : "No sessions"}</div>
            )}
            {group.sessions.map((session) => (
              <SessionSidebarRow
                key={session.id}
                session={session}
                isActive={session.id === activeSession?.id && !isSharedSession}
                isSharedRow={session.id === sharedSessionID}
                isAdvanced={isAdvanced}
                language={language}
                copy={copy}
                regenerating={regeneratingTitleSessionID === session.id}
                actions={sessionRowActions}
                manualSort={sessionSortMode === "manual"}
                dragging={draggingSessionID === session.id}
                dragOver={dragOverSessionID === session.id}
                indent={0}
                onDragStart={handleDragStartSession}
                onDragOver={handleDragOverSession}
                onDrop={handleReorderSessions}
                onDragEnd={handleDragEndSession}
              />
            ))}
          </div>
        ))}
        {visibleSessionCount < orderedSessions.length && (
          <Button
            type="button"
            variant="ghost"
            className="h-9 w-full text-xs text-muted-foreground"
            onClick={() => setVisibleSessionCount((count) => count + 20)}
          >
            {language === "zh" ? "继续加载" : "Load more"}
          </Button>
        )}
        {/* Only when there is nothing at all: a workspace with no sessions already says
            so under its own header. */}
        {visibleSessionGroups.length === 0 && <div className="px-3 py-10 text-center text-sm text-muted-foreground">{sessionSidebarCopy.noSessions}</div>}
      </div>
    </aside>
  )
  const desktopSessionsSidebarPortal = desktopSessionsSidebarHost
    ? createPortal(sessionsSidebar, desktopSessionsSidebarHost)
    : null
  const chatSlotData: ChatSlotData = {
    session: currentSession ? {
      id: currentSession.id,
      run_mode: currentSession.run_mode,
      connector_device_id: currentSession.connector_device_id,
      connector_workspace_path: currentSession.connector_workspace_path,
      connector_approval_mode: connectorApprovalModeFor(currentSession),
    } : undefined,
    runMode: activeRunMode,
    messages: currentMessages,
    device: currentConnectorDevice,
    devices: selectableConnectorDevices,
    recentWorkspacePaths,
    setDevice: setSessionConnectorDevice,
    setWorkspacePath: setSessionWorkspacePath,
    openWorkspacePicker: () => openWorkspacePicker("session"),
    addFileToPrompt: (path) => setPrompt((current) => `${current}${current ? "\n" : ""}[文件: ${path}] `),
    sendMessage: (text: string) => void sendMessageWithContent(text),
  }
  const chatSlotDataRef = useRef<ChatSlotData>(chatSlotData)
  chatSlotDataRef.current = chatSlotData

  useEffect(() => {
    if (!isAdvanced) return
    const publishIfActive = (activeTabId?: string) => {
      const currentActive = activeTabId ?? (window as unknown as { __veloceActiveTabId?: string }).__veloceActiveTabId
      const isThisActive = tabId ? currentActive === tabId : isPrimaryPane
      if (!isThisActive) return
      const payload = chatSlotDataRef.current
      ;(window as unknown as { __veloceActiveWorkspaceContext?: ChatSlotData }).__veloceActiveWorkspaceContext = payload
      window.dispatchEvent(new CustomEvent("veloce:active-workspace-change", { detail: payload }))
    }
    publishIfActive()
    const onActiveTabChange = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string }>).detail
      publishIfActive(detail?.tabId)
    }
    window.addEventListener("veloce:active-tab-change", onActiveTabChange)
    return () => window.removeEventListener("veloce:active-tab-change", onActiveTabChange)
  }, [
    isAdvanced,
    isPrimaryPane,
    tabId,
    currentSession?.id,
    currentSession?.connector_device_id,
    currentSession?.connector_workspace_path,
    currentConnectorDevice?.id,
    currentConnectorDevice?.online,
    activeRunMode,
    selectableConnectorDevices.length,
  ])

  const isEmptyAdvancedChat = isAdvanced && (!currentSession || currentSession.messages.length === 0)
  useEffect(() => {
    if (!isAdvanced || !currentSession?.id) return
    const title = currentSession.title?.trim()
    if (!title) return
    window.dispatchEvent(
      new CustomEvent("veloce:framework-update-tab-title", {
        detail: { tabId, sessionId: currentSession.id, title },
      }),
    )
  }, [isAdvanced, tabId, currentSession?.id, currentSession?.title])
  const chatHeaderToolbar = (
    <div className="flex items-center gap-1">
      {isAdvanced && canOpenWorkspaceInVSCode && (
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => void openCurrentWorkspaceInVSCode()} aria-label={workspaceEditorCopy.openInVSCode} title={workspaceEditorCopy.openInVSCode}>
          <VSCodeIcon size={17} />
        </Button>
      )}
    </div>
  )
  const chatHeaderToolbarPortal = chatHeaderActionsHost ? createPortal(chatHeaderToolbar, chatHeaderActionsHost) : null

  return (
    <div className={cn("relative flex min-w-0", isAdvanced && "h-full min-h-0 overflow-hidden")}>
      {desktopSessionsSidebarPortal}
      <Dialog open={Boolean(renamingSession)} onOpenChange={(open) => { if (!open) setRenamingSession(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{copy.customTitlePrompt}</DialogTitle></DialogHeader>
          <Input autoFocus value={renamedTitle} onChange={(event) => setRenamedTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") saveSessionTitle() }} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenamingSession(null)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button onClick={saveSessionTitle} disabled={!renamedTitle.trim()}>{language === "zh" ? "保存" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={isCustomReasoningDialogOpen} onOpenChange={setIsCustomReasoningDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{copy.reasoningCustomPrompt}</DialogTitle></DialogHeader>
          <Input
            autoFocus
            value={customReasoningDraft}
            onChange={(event) => setCustomReasoningDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") saveCustomReasoning() }}
            placeholder={copy.reasoningCustomPlaceholder}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsCustomReasoningDialogOpen(false)}>{language === "zh" ? "取消" : language === "ja" ? "キャンセル" : "Cancel"}</Button>
            <Button onClick={saveCustomReasoning} disabled={!customReasoningDraft.trim()}>{language === "zh" ? "保存" : language === "ja" ? "保存" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div className={cn(
        "min-w-0 flex-1 transition-[filter] duration-200",
        isAdvanced ? "relative flex min-h-0 flex-col overflow-hidden bg-background px-4 py-3 sm:px-6 sm:py-4 xl:z-10 xl:px-8" : "space-y-5"
      )}>
      {chatHeaderToolbarPortal}

      <PageTitleSlot />
      <div className={cn(isAdvanced ? "flex min-h-0 flex-1 flex-col" : "space-y-4")}>
        <div className={cn(isAdvanced ? "flex min-h-0 flex-1 flex-col" : "rounded-lg border bg-card text-card-foreground shadow-sm")}>
            <div className={cn(isAdvanced ? (isActiveRunRunning && activeRun ? "shrink-0 pb-2" : "sr-only") : "flex flex-col space-y-1.5 p-6")}>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className={cn(isAdvanced && "sr-only")}>{copy.conversation}</CardTitle>
              </div>
            </div>
            <div className={cn(isAdvanced ? "relative flex min-h-0 flex-1 flex-col gap-3" : "space-y-4 p-6 pt-0")}>
              <div className="relative flex min-h-0 flex-1 flex-col">
              <ContextMenu open={Boolean(messageSelectionMenu)} onOpenChange={(open) => { if (!open) setMessageSelectionMenu(null) }}>
                <ContextMenuTrigger asChild>
                  <div ref={messagesViewportRef} className={cn(isAdvanced ? (isEmptyAdvancedChat ? "hidden" : "min-h-0 flex-1 overflow-y-auto overscroll-contain lg:[scrollbar-width:none]!") : "min-h-[360px] space-y-3 rounded-md border p-3")} onContextMenu={handleMessageSelectionContextMenu}>
                <div
                  className={cn(isAdvanced ? "mx-auto flex min-h-full w-full max-w-4xl flex-col gap-4 px-2 py-5 sm:px-4" : "contents")}
                >
                {isEmptyAdvancedChat ? null : !currentSession || currentSession.messages.length === 0 ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center py-10 text-center">
                    <Sparkles className="mb-3 h-7 w-7 text-primary" />
                    <div className="text-lg font-semibold text-foreground">{newSessionGreeting}</div>
                    <div className="mt-1 text-sm text-muted-foreground">{language === "zh" ? "输入消息开始对话" : "Send a message to begin"}</div>
                    {recentAgents.length > 0 && (
                      <div className="mt-6 w-full max-w-xl text-left">
                        <div className="mb-2 text-xs font-medium text-muted-foreground">{recentAgentsLabel}</div>
                        <div className="flex gap-1 overflow-x-auto pb-1">
                          {recentAgents.map((agent) => {
                            const selected = agent.id === (currentSession?.agent_id || defaultAgentID)
                            return (
                              <Button
                                key={agent.id}
                                type="button"
                                variant="ghost"
                                className={cn("h-9 shrink-0 gap-2 rounded-2xl px-2.5", selected && "bg-muted text-foreground")}
                                aria-pressed={selected}
                                onClick={() => setSessionAgent(agent.id)}
                              >
                                <span className="flex size-5 items-center justify-center rounded-lg bg-primary/10 text-primary"><Bot size={13} /></span>
                                <span className="max-w-32 truncate text-sm">{agentDisplayName(agent)}</span>
                              </Button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                    <div className="mt-6 grid w-full max-w-xl grid-cols-2 gap-2 text-left sm:grid-cols-3">
                      {welcomeSuggestions.slice(0, recentAgents.length > 0 ? 3 : 6).map((suggestion, index) => {
                        const Icon = [Folder, Search, FileText, GitBranch, Sparkles, Server][index % 6]
                        return (
                          <button
                            key={suggestion.title}
                            type="button"
                            className="flex min-h-16 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground shadow-sm transition-colors hover:bg-muted"
                            onClick={() => chooseWelcomeSuggestion(suggestion.prompt)}
                          >
                            <Icon size={16} className="shrink-0 text-muted-foreground" />
                            <span className="line-clamp-2 text-left">{suggestion.title}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <>
                    {currentSession.messages.map((message, messageIndex) => {
                      if (message.role === "assistant" && editingMessageID !== message.id) {
                        const workedDurationMs =
                          messageIndex > 0 && currentSession.messages[messageIndex - 1]?.role === "user"
                            ? processingDurationForUserMessage(currentSession.messages, messageIndex - 1, activeRun)
                            : undefined
                        return (
                          <AssistantMessageSequence
                            key={message.id}
                            message={message}
                            activeRun={activeRun}
                            copy={copy}
                            approvalTasks={pendingConnectorApprovals}
                            decidingTaskID={decidingConnectorTaskID}
                            onDecide={onDecideConnectorApproval}
                            onCopy={onCopyMessage}
                            onFork={onForkMessage}
                            forkEnabled={chatForkEnabled}
                            forkLabel={language === "zh" ? "创建分支" : "Fork chat"}
                            language={language}
                            controlsHidden={isActiveRunRunning && activeRun?.assistant_message_id === message.id}
                            workedDurationMs={workedDurationMs}
                          />
                        )
                      }
                      return (
                        <div key={message.id} data-message-id={message.id} className="group space-y-1.5">
                          <div className={message.role === "user" ? "flex justify-end" : "flex justify-start"}>
                            <div className={cn(
                              "w-fit max-w-full p-3 text-sm",
                              isAdvanced
                                ? message.role === "user"
                                  ? "rounded-lg border border-border bg-muted shadow-sm"
                                  : "py-2"
                                : message.role === "user" ? "rounded-md border bg-background" : "py-2"
                            )}>
                              <div className="flex items-start gap-2">
                                {message.role === "user" ? (
                                  <User className="mt-0.5 h-4 w-4 shrink-0" />
                                ) : null}
                                <div className="min-w-0 flex-1">
                                  {editingMessageID === message.id ? (
                                    <div className="space-y-2">
                                      <textarea
                                        className="min-h-24 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                                        value={editingText}
                                        readOnly={isSharedSession}
                                        onChange={(event) => setEditingText(event.target.value)}
                                      />
                                      {editingAttachments.length > 0 && (
                                        <AttachmentChips
                                          attachments={editingAttachments}
                                          removeLabel={copy.removeAttachment}
                                          onRemove={removeEditingAttachment}
                                        />
                                      )}
                                      {isAdvanced && message.role === "user" && (
                                        <div className="flex flex-wrap items-center gap-2">
                                          {attachmentMenuButton("editor")}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <MessageContent
                                      message={message}
                                      activeRun={activeRun}
                                      isAdvanced={isAdvanced}
                                      copy={copy}
                                      approvalTasks={pendingConnectorApprovals}
                                      decidingTaskID={decidingConnectorTaskID}
                                      onDecide={onDecideConnectorApproval}
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                          <div
                            className={cn(
                              "flex gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100",
                              message.role === "user" ? "justify-end" : "justify-start",
                              editingMessageID === message.id && "opacity-100",
                              message.role === "assistant" && isActiveRunRunning && activeRun?.assistant_message_id === message.id && "pointer-events-none opacity-0"
                            )}
                          >
                            {editingMessageID === message.id ? (
                              <>
                                <Button variant="ghost" size="sm" disabled={isSharedSession} onClick={saveEditedMessage} title={copy.saveMessage}>
                                  <Check size={15} />
                                </Button>
                                <Button variant="ghost" size="sm" onClick={cancelEdit} title={copy.cancelEdit}>
                                  <X size={15} />
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => copyMessage(message)} title={copy.copyMessage}>
                                  <Copy size={14} />
                                </Button>
                                {chatForkEnabled && (
                                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => void forkMessage(message)} title={language === "zh" ? "创建分支" : "Fork chat"}>
                                    <GitBranch size={14} />
                                  </Button>
                                )}
                                {message.role === "user" && (
                                  <Button variant="ghost" size="icon" className="h-7 w-7" disabled={isSharedSession} onClick={() => beginEditMessage(message)} title={copy.editMessage}>
                                    <Pencil size={14} />
                                  </Button>
                                )}
                              </>
                            )}
                            <MessageSentAt message={message} language={language} />
                          </div>
                        </div>
                      )
                    })}
                  </>
                )}
                <div ref={messagesEndRef} />
                </div>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                  <ContextMenuItem onSelect={() => void copySelectedMessageText()}><Copy size={15} />{language === "zh" ? "复制" : "Copy"}</ContextMenuItem>
                  <ContextMenuItem onSelect={quoteSelectedMessageText}><Quote size={15} />{language === "zh" ? "引用" : "Quote"}</ContextMenuItem>
                  <ContextMenuSub>
                    <ContextMenuSubTrigger><Search size={15} />{language === "zh" ? "搜索" : "Search"}</ContextMenuSubTrigger>
                    <ContextMenuSubContent className="w-40">
                      <ContextMenuItem onSelect={() => void searchSelectedMessageText("bing")}>Bing</ContextMenuItem>
                      <ContextMenuItem onSelect={() => void searchSelectedMessageText("google")}>Google</ContextMenuItem>
                      <ContextMenuItem onSelect={() => void searchSelectedMessageText("baidu")}>Baidu</ContextMenuItem>
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                </ContextMenuContent>
              </ContextMenu>
              {currentSession && !isEmptyAdvancedChat && (
                <ConversationHistoryRail messages={currentSession.messages} viewportRef={messagesViewportRef} language={language} />
              )}
              </div>

              {attachments.length > 0 && !isAdvanced && (
                <div className={cn(isAdvanced && "mx-auto w-full max-w-3xl px-2 sm:px-4")}>
                  <AttachmentChips attachments={attachments} removeLabel={copy.removeAttachment} onRemove={removeAttachment} />
                </div>
              )}

              {isAdvanced ? (
                <div className={cn("relative z-20 mx-auto w-full max-w-4xl space-y-2 px-2 sm:px-4", isEmptyAdvancedChat ? "flex flex-1 flex-col justify-center py-5" : "shrink-0 pb-2")}>
                  {isEmptyAdvancedChat && (
                    <div className="flex flex-col items-center gap-5 pb-2 text-center">
                      <div className="space-y-2">
                        <Sparkles className="mx-auto size-6 text-primary" />
                        <h1 className="text-xl font-semibold text-foreground">{newSessionGreeting}</h1>
                        <p className="text-sm text-muted-foreground">{language === "zh" ? "今天想完成什么？" : language === "ja" ? "今日は何を進めますか？" : "What would you like to work on?"}</p>
                      </div>
                      {recentAgents.length > 1 && (
                        <div className="flex max-w-full flex-wrap justify-center gap-1">
                          {recentAgents.slice(0, 4).map((agent) => {
                            const selected = agent.id === (currentSession?.agent_id || defaultAgentID)
                            return (
                              <Button key={agent.id} type="button" variant="ghost" className={cn("h-8 gap-2 px-2.5 text-xs", selected && "bg-muted text-foreground")} aria-pressed={selected} onClick={() => setSessionAgent(agent.id)}>
                                <Bot size={14} className="text-primary" />
                                <span className="max-w-32 truncate">{agentDisplayName(agent)}</span>
                              </Button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                  {showJumpToLatest && (
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      className="absolute -top-11 right-4 z-30 h-9 w-9 rounded-full border-border bg-background shadow-md hover:bg-muted sm:right-6"
                      title={copy.jumpToLatest}
                      onClick={() => scrollMessagesToLatest()}
                    >
                      <ArrowDown size={16} />
                      <span className="sr-only">{copy.jumpToLatest}</span>
                    </Button>
                  )}
                  {pendingAskUserPrompt && (
                    <AskUserPromptCard
                      key={currentSession?.messages.length || 0}
                      prompt={pendingAskUserPrompt}
                      copy={copy}
                      disabled={isSending || isStreamActive}
                      onSubmit={(text) => void sendMessageWithContent(text)}
                    />
                  )}
                  {sessionTasks.length > 0 && (
                    <SessionTaskPlanPanel
                      tasks={sessionTasks}
                      copy={copy}
                      isOpen={isTaskPlanOpen}
                      onToggle={() => setIsTaskPlanOpen((open) => !open)}
                    />
                  )}
                  {pendingConnectorApprovals.length > 0 && (
                    <PendingConnectorApprovalsPanel
                      tasks={pendingConnectorApprovals}
                      copy={copy}
                      decidingTaskID={decidingConnectorTaskID}
                      onDecide={onDecideConnectorApproval}
                    />
                  )}
                  {attachments.length > 0 && (
                    <AttachmentChips attachments={attachments} removeLabel={copy.removeAttachment} onRemove={removeAttachment} />
                  )}
                  {taskChangeSummary.files.length > 0 && (
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2 text-left text-xs shadow-sm transition-colors hover:bg-muted"
                      onClick={() => setIsTaskChangesOpen(true)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FileDiff size={15} className="shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium">{taskChangeCopy.summary.replace("{count}", String(taskChangeSummary.files.length))}</span>
                        {isActiveRunRunning && <span className="shrink-0 text-muted-foreground">{taskChangeCopy.inProgress}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 font-medium tabular-nums">
                        <span className="text-primary">+{taskChangeSummary.additions}</span>
                        <span className="text-destructive">-{taskChangeSummary.deletions}</span>
                      </span>
                    </button>
                  )}
                  {!activeSession && !routeSessionID && composerEnvironmentControls()}
                  {/* Directly above the composer: what this conversation is aiming at
                      (a goal, a plan) belongs beside the input, not in the transcript.
                      `contents` keeps the wrapper out of the `space-y-2` rhythm. */}
                  <DashboardSlot name="chat.composer.above" scope="/chat" data={chatSlotData} className="contents" />
                  {advancedComposer()}
                  {isEmptyAdvancedChat && (
                    <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 pt-1">
                      {welcomeSuggestions.slice(0, 3).map((suggestion, index) => {
                        const Icon = [Folder, Search, FileText][index]
                        return <button key={suggestion.title} type="button" className="inline-flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => chooseWelcomeSuggestion(suggestion.prompt)}><Icon size={15} /><span>{suggestion.title}</span></button>
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid gap-3 lg:grid-cols-[1fr_auto]">
                  <textarea
                    className="w-full rounded-md border bg-background px-3 py-2 text-sm leading-5 outline-none focus:ring-2 focus:ring-ring"
                    value={prompt}
                    placeholder={copy.promptPlaceholder}
                    onChange={(event) => setPrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        sendMessage()
                      }
                    }}
                  />
                  <Button
                    type="button"
                    className="gap-2 self-end"
                    disabled={(!prompt.trim() && attachments.length === 0) || isSending || isUploadingAttachments || isActiveRunRunning}
                    onClick={sendMessage}
                  >
                    <Send size={16} />
                    {isSending || isActiveRunRunning ? copy.sending : copy.send}
                  </Button>
                </div>
              )}
            </div>
        </div>
      </div>

      <PageInlineSlot slotKey="primary" />
      <PageInlineSlot slotKey="secondary" />
      {isAdvanced && (
        <TaskChangesDialog
          open={isTaskChangesOpen}
          onOpenChange={(open) => { setIsTaskChangesOpen(open); if (!open) setMarkdownFilePath("") }}
          summary={markdownFilePath && !taskChangeSummary.files.some((file) => normalizeWorkspacePath(file.path) === normalizeWorkspacePath(markdownFilePath))
            ? { files: [{ path: markdownFilePath, additions: 0, deletions: 0, entries: [], content: markdownFileContent }], additions: 0, deletions: 0 }
            : taskChangeSummary}
          selectedPath={selectedTaskChangePath}
          onSelectPath={setSelectedTaskChangePath}
          loadingFile={markdownFileLoading}
          copy={taskChangeCopy}
        />
      )}
      <Dialog open={workspaceSelectionOpen} onOpenChange={(open) => { setWorkspaceSelectionOpen(open); if (!open) setWorkspaceMoveSessionID("") }}>
        <DialogContent className="max-h-[80vh] max-w-lg overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4 pr-12">
            <DialogTitle>{workspaceMoveSessionID ? (language === "zh" ? "移动到工作区" : "Move to workspace") : (language === "zh" ? "选择工作区" : "Select workspace")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[55vh] overflow-y-auto p-2">
            {workspaces.length === 0 ? (
              <div className="px-3 py-10 text-center text-sm text-muted-foreground">{language === "zh" ? "还没有工作区" : "No workspaces yet"}</div>
            ) : workspaces.map((workspace) => (
              <div key={workspace.id} className="flex items-center gap-1">
                <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-left text-sm hover:bg-muted" onClick={() => selectWorkspace(workspace)}>
                  <FolderOpen size={16} className="shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate font-medium">{workspace.name}</span>
                  <span className="max-w-48 truncate font-mono text-xs text-muted-foreground">{workspace.path}</span>
                </button>
                <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" onClick={() => { setWorkspaceRenameTarget(workspace); setWorkspaceRenameDraft(workspace.name) }} title={language === "zh" ? "重命名工作区" : "Rename workspace"} aria-label={language === "zh" ? "重命名工作区" : "Rename workspace"}><Pencil size={14} /></Button>
              </div>
            ))}
          </div>
          <DialogFooter className="border-t px-5 py-4">
            <Button type="button" variant="outline" onClick={() => { void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey }); setWorkspaceSelectionOpen(false); setNewWorkspaceName(""); setNewWorkspacePath(""); setNewWorkspaceDeviceID(""); setNewWorkspaceDialogOpen(true) }}><Plus size={15} />{language === "zh" ? "创建工作区" : "Create workspace"}</Button>
            <Button type="button" variant="ghost" onClick={() => setWorkspaceSelectionOpen(false)}>{language === "zh" ? "取消" : "Cancel"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={newWorkspaceDialogOpen} onOpenChange={setNewWorkspaceDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{language === "zh" ? "创建工作区" : "Create workspace"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{language === "zh" ? "1. 选择设备" : "1. Select device"}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs text-muted-foreground"
                  onClick={() => void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey })}
                >
                  <RefreshCw size={12} />
                  {language === "zh" ? "刷新设备" : "Refresh"}
                </Button>
              </div>
              <Select
                value={newWorkspaceDeviceID}
                onValueChange={(value) => {
                  setNewWorkspaceDeviceID(value)
                  if (value !== newWorkspaceDeviceID) {
                    setNewWorkspacePath("")
                  }
                }}
              >
                <SelectTrigger><SelectValue placeholder={language === "zh" ? "请先选择设备（如本地设备或 SSH 主机）" : "Select a device first (local, SSH, etc.)"} /></SelectTrigger>
                <SelectContent>
                  {selectableConnectorDevices.map((device) => (
                    <SelectItem key={device.id} value={device.id}>
                      {`[${device.kind}] ${device.name}${device.online ? "" : ` (${copy.deviceOffline})`}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 text-sm">
              <span className="font-medium">{language === "zh" ? "2. 选择文件夹" : "2. Select folder"}</span>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1 truncate rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs">
                  {newWorkspacePath || (newWorkspaceDeviceID ? (language === "zh" ? "未选择文件夹" : "No folder selected") : (language === "zh" ? "请先选择设备" : "Select a device first"))}
                </div>
                <Button type="button" variant="outline" onClick={() => void openWorkspacePicker("new_workspace")}>
                  <FolderOpen size={15} />
                  {language === "zh" ? "浏览" : "Browse"}
                </Button>
              </div>
            </div>
            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">{language === "zh" ? "3. 工作区名称" : "3. Workspace name"}</span>
              <Input value={newWorkspaceName} onChange={(event) => setNewWorkspaceName(event.target.value)} placeholder={language === "zh" ? "选择文件夹后可自动填入" : "Workspace name (auto-filled from folder)"} />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setNewWorkspaceDialogOpen(false)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button type="button" disabled={!newWorkspaceName.trim() || !newWorkspaceDeviceID || !newWorkspacePath} onClick={() => void createWorkspace()}>{language === "zh" ? "创建并新建会话" : "Create and start chat"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(workspaceRenameTarget)} onOpenChange={(open) => { if (!open) setWorkspaceRenameTarget(null) }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{language === "zh" ? "重命名工作区" : "Rename workspace"}</DialogTitle></DialogHeader>
          <Input autoFocus value={workspaceRenameDraft} onChange={(event) => setWorkspaceRenameDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void renameWorkspace() }} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setWorkspaceRenameTarget(null)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button type="button" disabled={!workspaceRenameDraft.trim()} onClick={() => void renameWorkspace()}>{language === "zh" ? "保存" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {isAdvanced && (
        <Dialog open={isWorkspacePickerOpen} onOpenChange={setIsWorkspacePickerOpen}>
          <DialogContent className="max-h-[80vh] max-w-xl overflow-hidden p-0">
            <DialogHeader className="border-b px-5 py-4 pr-12">
              <DialogTitle>{workspacePickerCopy.title}</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 px-5 py-4">
              <div className="mb-3 flex items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-muted-foreground">{language === "zh" ? "设备" : "Device"}</span>
                <div className="min-w-0 flex-1">
                  <Select
                    value={workspacePickerDeviceID}
                    onValueChange={(value) => {
                      const nextDevice = selectableConnectorDevices.find((item) => item.id === value)
                      setWorkspacePickerDeviceID(value)
                      setWorkspacePickerPath(nextDevice?.os?.toLowerCase() === "windows" ? "" : "/")
                    }}
                  >
                    <SelectTrigger className="h-9">
                      <SelectValue placeholder={language === "zh" ? "选择设备" : "Select device"} />
                    </SelectTrigger>
                    <SelectContent>
                      {selectableConnectorDevices.map((device) => (
                        <SelectItem key={device.id} value={device.id}>
                          {`[${device.kind}] ${device.name}${device.online ? "" : ` (${copy.deviceOffline})`}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  onClick={() => void queryClient.invalidateQueries({ queryKey: connectorDevicesQueryKey })}
                  aria-label={language === "zh" ? "刷新设备列表" : "Refresh devices"}
                  title={language === "zh" ? "刷新设备列表" : "Refresh devices"}
                >
                  <RefreshCw size={15} />
                </Button>
              </div>
              <div className="mb-3 flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  disabled={!workspacePickerDeviceID || !workspacePickerCanGoUp(workspacePickerPath, workspacePickerDevice?.os)}
                  onClick={() => setWorkspacePickerPath(workspacePickerParentPath(workspacePickerPath, workspacePickerDevice?.os))}
                  aria-label={workspacePickerCopy.up}
                  title={workspacePickerCopy.up}
                >
                  <ChevronLeft size={17} />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  disabled={!workspacePickerDeviceID || !workspacePickerPath || !workspacePickerIsWindows(workspacePickerDevice?.os)}
                  onClick={() => setWorkspacePickerPath("")}
                  aria-label={workspacePickerCopy.computer}
                  title={workspacePickerCopy.computer}
                >
                  <Monitor size={16} />
                </Button>
                <div className="min-w-0 flex-1 truncate rounded-md border bg-muted/30 px-3 py-2 text-sm" title={workspacePickerPath || workspacePickerCopy.computer}>
                  {workspacePickerDeviceID ? (workspacePickerPath || workspacePickerCopy.computer) : (language === "zh" ? "请先在上方选择设备" : "Select a device above first")}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  disabled={!workspacePickerDeviceID || workspaceDirectoriesQuery.isFetching}
                  onClick={() => void workspaceDirectoriesQuery.refetch()}
                  aria-label={workspacePickerCopy.refresh}
                  title={workspacePickerCopy.refresh}
                >
                  <RefreshCw size={15} className={workspaceDirectoriesQuery.isFetching ? "animate-spin" : ""} />
                </Button>
              </div>

              <div className="max-h-[48vh] min-h-56 overflow-y-auto rounded-md border">
                {!workspacePickerDeviceID ? (
                  <div className="flex min-h-56 items-center justify-center text-sm text-muted-foreground">
                    {language === "zh" ? "请先在上方选择一个设备，再浏览文件夹" : "Select a device above to browse its folders"}
                  </div>
                ) : workspaceDirectoriesQuery.isLoading ? (
                  <div className="flex min-h-56 items-center justify-center text-sm text-muted-foreground">{workspacePickerCopy.loading}</div>
                ) : workspaceDirectoriesQuery.isError ? (
                  <div className="p-4 text-sm text-destructive">{apiErrorMessage(workspaceDirectoriesQuery.error, workspacePickerCopy.loadFailed)}</div>
                ) : (workspaceDirectoriesQuery.data?.directories.length || 0) === 0 ? (
                  <div className="flex min-h-56 items-center justify-center text-sm text-muted-foreground">{workspacePickerCopy.empty}</div>
                ) : (
                  <div className="p-1">
                    {(workspaceDirectoriesQuery.data?.directories || []).map((directory) => {
                      const isDrive = directory.kind === "drive" || workspacePickerIsDriveRoot(directory.path)
                      return (
                        <button
                          key={directory.path}
                          type="button"
                          className="flex h-10 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-muted"
                          onClick={() => setWorkspacePickerPath(directory.path)}
                        >
                          {isDrive ? (
                            <HardDrive size={16} className="shrink-0 text-muted-foreground" />
                          ) : (
                            <Folder size={16} className="shrink-0 text-primary" />
                          )}
                          <span className="truncate">{directory.name}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
            <DialogFooter className="border-t px-5 py-4">
              {canPickFolderOnDevice && (
                <Button type="button" variant="outline" className="mr-auto" disabled={isPickingWorkspaceFolder} onClick={() => void pickFolderOnDevice()}>
                  <FolderOpen size={16} />
                  {isPickingWorkspaceFolder ? workspacePickerCopy.pickingFolder : workspacePickerCopy.pickFolder}
                </Button>
              )}
              <Button type="button" variant="ghost" onClick={() => setIsWorkspacePickerOpen(false)}>{workspacePickerCopy.cancel}</Button>
              <Button type="button" disabled={!workspacePickerDeviceID || !workspacePickerPath || workspaceDirectoriesQuery.isLoading} onClick={selectWorkspacePickerPath}>
                <Folder size={16} />
                {workspacePickerCopy.selectCurrent}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {isAdvanced && (
        <Dialog open={isFilePickerOpen} onOpenChange={setIsFilePickerOpen}>
          <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{fileCopy.selectFile}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              {selectedSharedPool && <div className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{language === "zh" ? `正在选择 ${sharedPoolLabel(selectedSharedPool, language)} 中的共享文件` : `Selecting shared files from ${sharedPoolLabel(selectedSharedPool, language)}`}</div>}
              {selectableStoredFiles.length === 0 ? (
                <div className="rounded-md border border-dashed px-3 py-10 text-center text-sm text-muted-foreground">
                  {fileCopy.noFiles}
                </div>
              ) : (
                selectableStoredFiles.map((file) => {
                  const targetAttachments = filePickerTarget === "editor" ? editingAttachments : attachments
                  const selected = targetAttachments.some((attachment) => attachment.storage_id === file.id)
                  return (
                    <div key={file.id} className="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="truncate text-sm font-medium">{file.name}</span>
                          {file.text_available && <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{fileCopy.text}</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>{file.type || "application/octet-stream"}</span>
                          <span>{formatBytes(file.size)}</span>
                        </div>
                      </div>
                      <Button
                        variant={selected ? "outline" : "default"}
                        disabled={selected || selectingFileID === file.id}
                        onClick={() => selectStoredFile(file)}
                      >
                        {selected ? fileCopy.selected : selectingFileID === file.id ? fileCopy.loading : fileCopy.useFile}
                      </Button>
                    </div>
                  )
                })
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setIsFilePickerOpen(false)}>
                {fileCopy.close}
              </Button>
              <Button asChild variant="outline">
                <Link to="/chat/files">{fileCopy.manageFiles}</Link>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Dialog open={Boolean(sessionPendingDeletion)} onOpenChange={(open) => { if (!open) setSessionPendingDeletion(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{language === "zh" ? "删除会话？" : "Delete session?"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {language === "zh"
              ? `“${sessionPendingDeletion?.title || copy.untitledSession}”及其全部消息将被永久删除，无法恢复。`
              : `“${sessionPendingDeletion?.title || copy.untitledSession}” and all of its messages will be permanently deleted and cannot be recovered.`}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSessionPendingDeletion(null)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button variant="destructive" onClick={() => { if (sessionPendingDeletion) deleteSession(sessionPendingDeletion.id); setSessionPendingDeletion(null) }}>
              <Trash2 size={15} />
              {language === "zh" ? "删除" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(sessionPendingClear)} onOpenChange={(open) => { if (!open) setSessionPendingClear(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{language === "zh" ? "清空消息？" : "Clear messages?"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {language === "zh"
              ? `“${sessionPendingClear?.title || copy.untitledSession}”里的全部消息会被删除，会话本身保留。此操作无法恢复。`
              : `Every message in “${sessionPendingClear?.title || copy.untitledSession}” will be deleted and the session kept. This cannot be undone.`}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSessionPendingClear(null)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button variant="destructive" onClick={() => { const target = sessionPendingClear; setSessionPendingClear(null); if (target) clearSessionMessages(target.id) }}>
              <Eraser size={15} />
              {language === "zh" ? "清空" : "Clear"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(workspacePendingDeletion)} onOpenChange={(open) => { if (!open) setWorkspacePendingDeletion(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{language === "zh" ? "删除工作区？" : "Delete workspace?"}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {language === "zh"
              ? `“${workspacePendingDeletion?.name || ""}”以及它下面的全部会话和消息都会被永久删除，无法恢复。磁盘上的文件不会被删除。`
              : `“${workspacePendingDeletion?.name || ""}” and every session and message in it will be permanently deleted. Files on disk are left alone.`}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWorkspacePendingDeletion(null)}>{language === "zh" ? "取消" : "Cancel"}</Button>
            <Button variant="destructive" onClick={() => { const target = workspacePendingDeletion; setWorkspacePendingDeletion(null); if (target) void deleteWorkspace(target) }}>
              <Trash2 size={15} />
              {language === "zh" ? "删除" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {isAdvanced && isAgentWorkOpen && (
        <AgentWorkDialog
          open={isAgentWorkOpen}
          onOpenChange={setIsAgentWorkOpen}
          work={agentWork || fallbackAgentWork}
          selectedAgentID={selectedWorkAgentID}
          onSelectAgent={setSelectedWorkAgentID}
          copy={agentGroupCopy}
          chatCopy={copy}
          decidingTaskID={decidingConnectorTaskID}
          onDecideConnectorTask={decideConnectorApproval}
        />
      )}
      {isAdvanced && isConfigOpen && (
        <Dialog open={isConfigOpen} onOpenChange={(open) => { if (!savingConnectorShell) setIsConfigOpen(open) }}>
          <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{copy.advancedConfig}</DialogTitle>
            </DialogHeader>

            <div className="space-y-4">
              {/* Wraps instead of using a fixed column count: the tab set varies
                  with the session's run mode, and an even grid only looks even for
                  one particular number of tabs. */}
              <div className="flex flex-wrap gap-2">
                {([
                  ["basic", copy.basicSettings, Settings],
                  ["advanced", copy.advancedModelSettings, SlidersHorizontal],
                  ["skills", copy.skills, Sparkles],
                  ["knowledge", knowledgeCopy.label, FolderOpen],
                  ...(currentAdvancedSettings.assistant_mcp_tools_enabled ? ([["mcp", copy.mcpServers, Server]] as const) : []),
                  ...(assistantConnectorToolsEnabled && activeRunMode !== "chat" ? ([["device", copy.devices, Monitor]] as const) : []),
                ] as const).map(([tab, label, Icon]) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => openAdvancedConfig(tab)}
                    className={cn(
                      "inline-flex h-9 items-center justify-center gap-2 rounded-md border px-3 text-sm transition-colors hover:bg-muted",
                      configTab === tab && "border-primary bg-primary/5 text-primary"
                    )}
                  >
                    <Icon size={14} />
                    {label}
                  </button>
                ))}
              </div>

              {configTab === "basic" && (
                <div className="space-y-4 rounded-md border p-3">
                  {activeRunMode !== "agent_group" && (
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">{copy.sessionModel}</span>
                      <Select value={String((activeModelName) || "__shadcn_empty__")} onValueChange={handleGroupedModelChange}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                        <SelectItem value="__shadcn_empty__">{copy.selectModel}</SelectItem>
                        {modelChannelGroups.map((group) => (
                          <SelectGroup key={`${group.id}:${group.name}`}>
                            {group.name ? <SelectLabel>{group.name}</SelectLabel> : null}
                            {group.models.map((model) => (
                              <SelectItem key={`${group.id}:${model}`} value={String(model)}>
                                {model}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent></Select>
                    </label>
                  )}

                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{copy.channel}</span>
                    <Select value={String((selectedUserChannel?.id || "") || "__shadcn_empty__")} onValueChange={(value) => {
                        const nextID = Number((value === "__shadcn_empty__" ? "" : value)) || 0
                        const nextChannel = catalog.find((channel) => channel.id === nextID)
                        const nextModel = nextChannel?.models.includes(activeModelName) ? activeModelName : nextChannel?.models[0] || ""
                        setSelectedUserChannelID(nextID)
                        setModelName(nextModel)
                        if (currentSession) {
                          updateSession(currentSession.id, (session) => ({ ...session, user_channel_id: nextID || undefined, model_name: nextModel }), { persist: true })
                        }
                      }}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                      <SelectItem value="__shadcn_empty__">{catalog.length ? copy.selectChannel : copy.noChannels}</SelectItem>
                      {catalog.map((channel) => (
                        <SelectItem key={channel.id} value={String(channel.id)}>
                          {channel.name}
                        </SelectItem>
                      ))}
                    </SelectContent></Select>
                  </label>
                  {activeRunMode === "agent_group" && (
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">{agentGroupCopy.agentGroups}</span>
                      <Select
                        value={String((currentSession?.agent_group_id || "") || "__shadcn_empty__")}
                        disabled={isFetchingAgentGroups}
                        onValueChange={(value) => setSessionAgentGroup(value === "__shadcn_empty__" ? "" : value)}
                      >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__shadcn_empty__">{agentGroups.length ? agentGroupCopy.selectGroup : agentGroupCopy.noGroups}</SelectItem>
                          {agentGroups.map((group) => (
                            <SelectItem key={group.id} value={String(group.id)}>
                              {group.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </label>
                  )}
                  {activeRunMode !== "agent_group" && (
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">{copy.agent}</span>
                      <Select
                        value={selectedAgent ? String(selectedAgent.id) : "__shadcn_empty__"}
                        onValueChange={(value) => {
                          if (value !== "__shadcn_empty__") setSessionAgent(value)
                        }}
                      >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {agents.length === 0 && <SelectItem value="__shadcn_empty__">{copy.noAgents}</SelectItem>}
                          {agents.map((agent) => (
                            <SelectItem key={agent.id} value={String(agent.id)}>
                              {agent.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </label>
                  )}
                  <div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{copy.autoCompressContext}</div>
                      <div className="text-xs text-muted-foreground">{copy.autoCompressContextHint}</div>
                    </div>
                    <Switch
                      checked={currentSession?.auto_compress_context !== false}
                      onCheckedChange={(checked) => {
                        if (currentSession) updateSession(currentSession.id, (session) => ({ ...session, auto_compress_context: checked }), { persist: true })
                      }}
                      aria-label={copy.autoCompressContext}
                    />
                  </div>
                  <div className="space-y-3 rounded-md border px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{copy.toolGroupsTitle}</div>
                      <div className="text-xs text-muted-foreground">{copy.toolGroupsHint}</div>
                    </div>
                    {chatToolGroupItems(copy).map((group) => {
                      const disabledGroups = currentSession?.disabled_tool_groups || []
                      const enabled = !disabledGroups.includes(group.key)
                      return (
                        <div key={group.key} className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="text-sm">{group.label}</div>
                            <div className="text-xs text-muted-foreground">{group.hint}</div>
                          </div>
                          <Switch
                            checked={enabled}
                            onCheckedChange={(checked) => {
                              if (!currentSession) return
                              updateSession(currentSession.id, (session) => {
                                const current = session.disabled_tool_groups || []
                                const next = checked ? current.filter((item) => item !== group.key) : current.includes(group.key) ? current : [...current, group.key]
                                return { ...session, disabled_tool_groups: next }
                              }, { persist: true })
                            }}
                            aria-label={group.label}
                          />
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {configTab === "advanced" && (
                <div className="space-y-4 rounded-md border p-3">
                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{copy.temperature}</span>
                    <Input
                      className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                      type="number"
                      min={0}
                      max={2}
                      step={0.1}
                      value={currentSession?.temperature ?? ""}
                      onChange={(event) => {
                        const value = event.target.value === "" ? null : Number(event.target.value)
                        if (currentSession) {
                          updateSession(currentSession.id, (session) => ({ ...session, temperature: value }), { persist: true })
                        }
                      }}
                    />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{copy.reasoningEffort}</span>
                    <Select value={String((currentSession?.reasoning_effort || "") || "__shadcn_empty__")} onValueChange={(value) => {
                        if (value === "__custom__") {
                          openCustomReasoningDialog()
                          return
                        }
                        if (currentSession) {
                          updateSession(currentSession.id, (session) => ({ ...session, reasoning_effort: (value === "__shadcn_empty__" ? "" : value) }), { persist: true })
                        }
                      }}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                      <SelectItem value="__shadcn_empty__">{copy.reasoningDefault}</SelectItem>
                      <SelectItem value="minimal">{copy.reasoningMinimal}</SelectItem>
                      <SelectItem value="low">{copy.reasoningLow}</SelectItem>
                      <SelectItem value="medium">{copy.reasoningMedium}</SelectItem>
                      <SelectItem value="high">{copy.reasoningHigh}</SelectItem>
                      <SelectItem value="max">{copy.reasoningMax}</SelectItem>
                      <SelectItem value="__custom__">{copy.reasoningCustom}</SelectItem>
                    </SelectContent></Select>
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{copy.maxTokens}</span>
                    <Input
                      className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                      type="number"
                      min={0}
                      max={200000}
                      step={1}
                      value={currentSession?.max_tokens || ""}
                      placeholder={copy.maxTokensPlaceholder}
                      onChange={(event) => {
                        const value = Math.max(0, Number(event.target.value) || 0)
                        if (currentSession) {
                          updateSession(currentSession.id, (session) => ({ ...session, max_tokens: value }), { persist: true })
                        }
                      }}
                    />
                  </label>
                </div>
              )}


              {configTab === "skills" && (
                <div className="space-y-4 rounded-md border p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Sparkles size={15} />
                      {copy.addedSkills}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <Link to="/chat/skills">{copy.manageSkills}</Link>
                    </Button>
                  </div>
                  {selectedSkills.length === 0 ? (
                    <div className="rounded-md border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">{copy.noSkillsAdded}</div>
                  ) : (
                    <div className="space-y-2">
                      {selectedSkills.map((skill) => (
                        <div key={skill.id} className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{skill.name}</div>
                            {skill.description && <div className="mt-1 truncate text-xs text-muted-foreground">{skill.description}</div>}
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => removeSessionSkill(skill.id)} title={copy.remove}>
                            <X size={15} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <Button className="gap-2" onClick={() => setSessionCapabilityPicker("skills")}>
                    <Plus size={16} />
                    {copy.add}
                  </Button>
                </div>
              )}

              {configTab === "knowledge" && (
                <div className="space-y-4 rounded-md border p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <FolderOpen size={15} />
                      {knowledgeCopy.label}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <Link to="/chat/knowledge">{knowledgeCopy.manage}</Link>
                    </Button>
                  </div>
                  {sessionKnowledgeBases.length === 0 ? (
                    <div className="rounded-md border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">{knowledgeCopy.empty}</div>
                  ) : (
                    <div className="space-y-2">
                      {sessionKnowledgeBases.map((base) => (
                        <div key={base.id} className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{base.name}</div>
                            {base.description && <div className="mt-1 truncate text-xs text-muted-foreground">{base.description}</div>}
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => removeSessionKnowledgeBase(base.id)} title={copy.remove}>
                            <X size={15} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <Button className="gap-2" onClick={() => setSessionCapabilityPicker("knowledge")}>
                    <Plus size={16} />
                    {copy.add}
                  </Button>
                </div>
              )}

              {configTab === "mcp" && (
                <div className="space-y-4 rounded-md border p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Server size={15} />
                      {copy.addedMCPServers}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <Link to="/chat/mcp">{copy.manageMCP}</Link>
                    </Button>
                  </div>
                  {sessionMCPServers.length === 0 ? (
                    <div className="rounded-md border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">{copy.noMCPServersAdded}</div>
                  ) : (
                    <div className="space-y-2">
                      {sessionMCPServers.map((server) => (
                        <div key={server.id} className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{server.name}</div>
                            <div className="mt-1 truncate text-xs text-muted-foreground">{mcpServerSummary(server)}</div>
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => removeSessionMCPServer(server.id)} title={copy.remove}>
                            <X size={15} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <Button className="gap-2" onClick={() => setSessionCapabilityPicker("mcp")}>
                    <Plus size={16} />
                    {copy.add}
                  </Button>
                </div>
              )}


              {configTab === "device" && (
                <div className="space-y-4 rounded-md border p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Server size={15} />
                      {copy.sessionDevice}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <Link to="/settings/devices">{copy.manageDevices}</Link>
                    </Button>
                  </div>

                  {selectedConnectorDevice ? (
                    <div className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{selectedConnectorDevice.name}</div>
                        <div className="mt-1 truncate text-xs text-muted-foreground">{currentSession?.connector_workspace_path || copy.unrestrictedWorkspace}</div>
                        {selectedConnectorDevice.remark && <div className="mt-1 truncate text-xs text-muted-foreground">{selectedConnectorDevice.remark}</div>}
                        <div className={cn("mt-1 text-xs", selectedConnectorDevice.online ? "text-primary" : "text-muted-foreground")}>
                          {selectedConnectorDevice.online ? copy.deviceOnline : copy.deviceOffline}
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" onClick={clearSessionConnector} title={copy.remove}>
                        <X size={15} />
                      </Button>
                    </div>
                  ) : false && currentSession?.cloud_sandbox_id ? (
                    <div className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{selectedCloudSandbox?.name || currentSession?.cloud_sandbox_id}</div>
                        <div className="mt-1 truncate text-xs text-muted-foreground">{selectedCloudSandbox?.image || copy.cloudSandbox}</div>
                        <div className="mt-1 text-xs text-primary">{copy.cloudSandbox}</div>
                      </div>
                      <Button variant="ghost" size="sm" onClick={() => setSessionCloudSandbox("")} title={copy.remove}>
                        <X size={15} />
                      </Button>
                    </div>
                  ) : (
                    <div className="rounded-md border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">{copy.noDeviceSelected}</div>
                  )}

                  {false && <div className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        <Cloud size={15} />
                        {copy.cloudSandbox}
                      </div>
                      <Button asChild variant="outline" size="sm">
                        <Link to="/chat/sandboxes">{copy.manageCloudSandboxes}</Link>
                      </Button>
                    </div>
                    <div className="text-xs text-muted-foreground">{copy.cloudSandboxHint}</div>
                    <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
                      <Select value={String(pendingCloudSandboxID || "__shadcn_empty__")} onValueChange={(value) => setPendingCloudSandboxID(value === "__shadcn_empty__" ? "" : value)}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                        <SelectItem value="__shadcn_empty__">{cloudSandboxes.length ? copy.selectCloudSandbox : copy.noCloudSandboxes}</SelectItem>
                        {cloudSandboxes.map((sandbox) => (
                          <SelectItem key={sandbox.id} value={String(sandbox.id)}>
                            {sandbox.name}{sandbox.image ? ` · ${sandbox.image}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent></Select>
                      <div className="flex items-end">
                        <Button
                          className="w-full gap-2"
                          disabled={!pendingCloudSandboxID}
                          onClick={() => setSessionCloudSandbox(pendingCloudSandboxID)}
                        >
                          <Check size={16} />
                          {copy.useCloudSandbox}
                        </Button>
                      </div>
                    </div>
                  </div>}

                  <div className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 text-sm font-medium">
                        <Sparkles size={15} />
                        {copy.workspaceSkills}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-2"
                        disabled={isRefreshingWorkspaceSkills || !(currentSession?.connector_device_id || pendingConnectorDeviceID)}
                        onClick={refreshWorkspaceSkills}
                      >
                        <Sparkles size={15} />
                        {isRefreshingWorkspaceSkills ? copy.refreshingWorkspaceSkills : copy.refreshWorkspaceSkills}
                      </Button>
                    </div>
                    {workspaceSkills.length === 0 ? (
                      <div className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">{copy.noWorkspaceSkills}</div>
                    ) : (
                      <div className="space-y-2">
                        {workspaceSkills.map((skill) => (
                          <div key={skill.path} className="rounded-md border p-3">
                            <div className="flex min-w-0 items-center gap-2 text-sm">
                              <span className="truncate font-medium">{skill.name}</span>
                              {skill.truncated && <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{copy.truncated}</span>}
                            </div>
                            <div className="mt-1 truncate text-xs text-muted-foreground">{skill.path}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-[1fr_1.5fr_auto]">
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">{copy.selectDevice}</span>
                      <Select value={String((pendingConnectorDeviceID) || "__shadcn_empty__")} onValueChange={(value) => setPendingConnectorDeviceID((value === "__shadcn_empty__" ? "" : value))}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                        <SelectItem value="__shadcn_empty__">{selectableConnectorDevices.length ? copy.selectDevice : copy.noDevices}</SelectItem>
                        {selectableConnectorDevices.map((device) => (
                          <SelectItem key={device.id} value={String(device.id)}>
                            {device.name}{device.online ? "" : ` (${copy.deviceOffline})`}
                          </SelectItem>
                        ))}
                      </SelectContent></Select>
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">{copy.workspacePath}</span>
                      <div className="flex gap-2">
                        <Input
                          className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
                          value={pendingConnectorWorkspace}
                          placeholder={copy.workspacePathPlaceholder}
                          onChange={(event) => setPendingConnectorWorkspace(event.target.value)}
                        />
                        <Button type="button" variant="outline" size="icon" className="h-10 w-10 shrink-0" disabled={!pendingConnectorDeviceID} onClick={() => openWorkspacePicker("pending")} aria-label={workspacePickerCopy.title} title={workspacePickerCopy.title}>
                          <Folder size={16} />
                        </Button>
                      </div>
                    </label>
                    <div className="flex items-end">
                      <Button
                        className="w-full gap-2"
                        disabled={!pendingConnectorDeviceID || !pendingConnectorWorkspace.trim()}
                        onClick={() => setSessionConnector(
                          pendingConnectorDeviceID,
                          pendingConnectorWorkspace.trim(),
                          pendingConnectorApprovalMode,
                          commandPrefixesFromText(pendingConnectorCommandPrefixes)
                        )}
                      >
                        <Check size={16} />
                        {copy.setDevice}
                      </Button>
                    </div>
                  </div>
                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{approvalModeCopy.label}</span>
                    <Select value={String((pendingConnectorApprovalMode) || "__shadcn_empty__")} onValueChange={(value) => setPendingConnectorApprovalMode(normalizeConnectorApprovalMode((value === "__shadcn_empty__" ? "" : value)))}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>
                      <SelectItem value="sandbox">{approvalModeCopy.sandbox}</SelectItem>
                      <SelectItem value="full_access">{approvalModeCopy.fullAccess}</SelectItem>
                      <SelectItem value="assistant" disabled={!currentAdvancedSettings.connector_approval_agent_id}>{approvalModeCopy.assistant}</SelectItem>
                    </SelectContent></Select>
                    {pendingConnectorApprovalMode === "sandbox" && (
                      <span className="block text-xs text-muted-foreground">{approvalModeCopy.sandboxHint}</span>
                    )}
                    {pendingConnectorApprovalMode === "assistant" && !currentAdvancedSettings.connector_approval_agent_id && (
                      <span className="block text-xs text-destructive">{approvalModeCopy.agentRequired}</span>
                    )}
                  </label>
                  {pendingConnectorIsWindows && pendingConnectorApprovalMode === "sandbox" && (
                    <label className="block space-y-1 text-sm">
                      <span className="font-medium">{language === "zh" ? "沙箱终端环境" : language === "ja" ? "サンドボックスのシェル" : "Sandbox shell"}</span>
                      <Select disabled={savingConnectorShell} value={pendingConnectorWindowsShell} onValueChange={(value) => void selectConnectorWindowsShell(value === "pwsh" ? "pwsh" : "cmd")}>
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="cmd">cmd.exe</SelectItem><SelectItem value="pwsh">PowerShell 7 (pwsh)</SelectItem></SelectContent>
                      </Select>
                    </label>
                  )}
                  <label className="space-y-1 text-sm">
                    <span className="font-medium">{copy.connectorCommandPrefixes}</span>
                    <textarea
                      className="min-h-24 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                      value={pendingConnectorCommandPrefixes}
                      placeholder={copy.connectorCommandPrefixesPlaceholder}
                      onChange={(event) => setPendingConnectorCommandPrefixes(event.target.value)}
                    />
                    <span className="block text-xs text-muted-foreground">{copy.connectorCommandPrefixesHint}</span>
                  </label>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button disabled={savingConnectorShell} onClick={() => setIsConfigOpen(false)}>{copy.done}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {isAdvanced && sessionCapabilityPickerConfig && (
        <Dialog open onOpenChange={(open) => !open && setSessionCapabilityPicker(null)}>
          <DialogContent className="max-h-[75vh] max-w-lg overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{copy.add}{sessionCapabilityPickerConfig.title}</DialogTitle>
            </DialogHeader>
            {sessionCapabilityPickerConfig.items.length === 0 ? (
              <div className="rounded-md border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">{sessionCapabilityPickerConfig.empty}</div>
            ) : (
              <div className="space-y-2">
                {sessionCapabilityPickerConfig.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="grid w-full grid-cols-[1fr_auto] gap-2 rounded-md border p-3 text-left transition-colors hover:bg-muted/50"
                    onClick={() => sessionCapabilityPickerConfig.onAdd(item.id)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{item.name}</span>
                      {item.description && <span className="mt-1 block truncate text-xs text-muted-foreground">{item.description}</span>}
                    </span>
                    <Plus size={16} className="mt-0.5 text-muted-foreground" />
                  </button>
                ))}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
      </div>
    </div>
  )
})

export default Chat


type MarkdownBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "quote"; lines: string[] }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "code"; language: string; text: string }
  | { type: "table"; headers: string[]; alignments: Array<"left" | "center" | "right">; rows: string[][] }
  | { type: "hr" }

function MarkdownContentImpl({ content }: { content: string }) {
  const blocks = parseMarkdownBlocks(content)
  if (blocks.length === 0) {
    return null
  }
  return (
    <div className="space-y-2 break-words leading-relaxed">
      {blocks.map((block, index) => renderMarkdownBlock(block, index))}
    </div>
  )
}

/**
 * Parsing markdown is by far the most expensive per-message work, and the whole
 * conversation re-renders on every streaming frame. The component depends on the
 * text alone, so an unchanged message skips the parser entirely.
 */
const MarkdownContent = memo(MarkdownContentImpl)

function UserMessageContent({ content, blocks = [] }: { content: string; blocks?: ConversationComposerBlock[] }) {
  const parsed = parseMessageAttachments(content)
  return (
    <div className="space-y-2">
      {parsed.text && <MarkdownContent content={parsed.text} />}
      {parsed.attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {parsed.attachments.map((attachment, index) => (
            <div
              key={`${attachment.storageID || attachment.name}-${index}`}
              className="flex max-w-full items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-xs shadow-sm"
            >
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">{attachment.name}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span>{attachment.type || "application/octet-stream"}</span>
                  <span>{attachment.sizeLabel || "0 B"}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {blocks.length > 0 && <div className="flex flex-wrap gap-2">
        {blocks.map((block) => <div key={block.id} className="flex max-w-full items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-xs">
          {block.kind === "file" ? <FileText size={14} className="shrink-0 text-muted-foreground" /> : <Quote size={14} className="shrink-0 text-muted-foreground" />}
          <span className="truncate">{block.label}</span>
        </div>)}
      </div>}
    </div>
  )
}

function AttachmentChips({
  attachments,
  removeLabel,
  onRemove,
}: {
  attachments: ChatAttachment[]
  removeLabel: string
  onRemove: (id: string) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {attachments.map((attachment) => (
        <div key={attachment.id} className="flex max-w-full items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <Paperclip size={14} className="shrink-0" />
          <span className="truncate">{attachment.name}</span>
          <span className="shrink-0 text-muted-foreground">{formatBytes(attachment.size)}</span>
          <button type="button" className="rounded p-0.5 hover:bg-muted" onClick={() => onRemove(attachment.id)} aria-label={removeLabel}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}

/** A shared empty list: a fresh `[]` on every render defeats the memo checks below. */
const EMPTY_APPROVAL_TASKS: ConnectorApprovalTask[] = []

/**
 * Memoised because it is the expensive row: it derives round blocks, then
 * renders markdown and tool calls for every part. Every prop is either a
 * primitive or held stable by the caller, so an untouched message costs one
 * shallow comparison instead of a full re-render.
 */
/**
 * The send time that appears beside a message's copy/fork buttons on hover.
 * It rides in the same row, so it fades in and out with them.
 */
const MessageSentAt = memo(function MessageSentAt({
  message,
  language,
}: {
  message: ChatMessage
  language: string
}) {
  const locale = messageTimeLocale(language)
  const clock = formatMessageClock(message.created_at, { locale })
  if (!clock) {
    return null
  }
  const label = language === "zh" ? "发送时间" : language === "ja" ? "送信時刻" : "Sent"
  return (
    <time
      dateTime={message.created_at}
      title={`${label}: ${formatMessageMoment(message.created_at, locale)}`}
      className="pointer-events-none self-center px-1 text-[11px] tabular-nums text-muted-foreground"
    >
      {clock}
    </time>
  )
})

const AssistantMessageSequence = memo(function AssistantMessageSequence({
  message,
  activeRun,
  copy,
  approvalTasks,
  decidingTaskID,
  onDecide,
  onCopy,
  onFork,
  forkEnabled,
  forkLabel,
  language,
  controlsHidden,
  workedDurationMs,
}: {
  message: ChatMessage
  activeRun?: ChatRun
  copy: ChatCopy
  approvalTasks: ConnectorApprovalTask[]
  decidingTaskID: string
  onDecide: (taskID: string, approved: boolean) => void
  onCopy: (message: ChatMessage) => void
  onFork: (message: ChatMessage) => void
  forkEnabled: boolean
  forkLabel: string
  language: string
  controlsHidden: boolean
  workedDurationMs?: number
}) {
  const [workExpanded, setWorkExpanded] = useState(false)
  const [hasExpandedWork, setHasExpandedWork] = useState(false)
  const parts = messageContentParts(message, activeRun, copy)
  const callIsRunning = Boolean(activeRun && activeRun.assistant_message_id === message.id && isRunActive(activeRun))
  const records = message.records?.length ? message.records : conversationRecords(parts, message.tool_calls || [])
  const blocks = messageRoundBlocks(records)
  if (blocks.length === 0) {
    return null
  }

  const hasToolBlocks = blocks.some((block) => block.kind !== "text")
  const shouldCollapseWork = !callIsRunning && hasToolBlocks
  const lastBlock = blocks[blocks.length - 1]
  const collapsedBlocks = shouldCollapseWork
    ? lastBlock?.kind === "text"
      ? blocks.slice(0, -1)
      : blocks
    : []
  const visibleBlocks = shouldCollapseWork
    ? lastBlock?.kind === "text"
      ? [lastBlock]
      : []
    : blocks

  const formatWorkedLabel = (ms?: number) => {
    const totalSeconds = typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0
    if (totalSeconds <= 0) {
      return language === "zh" ? "已工作" : language === "ja" ? "作業完了" : "Worked"
    }
    const mins = Math.floor(totalSeconds / 60)
    const secs = totalSeconds % 60
    if (language === "zh") {
      return mins > 0 ? `已工作 ${mins} 分 ${secs} 秒` : `已工作 ${secs} 秒`
    }
    if (language === "ja") {
      return mins > 0 ? `${mins}分${secs}秒作業しました` : `${secs}秒作業しました`
    }
    return mins > 0 ? `Worked for ${mins}m ${secs}s` : `Worked for ${secs}s`
  }

  const renderBlock = (block: (typeof blocks)[number]) =>
    block.kind === "text" ? (
      <div key={block.id} className="space-y-1.5">
        {block.parts.map((part, index) => (
          <div key={`${block.id}-part-${index}`} className="group space-y-1.5">
            <div className="flex justify-start">
              <div className="min-w-0 w-full py-2 text-sm leading-7 text-foreground">
                <MarkdownContent content={part.content} />
              </div>
            </div>
            <div
              className={cn(
                "flex justify-start gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100",
                controlsHidden && "pointer-events-none opacity-0"
              )}
            >
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onCopy(message)} title={copy.copyMessage}>
                <Copy size={14} />
              </Button>
              {forkEnabled && <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onFork(message)} title={forkLabel}><GitBranch size={14} /></Button>}
              <MessageSentAt message={message} language={language} />
            </div>
          </div>
        ))}
      </div>
    ) : (
      <div key={block.id} className="flex justify-start">
        <div className="min-w-0 w-full">
          <ToolCallRounds
            operations={block.operations}
            toolCalls={block.toolCalls}
            expanded={callIsRunning}
            copy={copy}
            approvalTasks={block.toolCalls.some((toolCall) => toolCall.status === "approval_required") ? approvalTasks : EMPTY_APPROVAL_TASKS}
            decidingTaskID={decidingTaskID}
            onDecide={onDecide}
          />
        </div>
      </div>
    )

  return (
    <div data-message-id={message.id} className="space-y-1.5">
      {collapsedBlocks.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              setHasExpandedWork(true)
              setWorkExpanded((open) => !open)
            }}
            className="inline-flex items-center gap-1 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
            aria-expanded={workExpanded}
          >
            <span>{formatWorkedLabel(workedDurationMs)}</span>
            <ChevronRight size={14} className={cn("transition-transform duration-150", workExpanded && "rotate-90")} />
          </button>
          {hasExpandedWork && (
            <div
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
                workExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
              )}
              aria-hidden={!workExpanded}
            >
              <div className="overflow-hidden">
                <div className="space-y-1.5 border-l-2 border-border/60 pl-3 pt-1">
                  {collapsedBlocks.map(renderBlock)}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {visibleBlocks.map(renderBlock)}
    </div>
  )
})

const MessageContent = memo(function MessageContent({
  message,
  activeRun,
  isAdvanced,
  copy,
  approvalTasks,
  decidingTaskID,
  onDecide,
  hideToolCalls = false,
}: {
  message: ChatMessage
  activeRun?: ChatRun
  isAdvanced: boolean
  copy: ChatCopy
  approvalTasks: ConnectorApprovalTask[]
  decidingTaskID: string
  onDecide: (taskID: string, approved: boolean) => void
  hideToolCalls?: boolean
}) {
  if (message.role !== "assistant") {
    return <UserMessageContent content={messageDisplayContent(message, activeRun, copy)} blocks={composerBlocksFromMessage(message)} />
  }

  const parts = messageContentParts(message, activeRun, copy)
  const callIsRunning = Boolean(activeRun && activeRun.assistant_message_id === message.id && isRunActive(activeRun))
  if (hideToolCalls) {
    if (parts.length === 0) {
      return <MarkdownContent content={messageDisplayContent(message, activeRun, copy)} />
    }
    return (
      <div className="space-y-2">
        {parts.map((part, index) => (
          <MarkdownContent key={`${normalizedRound(part.round)}-text-${index}`} content={part.content} />
        ))}
      </div>
    )
  }
  const records = message.records?.length ? message.records : conversationRecords(parts, message.tool_calls || [])
  const blocks = messageRoundBlocks(records)
  if (blocks.length === 0) {
    return <MarkdownContent content={messageDisplayContent(message, activeRun, copy)} />
  }

  return (
    <div className="space-y-3">
      {blocks.map((block) => block.kind === "text" ? (
        <div key={block.id} className="space-y-2">
          {block.parts.map((part, index) => (
            <MarkdownContent key={`${block.id}-text-${index}`} content={part.content} />
          ))}
        </div>
      ) : (
        <ToolCallRounds
          key={block.id}
          operations={block.operations}
          toolCalls={block.toolCalls}
          expanded={callIsRunning}
          copy={copy}
          approvalTasks={isAdvanced && block.toolCalls.some((toolCall) => toolCall.status === "approval_required") ? approvalTasks : EMPTY_APPROVAL_TASKS}
          decidingTaskID={decidingTaskID}
          onDecide={onDecide}
        />
      ))}
    </div>
  )
})

/** Line counts reported by a file-writing tool, dug out of its JSON result. */
function fileEditStats(result?: string) {
  if (!result) return null
  let value: unknown
  try { value = JSON.parse(result) } catch { return null }
  const find = (node: any): any => {
    if (!node || typeof node !== "object") return null
    if (typeof node.added === "number" && typeof node.removed === "number") return node
    // Connector replies arrive wrapped, and MCP replies put the payload in a content list.
    for (const key of ["result", "data", "output", "payload"]) {
      const found = find(node[key])
      if (found) return found
    }
    if (Array.isArray(node.content)) {
      for (const item of node.content) {
        const text = typeof item?.text === "string" ? item.text : ""
        if (!text) continue
        try {
          const found = find(JSON.parse(text))
          if (found) return found
        } catch {
          // Not JSON, so it carries no counts.
        }
      }
    }
    return null
  }
  const node = find(value)
  if (!node) return null
  return { path: String(node.path ?? ""), added: Number(node.added) || 0, removed: Number(node.removed) || 0 }
}

/** One row per file, with the last edit to that file standing in for it. */
function fileEditSummary(toolCalls: ChatToolCall[], workspacePath?: string) {
  const byPath = new Map<string, { path: string; label: string; added: number; removed: number }>()
  for (const call of toolCalls) {
    const kind = builtinToolKind(call)
    if (kind !== "write" && kind !== "replace") continue
    const stats = fileEditStats(call.result)
    if (!stats || (!stats.added && !stats.removed)) continue
    const full = stats.path || stringArgument(call.arguments, "path")
    if (!full) continue
    const root = workspacePath || stringArgument(call.arguments, "workspace_path") || stringArgument(call.arguments, "connector_workspace_path")
    const relative = root && full.startsWith(root) ? full.slice(root.length).replace(/^[\\/]+/, "") : full
    const label = relative.replace(/\\/g, "/")
    // A file edited twice in one round is reported by its final edit, so the totals
    // describe the round rather than the sum of every intermediate write.
    byPath.set(full, { path: full, label, added: stats.added, removed: stats.removed })
  }
  if (byPath.size === 0) return null
  const files = [...byPath.values()]
  return { files, added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) }
}

const FileEditCard = memo(function FileEditCard({ summary }: { summary: NonNullable<ReturnType<typeof fileEditSummary>> }) {
  const { language } = useI18n()
  const [open, setOpen] = useState(false)
  const title = language === "zh" ? `已编辑 ${summary.files.length} 个文件`
    : language === "ja" ? `${summary.files.length} 個のファイルを編集しました`
    : `Edited ${summary.files.length} ${summary.files.length === 1 ? "file" : "files"}`
  const count = summary.files.length
  // A single file has nothing to expand: the heading already names it.
  const expandable = count > 1
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border/70 bg-muted/20">
      <button
        type="button"
        onClick={() => expandable && setOpen(!open)}
        aria-expanded={expandable ? open : undefined}
        className={cn("flex w-full items-center gap-3 px-3 py-2.5 text-left", expandable && "hover:bg-muted/40")}
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><FileDiff size={18} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{expandable ? title : summary.files[0].label}</span>
          <span className="block text-xs tabular-nums">
            <span className="text-emerald-600 dark:text-emerald-400">+{summary.added}</span>
            <span className="ml-1.5 text-rose-600 dark:text-rose-400">-{summary.removed}</span>
          </span>
        </span>
        {expandable && <ChevronDown size={15} className={cn("shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", !open && "-rotate-90")} />}
      </button>
      {expandable && (
        <Collapse open={open}>
          <ul className="border-t border-border/70">
            {summary.files.map((file) => (
              <li key={file.path} className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm">
                <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={file.path}>{file.label}</span>
                <span className="shrink-0 text-xs tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span>
                  <span className="ml-1.5 text-rose-600 dark:text-rose-400">-{file.removed}</span>
                </span>
              </li>
            ))}
          </ul>
        </Collapse>
      )}
    </div>
  )
})

const ToolCallRounds = memo(function ToolCallRounds({
  operations = [], toolCalls, copy, approvalTasks = EMPTY_APPROVAL_TASKS, decidingTaskID = "", onDecide, expanded = false,
}: {
  operations?: ConversationOperation[]
  toolCalls: ChatToolCall[]
  copy: ChatCopy
  approvalTasks?: ConnectorApprovalTask[]
  decidingTaskID?: string
  onDecide?: (taskID: string, approved: boolean) => void
  expanded?: boolean
}) {
  const { language } = useI18n()
  const edits = useMemo(() => fileEditSummary(toolCalls), [toolCalls])
  const toolCallById = useMemo(() => new Map(toolCalls.map((call) => [call.id, call])), [toolCalls])
  const items = useMemo(
    () => operations.length > 0 ? operations : toolCalls.map((call) => toolCallToOperation(call)),
    [operations, toolCalls],
  )
  if (items.length === 0) return null
  const matchingApprovals = approvalTasks.filter((task) => toolCalls.some((call) => connectorApprovalTaskMatchesToolCall(call, task)))
  return (
    <OperationGroup
      operations={items}
      language={language}
      expanded={expanded}
      headerSlot={edits ? <FileEditCard summary={edits} /> : undefined}
      renderRowActions={(operation) => {
        const call = toolCallById.get(operation.id)
        const approvalTask = call ? findConnectorApprovalTask(call, approvalTasks) : undefined
        if (!approvalTask) return null
        return <ConnectorApprovalControls task={approvalTask} copy={copy} decidingTaskID={decidingTaskID} onDecide={onDecide} className="my-1 ml-6" />
      }}
      collapsedFooter={matchingApprovals.length > 0 ? (
        <>
          {matchingApprovals.map((task) => (
            <div key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              <span>{copy.toolStatusApprovalRequired}</span>
              <ConnectorApprovalControls task={task} copy={copy} decidingTaskID={decidingTaskID} onDecide={onDecide} />
            </div>
          ))}
        </>
      ) : undefined}
    />
  )
})

function TaskChangesDialog({
  open,
  onOpenChange,
  summary,
  selectedPath,
  onSelectPath,
  loadingFile,
  copy,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  summary: TaskChangeSummary
  selectedPath: string
  onSelectPath: (path: string) => void
  loadingFile: boolean
  copy: typeof zhTaskChangeCopy
}) {
  const selectedFile = summary.files.find((file) => file.path === selectedPath) || summary.files[0]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-5xl overflow-hidden p-0">
        <DialogHeader className="border-b px-5 py-4 pr-12">
          <DialogTitle>{copy.title}</DialogTitle>
          <div className="mt-1 flex items-center gap-3 text-xs font-medium tabular-nums">
            <span className="text-muted-foreground">{copy.summary.replace("{count}", String(summary.files.length))}</span>
            <span className="text-primary">+{summary.additions}</span>
            <span className="text-destructive">-{summary.deletions}</span>
          </div>
        </DialogHeader>
        <div className="grid min-h-0 md:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="max-h-[65vh] overflow-y-auto border-b p-2 md:border-b-0 md:border-r">
            {summary.files.map((file) => {
              const selected = file.path === selectedFile?.path
              return (
                <button
                  key={file.path}
                  type="button"
                  className={cn(
                    "w-full rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-muted",
                    selected && "bg-primary/10 text-primary"
                  )}
                  onClick={() => onSelectPath(file.path)}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText size={15} className="shrink-0" />
                    <span className="truncate font-medium">{file.path}</span>
                  </div>
                  <div className="mt-1 flex gap-2 pl-5 text-xs font-medium tabular-nums">
                    <span className="text-primary">+{file.additions}</span>
                    <span className="text-destructive">-{file.deletions}</span>
                  </div>
                </button>
              )
            })}
          </div>
          <div className="min-h-0 overflow-y-auto">
            {selectedFile ? (
              <>
                <div className="sticky top-0 z-10 border-b bg-popover px-4 py-3 font-mono text-xs text-muted-foreground">{selectedFile.path}</div>
                <div className="space-y-3 p-3">
                  {selectedFile.entries.length > 0 ? selectedFile.entries.map((entry, index) => (
                    <div key={`${entry.path}-${index}`} className="overflow-hidden rounded-md border">
                      <LineDiff oldText={entry.oldText} newText={entry.newText} />
                    </div>
                  )) : selectedFile.content !== undefined ? (
                    <div>
                      <div className="mb-2 text-xs text-muted-foreground">{copy.empty}</div>
                      <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs leading-relaxed">{loadingFile ? copy.loadingFile : selectedFile.content}</pre>
                    </div>
                  ) : <div className="py-12 text-center text-sm text-muted-foreground">{copy.empty}</div>}
                </div>
              </>
            ) : (
              <div className="flex min-h-64 items-center justify-center p-4 text-sm text-muted-foreground">{copy.empty}</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ConnectorApprovalControls({
  task,
  copy,
  decidingTaskID,
  onDecide,
  className,
}: {
  task?: ConnectorApprovalTask
  copy: ChatCopy
  decidingTaskID: string
  onDecide?: (taskID: string, approved: boolean) => void
  className?: string
}) {
  if (!task || !onDecide) {
    return null
  }
  // A command asking to leave the sandbox is a wider decision than the usual
  // "may this run?", so the prompt says so before either button is pressed.
  const escalation = connectorApprovalEscalation(task)
  return (
    <div className={cn("flex shrink-0 flex-col items-end gap-1.5", className)}>
      {escalation && (
        <div className="flex max-w-full items-start gap-1.5 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
          <TriangleAlert size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 whitespace-pre-wrap break-words">
            {copy.escalationApprovalHint}
            {/* The reason is model text, so it is labelled rather than left to
                read as part of the prompt's own wording. */}
            {escalation.reason ? `\n${copy.escalationReasonLabel}: ${escalation.reason}` : ""}
          </span>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={Boolean(decidingTaskID)}
          onClick={() => onDecide(task.id, false)}
        >
          <X size={14} />
          {copy.rejectConnectorTask}
        </Button>
        <Button
          size="sm"
          disabled={Boolean(decidingTaskID)}
          onClick={() => onDecide(task.id, true)}
        >
          <Check size={14} />
          {copy.approveConnectorTask}
        </Button>
      </div>
    </div>
  )
}

function AskUserPromptCard({
  prompt,
  copy,
  disabled,
  onSubmit,
}: {
  prompt: AskUserPromptData
  copy: ChatCopy
  disabled: boolean
  onSubmit: (text: string) => void
}) {
  const [selectedLabels, setSelectedLabels] = useState<string[]>([])
  const [customText, setCustomText] = useState("")

  const toggleOption = (label: string) => {
    if (disabled) {
      return
    }
    if (!prompt.multiSelect) {
      onSubmit(label)
      return
    }
    setSelectedLabels((current) => current.includes(label) ? current.filter((item) => item !== label) : [...current, label])
  }

  const submitAnswer = () => {
    if (disabled) {
      return
    }
    const parts = prompt.multiSelect ? [...selectedLabels] : []
    const text = customText.trim()
    if (text) {
      parts.push(text)
    }
    if (parts.length === 0) {
      return
    }
    onSubmit(parts.join("、"))
  }

  return (
    <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm shadow-sm">
      <div className="flex items-start gap-2">
        <MessageCircleQuestion size={15} className="mt-0.5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-muted-foreground">{copy.askUserTitle}</div>
          <div className="mt-0.5 whitespace-pre-wrap break-words text-foreground">{prompt.question}</div>
        </div>
      </div>
      {prompt.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {prompt.options.map((option) => {
            const selected = prompt.multiSelect && selectedLabels.includes(option.label)
            return (
              <button
                key={option.label}
                type="button"
                disabled={disabled}
                title={option.description || undefined}
                onClick={() => toggleOption(option.label)}
                className={cn(
                  "max-w-full rounded-md border px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                  selected ? "border-primary bg-primary/15 text-foreground" : "border-border bg-background hover:border-primary/60 hover:bg-muted"
                )}
              >
                <span className="flex items-center gap-1.5">
                  {prompt.multiSelect && (
                    <span className={cn("flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border", selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50")}>
                      {selected && <Check size={10} />}
                    </span>
                  )}
                  <span className="break-words font-medium">{option.label}</span>
                </span>
                {option.description && <span className="mt-0.5 block break-words text-muted-foreground">{option.description}</span>}
              </button>
            )
          })}
        </div>
      )}
      {(prompt.multiSelect || prompt.allowCustom) && (
        <div className="flex items-center gap-2">
          {prompt.allowCustom && (
            <Input
              value={customText}
              disabled={disabled}
              onChange={(event) => setCustomText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  submitAnswer()
                }
              }}
              placeholder={copy.askUserCustomPlaceholder}
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary/60 disabled:opacity-60"
            />
          )}
          {(prompt.multiSelect || customText.trim() !== "") && (
            <Button
              size="sm"
              className="h-8 shrink-0 text-xs"
              disabled={disabled || (selectedLabels.length === 0 && customText.trim() === "")}
              onClick={submitAnswer}
            >
              {prompt.multiSelect ? copy.askUserConfirm : copy.send}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function sessionTaskStatusLabel(status: SessionTaskStatus, copy: ChatCopy): string {
  switch (status) {
    case "in_progress":
      return copy.taskStatusInProgress
    case "completed":
      return copy.taskStatusCompleted
    case "skipped":
      return copy.taskStatusSkipped
    default:
      return copy.taskStatusPending
  }
}

function SessionTaskPlanPanel({
  tasks,
  copy,
  isOpen,
  onToggle,
}: {
  tasks: SessionTask[]
  copy: ChatCopy
  isOpen: boolean
  onToggle: () => void
}) {
  if (tasks.length === 0) {
    return null
  }
  const completedCount = tasks.filter((task) => task.status === "completed" || task.status === "skipped").length
  return (
    <div className="overflow-hidden rounded-md border border-border bg-background shadow-sm">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium transition-colors hover:bg-muted"
        onClick={onToggle}
        aria-expanded={isOpen}
        title={copy.taskPlanToggle}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ListTodo size={14} className="shrink-0 text-primary" />
          <span className="truncate">{copy.taskPlan}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{completedCount}/{tasks.length}</span>
        </span>
        <ChevronDown size={14} className={cn("shrink-0 text-muted-foreground transition-transform", !isOpen && "-rotate-90")} />
      </button>
      {isOpen && (
        <ul className="max-h-44 space-y-1.5 overflow-y-auto border-t border-border px-3 py-2">
          {tasks.map((task) => (
            <li key={task.id} className="flex items-start gap-2 text-xs" title={task.note || task.description || undefined}>
              {task.status === "completed" ? (
                <Check size={13} className="mt-0.5 shrink-0 text-primary" />
              ) : task.status === "in_progress" ? (
                <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-primary" />
              ) : task.status === "skipped" ? (
                <X size={13} className="mt-0.5 shrink-0 text-muted-foreground" />
              ) : (
                <span className="mt-[3px] h-2.5 w-2.5 shrink-0 rounded-full border border-muted-foreground/50" aria-hidden />
              )}
              <span
                className={cn(
                  "min-w-0 flex-1 break-words",
                  (task.status === "completed" || task.status === "skipped") && "text-muted-foreground line-through",
                  task.status === "in_progress" && "font-medium text-foreground"
                )}
              >
                {task.title}
              </span>
              <span className="sr-only">{sessionTaskStatusLabel(task.status, copy)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PendingConnectorApprovalsPanel({
  tasks,
  copy,
  decidingTaskID,
  onDecide,
}: {
  tasks: ConnectorApprovalTask[]
  copy: ChatCopy
  decidingTaskID: string
  onDecide: (taskID: string, approved: boolean) => void
}) {
  if (tasks.length === 0) {
    return null
  }
  return (
    <div className="rounded-md border border-primary/40 bg-primary/10 p-3 text-sm">
      <div className="font-medium text-foreground">{copy.connectorApprovalTitle}</div>
      <div className="mt-1 text-xs text-muted-foreground">{copy.connectorApprovalDescription}</div>
      <div className="mt-3 space-y-2">
        {tasks.map((task) => (
          <div key={task.id} className="rounded-md border bg-background p-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 text-xs">
                <div className="font-medium">{connectorApprovalTaskTitle(task)}</div>
                <div className="mt-1 whitespace-pre-wrap break-words font-mono text-muted-foreground">{connectorApprovalTaskSubtitle(task)}</div>
              </div>
              <ConnectorApprovalControls
                task={task}
                copy={copy}
                decidingTaskID={decidingTaskID}
                onDecide={onDecide}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function AgentWorkDialog({
  open,
  onOpenChange,
  work,
  selectedAgentID,
  onSelectAgent,
  copy,
  chatCopy,
  decidingTaskID,
  onDecideConnectorTask,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  work?: AgentWorkResponse
  selectedAgentID: string
  onSelectAgent: (agentID: string) => void
  copy: AgentGroupCopy
  chatCopy: ChatCopy
  decidingTaskID: string
  onDecideConnectorTask: (taskID: string, approved: boolean) => void
}) {
  const agents = work?.agents || []
  const connectorTasks = work?.connector_tasks || []
  const activeAgent = agents.find((agent) => agent.agent_id === selectedAgentID) || agents[0]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{copy.workStatus}</DialogTitle>
        </DialogHeader>
        <div className="grid min-h-0 gap-3 md:grid-cols-[16rem_1fr]">
          <div className="max-h-[65vh] space-y-2 overflow-y-auto rounded-md border p-2">
            {agents.length === 0 ? (
              <div className="px-3 py-10 text-center text-sm text-muted-foreground">{copy.noWorkStatus}</div>
            ) : (
              agents.map((agent) => {
                const selected = (selectedAgentID || activeAgent?.agent_id) === agent.agent_id
                return (
                  <button
                    key={agent.agent_id}
                    type="button"
                    className={cn(
                      "w-full rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-muted",
                      selected && "border-primary bg-primary/5 text-primary"
                    )}
                    onClick={() => onSelectAgent(agent.agent_id)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{agent.agent_name || agent.agent_id}</span>
                      <span className={cn(
                        "shrink-0 rounded px-1.5 py-0.5 text-[11px]",
                        agent.working ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                      )}>
                        {agent.working ? copy.working : copy.idle}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-xs text-muted-foreground">
                      {agent.agent_type} · {agentWorkStatusText(agent.status, copy)}
                    </div>
                  </button>
                )
              })
            )}
          </div>

          <div className="flex max-h-[65vh] min-h-0 flex-col rounded-md border">
            {activeAgent ? (
              <>
                <div className="border-b px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{activeAgent.agent_name || activeAgent.agent_id}</span>
                    <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">{activeAgent.agent_type}</span>
                    <span className={cn("rounded px-2 py-0.5 text-xs", activeAgent.working ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
                      {activeAgent.working ? copy.working : copy.idle}
                    </span>
                  </div>
                  {activeAgent.updated_at && (
                    <div className="mt-1 text-xs text-muted-foreground">{copy.updatedAt}: {formatAgentWorkTime(activeAgent.updated_at)}</div>
                  )}
                </div>
                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                  {connectorTasks.length > 0 && (
                    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium">{copy.roleTool}</span>
                        <span className="text-muted-foreground">{connectorTasks.length}</span>
                      </div>
                      <div className="space-y-2">
                        {connectorTasks.map((task) => (
                          <AgentWorkConnectorTaskItem
                            key={task.id}
                            task={task}
                            runID={work?.run_id || ""}
                            copy={copy}
                            chatCopy={chatCopy}
                            decidingTaskID={decidingTaskID}
                            onDecide={onDecideConnectorTask}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                  {activeAgent.messages.length === 0 ? (
                    <div className="rounded-md border border-dashed px-3 py-10 text-center text-sm text-muted-foreground">{copy.noWorkMessages}</div>
                  ) : (
                    activeAgent.messages.map((message, index) => (
                      <div key={`${message.created_at || index}-${index}`} className="rounded-md border bg-background p-3 text-sm">
                        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="rounded bg-muted px-1.5 py-0.5">{agentWorkRoleLabel(message.role, copy)}</span>
                          {message.tool && <span>{message.tool}</span>}
                          {message.status && <span>{agentWorkStatusText(message.status, copy)}</span>}
                          {message.created_at && <span className="ml-auto">{formatAgentWorkTime(message.created_at)}</span>}
                        </div>
                        <MarkdownContent content={message.content} />
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="flex min-h-[18rem] items-center justify-center px-3 text-sm text-muted-foreground">{copy.noWorkStatus}</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function AgentWorkConnectorTaskItem({
  task,
  runID,
  copy,
  chatCopy,
  decidingTaskID,
  onDecide,
}: {
  task: AgentWorkConnectorTask
  runID: string
  copy: AgentGroupCopy
  chatCopy: ChatCopy
  decidingTaskID: string
  onDecide: (taskID: string, approved: boolean) => void
}) {
  const pending = task.status === "pending_approval"
  const approvalTask = agentWorkConnectorTaskAsApprovalTask(task, runID)
  const target =
    stringArgument(task.payload, "path") ||
    stringArgument(task.payload, "command") ||
    stringArgument(task.payload, "url") ||
    stringArgument(task.payload, "query")
  const payloadText = JSON.stringify(task.payload, null, 2)
  return (
    <div className="rounded-md border bg-background p-2 text-xs">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{task.action || "connector"}</span>
            <span className={cn("rounded px-1.5 py-0.5", pending ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
              {agentWorkStatusText(task.status, copy)}
            </span>
            {task.updated_at && <span className="text-muted-foreground">{formatAgentWorkTime(task.updated_at)}</span>}
          </div>
          <div className="mt-1 truncate text-muted-foreground">
            {[task.device_name, task.workspace_path, target].filter(Boolean).join(" · ") || task.id}
          </div>
        </div>
        {pending && (
          <ConnectorApprovalControls
            task={approvalTask}
            copy={chatCopy}
            decidingTaskID={decidingTaskID}
            onDecide={onDecide}
          />
        )}
      </div>
      {payloadText !== "{}" && (
        <pre className="mt-2 max-h-28 overflow-auto rounded bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">{payloadText}</pre>
      )}
      {(task.result || task.error_message) && (
        <div className={cn("mt-2 whitespace-pre-wrap rounded px-2 py-1", task.error_message ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
          {task.error_message || task.result}
        </div>
      )}
    </div>
  )
}

function agentWorkConnectorTaskAsApprovalTask(task: AgentWorkConnectorTask, runID: string): ConnectorApprovalTask {
  return {
    id: task.id,
    device_id: task.device_id,
    device_name: task.device_name,
    run_id: runID,
    action: task.action,
    workspace_path: task.workspace_path,
    payload: task.payload,
    created_at: task.created_at,
  }
}

function ReplacementDiffList({ entries, copy }: { entries: ReplacementEntry[]; copy: ChatCopy }) {
  if (entries.length === 0) {
    return <div className="mt-2 rounded bg-muted px-3 py-2 text-xs text-muted-foreground">{copy.toolArguments}</div>
  }
  return (
    <div className="mt-2 space-y-3">
      {entries.map((entry, index) => (
        <div key={`${entry.path}-${index}`} className="overflow-hidden rounded-md border">
          {entry.path && <div className="border-b bg-muted/60 px-2 py-1 font-mono text-[11px] text-muted-foreground">{entry.path}</div>}
          <LineDiff oldText={entry.oldText} newText={entry.newText} />
        </div>
      ))}
    </div>
  )
}

function LineDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const hunks = diffHunks(oldText, newText, 2)
  return (
    <div className="max-h-96 overflow-auto bg-background py-1 font-mono text-xs">
      {hunks.map((hunk, hunkIndex) => (
        <div key={hunkIndex}>
          {hunkIndex > 0 && <div className="px-2 py-1 text-muted-foreground">...</div>}
          {hunk.map((line, lineIndex) => (
            <div
              key={`${hunkIndex}-${lineIndex}`}
              className={cn(
                "grid grid-cols-[1.5rem_1fr] gap-2 whitespace-pre-wrap break-words px-2 py-0.5",
                line.type === "remove" && "bg-destructive/10 text-destructive",
                line.type === "add" && "bg-primary/10 text-primary",
                line.type === "context" && "text-muted-foreground"
              )}
            >
              <span className="select-none text-right opacity-70">{line.type === "remove" ? "-" : line.type === "add" ? "+" : " "}</span>
              <span>{line.text || " "}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const blocks: MarkdownBlock[] = []
  let paragraph: string[] = []
  let index = 0

  const flushParagraph = () => {
    const text = paragraph.join("\n").trim()
    if (text) {
      blocks.push({ type: "paragraph", text })
    }
    paragraph = []
  }

  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()

    if (!trimmed) {
      flushParagraph()
      index += 1
      continue
    }

    const fence = trimmed.match(/^```([\w-]*)\s*$/)
    if (fence) {
      flushParagraph()
      const language = fence[1] || ""
      const codeLines: string[] = []
      index += 1
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index])
        index += 1
      }
      if (index < lines.length) {
        index += 1
      }
      blocks.push({ type: "code", language, text: codeLines.join("\n") })
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph()
      blocks.push({ type: "hr" })
      index += 1
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      flushParagraph()
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() })
      index += 1
      continue
    }

    const headerCells = parseMarkdownTableRow(line)
    const separatorCells = index + 1 < lines.length ? parseMarkdownTableRow(lines[index + 1]) : null
    if (headerCells && separatorCells && headerCells.length > 0 && headerCells.length === separatorCells.length && markdownTableSeparator(separatorCells)) {
      flushParagraph()
      const alignments = separatorCells.slice(0, headerCells.length).map(markdownTableAlignment)
      const rows: string[][] = []
      index += 2
      while (index < lines.length) {
        const row = parseMarkdownTableRow(lines[index])
        if (!row) {
          break
        }
        rows.push(Array.from({ length: headerCells.length }, (_, cellIndex) => row[cellIndex] || ""))
        index += 1
      }
      blocks.push({ type: "table", headers: headerCells, alignments, rows })
      continue
    }

    const unordered = line.match(/^\s*[-*+]\s+(.+)$/)
    if (unordered) {
      flushParagraph()
      const items: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*[-*+]\s+(.+)$/)
        if (!item) {
          break
        }
        items.push(item[1].trim())
        index += 1
      }
      blocks.push({ type: "ul", items })
      continue
    }

    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/)
    if (ordered) {
      flushParagraph()
      const items: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*\d+[.)]\s+(.+)$/)
        if (!item) {
          break
        }
        items.push(item[1].trim())
        index += 1
      }
      blocks.push({ type: "ol", items })
      continue
    }

    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      flushParagraph()
      const quoteLines: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*>\s?(.*)$/)
        if (!item) {
          break
        }
        quoteLines.push(item[1])
        index += 1
      }
      blocks.push({ type: "quote", lines: quoteLines })
      continue
    }

    paragraph.push(line)
    index += 1
  }

  flushParagraph()
  return blocks
}

function renderMarkdownBlock(block: MarkdownBlock, index: number) {
  switch (block.type) {
    case "heading": {
      const className = cn("font-semibold leading-snug", block.level <= 2 ? "text-base" : "text-sm")
      if (block.level === 1) {
        return <h1 key={index} className={className}>{renderInlineMarkdown(block.text, `h-${index}`)}</h1>
      }
      if (block.level === 2) {
        return <h2 key={index} className={className}>{renderInlineMarkdown(block.text, `h-${index}`)}</h2>
      }
      return <h3 key={index} className={className}>{renderInlineMarkdown(block.text, `h-${index}`)}</h3>
    }
    case "quote":
      return (
        <blockquote key={index} className="border-l-2 border-muted-foreground/30 pl-3 text-muted-foreground">
          {block.lines.map((line, lineIndex) => (
            <div key={lineIndex}>{renderInlineMarkdown(line, `q-${index}-${lineIndex}`)}</div>
          ))}
        </blockquote>
      )
    case "ul":
      return (
        <ul key={index} className="list-disc space-y-1 pl-5">
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInlineMarkdown(item, `ul-${index}-${itemIndex}`)}</li>
          ))}
        </ul>
      )
    case "ol":
      return (
        <ol key={index} className="list-decimal space-y-1 pl-5">
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInlineMarkdown(item, `ol-${index}-${itemIndex}`)}</li>
          ))}
        </ol>
      )
    case "code":
      return <MarkdownCodeBlock key={index} language={block.language} code={block.text} />
    case "table":
      return (
        <div key={index} className="max-w-full overflow-x-auto rounded-md border">
          <table className="min-w-full border-collapse text-sm">
            <thead className="bg-muted/50">
              <tr>
                {block.headers.map((header, cellIndex) => (
                  <th key={cellIndex} className={cn("border-b px-3 py-2 font-medium", markdownTableAlignmentClass(block.alignments[cellIndex]))}>
                    {renderInlineMarkdown(header, `th-${index}-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b last:border-b-0 hover:bg-muted/30">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className={cn("px-3 py-2 align-top", markdownTableAlignmentClass(block.alignments[cellIndex]))}>
                      {renderInlineMarkdown(cell, `td-${index}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "hr":
      return <hr key={index} className="border-border" />
    default:
      return (
        <p key={index}>
          {block.text.split("\n").map((line, lineIndex) => (
            <span key={lineIndex}>
              {lineIndex > 0 && <br />}
              {renderInlineMarkdown(line, `p-${index}-${lineIndex}`)}
            </span>
          ))}
        </p>
      )
  }
}

function MarkdownCodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      const textarea = document.createElement("textarea")
      textarea.value = code
      textarea.setAttribute("readonly", "")
      textarea.style.position = "fixed"
      textarea.style.opacity = "0"
      document.body.appendChild(textarea)
      textarea.select()
      const succeeded = document.execCommand("copy")
      textarea.remove()
      if (succeeded) {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }
    }
  }

  return (
    <div className="overflow-hidden rounded-md border bg-muted/50">
      <div className="flex min-h-8 items-center justify-between border-b px-3 py-1">
        <span className="text-[11px] uppercase text-muted-foreground">{language}</span>
        <button
          type="button"
          className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => void copyCode()}
          title={copied ? "Copied" : "Copy code"}
          aria-label={copied ? "Copied" : "Copy code"}
        >
          {copied ? <Check size={14} /> : <Clipboard size={14} />}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function parseMarkdownTableRow(line: string) {
  if (!line.includes("|")) {
    return null
  }
  let source = line.trim()
  if (source.startsWith("|")) {
    source = source.slice(1)
  }
  if (source.endsWith("|") && !source.endsWith("\\|")) {
    source = source.slice(0, -1)
  }
  const cells: string[] = []
  let cell = ""
  let escaped = false
  for (const character of source) {
    if (escaped) {
      cell += character
      escaped = false
      continue
    }
    if (character === "\\") {
      escaped = true
      continue
    }
    if (character === "|") {
      cells.push(cell.trim())
      cell = ""
      continue
    }
    cell += character
  }
  if (escaped) {
    cell += "\\"
  }
  cells.push(cell.trim())
  return cells.length > 1 ? cells : null
}

function markdownTableSeparator(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
}

function markdownTableAlignment(cell: string): "left" | "center" | "right" {
  const value = cell.trim()
  if (value.startsWith(":") && value.endsWith(":")) {
    return "center"
  }
  return value.endsWith(":") ? "right" : "left"
}

function markdownTableAlignmentClass(alignment?: "left" | "center" | "right") {
  return alignment === "center" ? "text-center" : alignment === "right" ? "text-right" : "text-left"
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  return renderLinksAndEmphasis(text, keyPrefix)
}

function renderCodeAndEmphasis(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const codePattern = /`([^`]+)`/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = codePattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderEmphasis(text.slice(lastIndex, match.index), `${keyPrefix}-${nodes.length}`))
    }
    nodes.push(
      <code key={`${keyPrefix}-code-${match.index}`} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
        {match[1]}
      </code>
    )
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    nodes.push(...renderEmphasis(text.slice(lastIndex), `${keyPrefix}-${nodes.length}`))
  }
  return nodes
}

function renderLinksAndEmphasis(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const linkPattern = /\[([^\]]+)]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = linkPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderCodeAndEmphasis(text.slice(lastIndex, match.index), `${keyPrefix}-${nodes.length}`))
    }
    const href = safeMarkdownHref(match[2])
    const localLink = href && !isExternalHref(href) && !href.startsWith("#")
    nodes.push(
      href ? (
        <a key={`${keyPrefix}-link-${match.index}`} href={localLink ? undefined : href} target={isExternalHref(href) ? "_blank" : undefined} rel={isExternalHref(href) ? "noreferrer" : undefined} className="font-medium text-primary underline underline-offset-2" onClick={localLink ? (event) => { event.preventDefault(); window.dispatchEvent(new CustomEvent("advanced-chat:open-local-markdown-link", { detail: href })) } : undefined}>
          {renderCodeAndEmphasis(match[1], `${keyPrefix}-link-label-${match.index}`)}
        </a>
      ) : (
        <span key={`${keyPrefix}-link-${match.index}`}>{renderCodeAndEmphasis(match[1], `${keyPrefix}-link-label-${match.index}`)}</span>
      )
    )
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    nodes.push(...renderCodeAndEmphasis(text.slice(lastIndex), `${keyPrefix}-${nodes.length}`))
  }
  return nodes
}

function normalizeWorkspacePath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "")
}

function resolveMarkdownWorkspacePath(root: string, href: string) {
  if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return ""
  let clean = ""
  try { clean = decodeURIComponent(href.split("#")[0].split("?")[0]).trim() } catch { return "" }
  if (!clean || clean.startsWith("//")) return ""
  const normalizedRoot = normalizeWorkspacePath(root)
  const rawCandidate = clean.startsWith("/") ? clean : `${normalizedRoot}/${clean}`
  const segments: string[] = []
  const rootSegmentCount = normalizedRoot.split("/").filter(Boolean).length
  for (const segment of rawCandidate.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      if (segments.length <= rootSegmentCount) return ""
      segments.pop()
    } else {
      segments.push(segment)
    }
  }
  const candidate = `${rawCandidate.startsWith("/") ? "/" : ""}${segments.join("/")}`
  return candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}/`) ? candidate : ""
}

function renderEmphasis(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const emphasisPattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|~~[^~]+~~)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = emphasisPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const value = match[0]
    const inner = value.replace(/^(\*\*|__|\*|_|~~)|(\*\*|__|\*|_|~~)$/g, "")
    if (value.startsWith("**") || value.startsWith("__")) {
      nodes.push(<strong key={`${keyPrefix}-strong-${match.index}`}>{inner}</strong>)
    } else if (value.startsWith("~~")) {
      nodes.push(<del key={`${keyPrefix}-del-${match.index}`}>{inner}</del>)
    } else {
      nodes.push(<em key={`${keyPrefix}-em-${match.index}`}>{inner}</em>)
    }
    lastIndex = match.index + value.length
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

function safeMarkdownHref(value: string) {
  const href = value.trim()
  if (!href || href.startsWith("//")) return ""
  if (/^(https?:|mailto:)/i.test(href) || href.startsWith("/") || href.startsWith("#")) return href
  return /^[a-z][a-z0-9+.-]*:/i.test(href) ? "" : href
}

function isExternalHref(href: string) {
  return /^(https?:|mailto:)/i.test(href)
}

function readRecentAgentIDs() {
  try {
    const value = JSON.parse(localStorage.getItem(recentAgentStoreKey) || "[]")
    return Array.isArray(value)
      ? value.filter((agentID): agentID is string => typeof agentID === "string" && Boolean(agentID)).slice(0, 5)
      : []
  } catch {
    return []
  }
}

function readSessionGroupMode(): SessionGroupMode {
  if (typeof window === "undefined") {
    return "workspace"
  }
  const value = localStorage.getItem(sessionGroupModeStorageKey)
  if (value === "workspace" || value === "list") {
    return value
  }
  // "time" was the old second option; a single ordered list is its closest
  // replacement now that grouping is about workspaces.
  return value === "time" ? "list" : "workspace"
}

function readSessionSortMode(): SessionSortMode {
  if (typeof window === "undefined") {
    return "recent"
  }
  return localStorage.getItem(sessionSortModeStorageKey) === "manual" ? "manual" : "recent"
}

function readSessionArchiveFilter(): SessionArchiveFilter {
  if (typeof window === "undefined") {
    return "hide"
  }
  const value = localStorage.getItem(sessionArchiveFilterStorageKey)
  return value === "all" || value === "only" ? value : "hide"
}

async function responseErrorMessage(response: Response) {
  const text = await response.text().catch(() => "")
  try {
    const payload = text ? JSON.parse(text) : null
    if (typeof payload?.error === "string" && payload.error) {
      return payload.error
    }
    if (typeof payload?.message === "string" && payload.message) {
      return payload.message
    }
  } catch {
    // Fall through to plain text / status.
  }
  return text || `HTTP ${response.status}`
}

async function saveAdvancedSessionSnapshot(session: ChatSession): Promise<ChatSession | null> {
  const safeSession = normalizeRuntimeSession(session)
  if (isRunActive(safeSession.latest_run)) {
    return null
  }
  const isStudio = safeSession.run_mode === "agent_group"
  const isChat = safeSession.run_mode === "chat"
  const res = await api.put(`/user/advanced-chat/sessions/${encodeURIComponent(safeSession.id)}`, {
    id: safeSession.id,
    title: safeSession.title,
    run_mode: safeSession.run_mode,
    agent_id: isStudio ? "" : safeSession.agent_id || defaultAgentID,
    agent_group_id: isStudio ? safeSession.agent_group_id || "" : "",
    skill_ids: safeSession.skill_ids,
    mcp_server_ids: safeSession.mcp_server_ids,
		knowledge_base_ids: safeSession.knowledge_base_ids,
    connector_device_id: safeSession.cloud_sandbox_id ? "" : safeSession.connector_device_id || "",
    connector_workspace_path: safeSession.cloud_sandbox_id ? "" : safeSession.connector_workspace_path || "",
    workspace_id: safeSession.workspace_id || "",
    cloud_sandbox_id: isChat ? "" : safeSession.cloud_sandbox_id || "",
    connector_auto_approve: safeSession.connector_auto_approve,
    connector_windows_shell: safeSession.connector_windows_shell || "cmd",
    connector_approval_mode: connectorApprovalModeFor(safeSession),
    connector_command_prefixes: safeSession.connector_command_prefixes,
    model_name: isStudio ? "" : safeSession.model_name || "",
    user_channel_id: safeSession.user_channel_id || 0,
    max_tokens: safeSession.max_tokens || 0,
    temperature: safeSession.temperature ?? null,
    reasoning_effort: safeSession.reasoning_effort || "",
    auto_compress_context: safeSession.auto_compress_context,
    disabled_tool_groups: safeSession.disabled_tool_groups || [],
    messages: safeSession.messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      content_parts: message.content_parts || [],
      tool_calls: message.tool_calls || [],
      records: message.records || [],
    })),
  })
  return normalizeSession(res.data)
}

function advancedMessagePayload(messages: ChatMessage[]) {
  return messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.role === "user" ? contextContentFromBlocks(message.content, composerBlocksFromMessage(message)) : message.content,
    display_content: message.content,
    content_parts: message.content_parts || [],
    tool_calls: message.tool_calls || [],
    records: message.records || [],
  }))
}

function composerBlocksFromMessage(message: ChatMessage) {
  return message.composer_blocks || (message.records || []).flatMap((record) => record.kind === "composer_block" ? [record.block] : [])
}

function parseSSEEvent(raw: string): ParsedSSEEvent | null {
  let type = "message"
  const dataLines: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("event:")) {
      type = line.slice(6).trim()
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (dataLines.length === 0) {
    return null
  }
  try {
    return { type, payload: JSON.parse(dataLines.join("\n")) }
  } catch {
    return null
  }
}

function streamStatusText(payload: any, copy: ChatCopy, language = "en") {
  const message = typeof payload?.message === "string" ? payload.message : ""
  const retryMatch = message.match(/^retrying:(\d+)\/(\d+)$/)
  // A retry is worth showing as itself: the run is waiting because something went
  // wrong, and "thinking" hides that from the person watching.
  if (retryMatch) {
    const attempt = Number(retryMatch[1])
    const total = Number(retryMatch[2])
    return language === "zh" ? `请求失败，正在重试（${attempt}/${total}）…`
      : language === "ja" ? `リクエスト失敗、再試行中（${attempt}/${total}）…`
      : `Request failed, retrying (${attempt}/${total})…`
  }
  if (message === "retrying") {
    return copy.streamThinking
  }
  if (["stream_started", "loading_tools", "assistant_started", "model_round"].includes(message)) {
    return copy.streamThinking
  }
  return message ? copy.streamThinking : ""
}

function normalizeAdvancedChatSettings(value: unknown): AdvancedChatSettings {
  const item = isRecord(value) ? value : {}
  const builtin = Array.isArray(item.builtin_mcp_servers) ? item.builtin_mcp_servers.map(normalizeMCPServer) : []
  const custom = Array.isArray(item.custom_mcp_servers) ? item.custom_mcp_servers.map(normalizeMCPServer) : []
  return {
    attachment_max_mb: Number(item.attachment_max_mb || defaultAdvancedChatSettings.attachment_max_mb),
    attachment_allowed_types: Array.isArray(item.attachment_allowed_types)
      ? item.attachment_allowed_types.filter((value): value is string => typeof value === "string")
      : defaultAdvancedChatSettings.attachment_allowed_types,
    file_storage_enabled: item.file_storage_enabled !== false,
    file_storage_auto_save_images_enabled: item.file_storage_auto_save_images_enabled !== false,
    file_storage_auto_save_videos_enabled: item.file_storage_auto_save_videos_enabled !== false,
    mcp_servers: Array.isArray(item.mcp_servers) ? item.mcp_servers.map(normalizeMCPServer) : mergeMCPServers(builtin, custom),
    builtin_mcp_servers: builtin,
    custom_mcp_servers: custom,
    assistant_mode_enabled: item.assistant_mode_enabled !== false,
    assistant_mcp_tools_enabled: item.assistant_mcp_tools_enabled !== false,
    assistant_connector_list_files_enabled: item.assistant_connector_list_files_enabled !== false,
    assistant_connector_read_file_enabled: item.assistant_connector_read_file_enabled !== false,
    assistant_connector_write_file_enabled: item.assistant_connector_write_file_enabled !== false,
    assistant_connector_replace_text_enabled: item.assistant_connector_replace_text_enabled !== false,
    assistant_connector_run_command_enabled: item.assistant_connector_run_command_enabled !== false,
    assistant_connector_web_search_enabled: item.assistant_connector_web_search_enabled !== false,
    connector_approval_agent_id: stringFromUnknown(item.connector_approval_agent_id) || "",
  }
}

function normalizeMCPServer(value: unknown): MCPServer {
  const item = isRecord(value) ? value : {}
  return {
    id: typeof item.id === "string" && item.id ? item.id : createID(),
    name: typeof item.name === "string" ? item.name : "",
    type: typeof item.type === "string" ? item.type : "http",
    url: typeof item.url === "string" ? item.url : "",
    command: typeof item.command === "string" ? item.command : "",
    args: Array.isArray(item.args) ? item.args.filter((value): value is string => typeof value === "string") : [],
    env: isStringRecord(item.env) ? item.env : {},
    cwd: typeof item.cwd === "string" ? item.cwd : "",
    enabled: item.enabled !== false,
    request_mode: typeof item.request_mode === "string" ? item.request_mode : "frontend",
  }
}

function mcpServerSummary(server: MCPServer) {
  if (server.type === "connector") {
    return [server.command, ...(Array.isArray(server.args) ? server.args : [])].filter(Boolean).join(" ")
  }
  return server.url || ""
}

function normalizeConnectorType(value: unknown): ConnectorTypeInfo | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  const label = isRecord(value.label) ? value.label : {}
  return {
    id,
    label: { zh: stringFromUnknown(label.zh) || id, en: stringFromUnknown(label.en) || id },
    auto_connect: value.auto_connect === true,
    creatable: value.creatable === true,
    capabilities: stringArrayFromUnknown(value.capabilities),
  }
}

function normalizeConnectorDevice(value: unknown): ConnectorDevice | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  return {
    id,
    name: stringFromUnknown(value.name) || "Local device",
    remark: stringFromUnknown(value.remark) || undefined,
    hostname: stringFromUnknown(value.hostname) || undefined,
    os: stringFromUnknown(value.os) || undefined,
    arch: stringFromUnknown(value.arch) || undefined,
    version: stringFromUnknown(value.version) || undefined,
    kind: stringFromUnknown(value.kind),
    desktop_instance_id: stringFromUnknown(value.desktop_instance_id) || undefined,
    status: stringFromUnknown(value.status) || "offline",
    online: value.online === true,
    last_seen_at: stringFromUnknown(value.last_seen_at) || undefined,
  }
}

function normalizeConnectorApprovalTask(value: unknown): ConnectorApprovalTask | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  let payload: Record<string, unknown> = {}
  if (isRecord(value.payload)) {
    payload = value.payload
  } else if (typeof value.payload === "string") {
    try {
      const parsed: unknown = JSON.parse(value.payload)
      if (isRecord(parsed)) payload = parsed
    } catch {
      // Keep malformed connector payloads displayable without hiding approval.
    }
  }
  return {
    id,
    device_id: stringFromUnknown(value.device_id) || "",
    device_name: stringFromUnknown(value.device_name) || "",
    run_id: stringFromUnknown(value.run_id) || "",
    action: stringFromUnknown(value.action) || "",
    workspace_path: stringFromUnknown(value.workspace_path) || "",
    payload,
    created_at: stringFromUnknown(value.created_at) || new Date().toISOString(),
  }
}

function normalizeWorkspaceDirectories(value: unknown): WorkspaceDirectories {
  const item = isRecord(value) ? value : {}
  const directories = Array.isArray(item.directories)
    ? item.directories.flatMap((entry) => {
      if (!isRecord(entry)) {
        return []
      }
      const path = stringFromUnknown(entry.path)
      if (!path) {
        return []
      }
      const kind = stringFromUnknown(entry.kind)
      return [{ name: stringFromUnknown(entry.name) || path, path, kind: kind === "drive" ? ("drive" as const) : undefined }]
    })
    : []
  return {
    path: stringFromUnknown(item.path) || "",
    directories,
  }
}





function normalizeWorkspaceSkill(value: unknown): WorkspaceSkill | null {
  if (!isRecord(value)) {
    return null
  }
  const path = stringFromUnknown(value.path)
  if (!path) {
    return null
  }
  return {
    id: stringFromUnknown(value.id) || path,
    name: stringFromUnknown(value.name) || path,
    path,
    content: stringFromUnknown(value.content) || "",
    size: Number(value.size || 0),
    truncated: value.truncated === true,
  }
}

function validateAttachment(_file: File, _settings: AdvancedChatSettings, _copy: ChatCopy) {
  return ""
}

function mimeAllowed(type: string, allowedTypes: string[]) {
  return allowedTypes.some((allowed) => {
    const item = allowed.toLowerCase().trim()
    if (item === "*/*" || item === type) {
      return true
    }
    if (item.endsWith("/*")) {
      return type.startsWith(item.slice(0, -1))
    }
    return false
  })
}

function attachmentFileType(file: File) {
  return (file.type || mimeTypeFromName(file.name) || "application/octet-stream").toLowerCase()
}

function mimeTypeFromName(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() || ""
  switch (ext) {
    case "txt":
      return "text/plain"
    case "md":
    case "markdown":
      return "text/markdown"
    case "json":
      return "application/json"
    case "csv":
      return "text/csv"
    case "xml":
      return "application/xml"
    case "png":
      return "image/png"
    case "jpg":
    case "jpeg":
      return "image/jpeg"
    case "pdf":
      return "application/pdf"
    default:
      return ""
  }
}

function attachmentFromStoredFile(file: StoredFile, content?: StoredFileContent): ChatAttachment {
  return {
    id: createID(),
    name: file.name,
    type: file.type || "application/octet-stream",
    size: file.size,
    storage_id: file.id,
    text: content?.text || "",
    binary: content?.binary ?? !file.text_available,
    truncated: content?.truncated === true,
  }
}

function mergeAttachments(current: ChatAttachment[], next: ChatAttachment[]) {
  const existingIDs = new Set(current.map((attachment) => attachment.storage_id).filter(Boolean))
  const result = [...current]
  for (const attachment of next) {
    if (attachment.storage_id && existingIDs.has(attachment.storage_id)) {
      continue
    }
    result.push(attachment)
    if (attachment.storage_id) {
      existingIDs.add(attachment.storage_id)
    }
  }
  return result
}

function parseMessageAttachments(content: string): { text: string; attachments: ParsedMessageAttachment[] } {
  const normalized = content.replace(/\r\n/g, "\n")
  const attachmentPattern = /^\[Attachment:\s*(.*?);\s*type=([^;\]]*);\s*size=([^;\]]+)(?:;\s*file_id=([^\]]+))?\]\s*$/gm
  const attachments: ParsedMessageAttachment[] = []
  const ranges: Array<{ start: number; end: number }> = []
  let match: RegExpExecArray | null

  while ((match = attachmentPattern.exec(normalized)) !== null) {
    const headerStart = match.index
    const nextHeader = normalized.slice(attachmentPattern.lastIndex).search(/^\[Attachment:\s*/m)
    const blockEnd = nextHeader >= 0 ? attachmentPattern.lastIndex + nextHeader : normalized.length
    const body = normalized.slice(attachmentPattern.lastIndex, blockEnd).trim()
    attachments.push({
      name: match[1]?.trim() || "Attachment",
      type: match[2]?.trim() || "application/octet-stream",
      sizeLabel: match[3]?.trim() || "0 B",
      storageID: match[4]?.trim() || undefined,
      body,
      truncated: body.endsWith("...(truncated)"),
      binary: body === "(binary content omitted)" || body === "(image attached for model vision input)",
    })
    ranges.push({ start: headerStart, end: blockEnd })
    attachmentPattern.lastIndex = blockEnd
  }

  if (ranges.length === 0) {
    return { text: content, attachments: [] }
  }

  let text = ""
  let cursor = 0
  for (const range of ranges) {
    text += normalized.slice(cursor, range.start)
    cursor = range.end
  }
  text += normalized.slice(cursor)
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), attachments }
}

function chatAttachmentFromParsed(attachment: ParsedMessageAttachment): ChatAttachment {
  return {
    id: createID(),
    storage_id: attachment.storageID,
    name: attachment.name,
    type: attachment.type,
    size: bytesFromSizeLabel(attachment.sizeLabel),
    text: attachment.binary ? "" : attachment.body.replace(/\n\.\.\.\(truncated\)$/, ""),
    binary: attachment.binary,
    truncated: attachment.truncated,
  }
}

function bytesFromSizeLabel(value: string) {
  const match = value.trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i)
  if (!match) {
    return 0
  }
  const amount = Number(match[1])
  if (!Number.isFinite(amount)) {
    return 0
  }
  switch (match[2].toUpperCase()) {
    case "KB":
      return Math.round(amount * 1024)
    case "MB":
      return Math.round(amount * 1024 * 1024)
    case "GB":
      return Math.round(amount * 1024 * 1024 * 1024)
    default:
      return Math.round(amount)
  }
}

function normalizeStoredFilesResponse(value: unknown): StoredFileListResponse {
  if (Array.isArray(value)) {
    return {
      files: value.map(normalizeStoredFile).filter((file): file is StoredFile => Boolean(file)),
    }
  }
  const item = isRecord(value) ? value : {}
  return {
    files: Array.isArray(item.files) ? item.files.map(normalizeStoredFile).filter((file): file is StoredFile => Boolean(file)) : [],
  }
}

function normalizeStoredFile(value: unknown): StoredFile | null {
  const item = isRecord(value) ? value : {}
  const id = typeof item.id === "string" ? item.id : ""
  if (!id) {
    return null
  }
  return {
    id,
    name: typeof item.name === "string" ? item.name : id,
    type: typeof item.type === "string" ? item.type : "",
    size: Number(item.size || 0),
    source: typeof item.source === "string" ? item.source : "",
    text_available: item.text_available === true,
    created_at: typeof item.created_at === "string" ? item.created_at : "",
    updated_at: typeof item.updated_at === "string" ? item.updated_at : "",
  }
}

function fileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read file"))
    reader.onerror = () => reject(reader.error || new Error("Could not read file"))
    reader.readAsDataURL(file)
  })
}

function normalizeStoredFileContent(value: unknown): StoredFileContent {
  const item = isRecord(value) ? value : {}
  return {
    id: typeof item.id === "string" ? item.id : "",
    text: typeof item.text === "string" ? item.text : "",
    binary: item.binary === true,
    truncated: item.truncated === true,
  }
}

function normalizeSharedPool(value: unknown): EnterpriseSharedPool | null {
  const item = isRecord(value) ? value : {}
  const id = Number(item.id || 0)
  if (!Number.isFinite(id) || id <= 0) {
    return null
  }
  return {
    id,
    scope_type: stringFromUnknown(item.scope_type) || "",
    name: stringFromUnknown(item.name) || `Pool ${id}`,
    department_id: Number(item.department_id || 0) || undefined,
    task_id: Number(item.task_id || 0) || undefined,
  }
}

function sharedPoolLabel(pool: EnterpriseSharedPool, language: string) {
  const scope = pool.scope_type === "task" ? (language === "zh" ? "任务" : "Task") : (language === "zh" ? "部门" : "Department")
  return `${scope}: ${pool.name}`
}

function messageContentWithAttachments(content: string, attachments: ChatAttachment[]) {
  if (attachments.length === 0) {
    return content
  }
  const sections = attachments.map((attachment) => {
    const fileID = attachment.storage_id ? `; file_id=${attachment.storage_id}` : ""
    const header = `[Attachment: ${attachment.name}; type=${attachment.type}; size=${formatBytes(attachment.size)}${fileID}]`
    if (!attachment.text) {
      if (attachment.type.toLowerCase().startsWith("image/") && attachment.storage_id) {
        return `${header}\n(image attached for model vision input)`
      }
      return `${header}\n(binary content omitted)`
    }
    const suffix = attachment.truncated ? "\n...(truncated)" : ""
    return `${header}\n${attachment.text.slice(0, 20000)}${suffix}`
  })
  return [content, sections.join("\n\n")].filter(Boolean).join("\n\n")
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B"
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function normalizeSession(value: unknown): ChatSession | null {
  if (!isRecord(value)) {
    return null
  }
  const messages = Array.isArray(value.messages)
    ? value.messages.map(normalizeMessage).filter((message): message is ChatMessage => Boolean(message))
    : []
  const runMode = normalizeChatRunMode(value.run_mode)
  const agentID = stringFromUnknown(value.agent_id)
  return {
    id: typeof value.id === "string" && value.id ? value.id : createID(),
    folder_id: stringFromUnknown(value.folder_id) || undefined,
    workspace_id: stringFromUnknown(value.workspace_id) || undefined,
    title: typeof value.title === "string" ? value.title : "",
    messages,
    run_mode: runMode,
    latest_run: normalizeRun(value.latest_run),
    agent_id: runMode === "agent_group" ? undefined : agentID || defaultAgentID,
    agent_group_id: stringFromUnknown(value.agent_group_id),
    skill_ids: stringArrayFromUnknown(value.skill_ids),
    mcp_server_ids: stringArrayFromUnknown(value.mcp_server_ids),
		knowledge_base_ids: stringArrayFromUnknown(value.knowledge_base_ids),
    connector_device_id: stringFromUnknown(value.connector_device_id) || undefined,
    connector_workspace_path: stringFromUnknown(value.connector_workspace_path) || undefined,
    cloud_sandbox_id: stringFromUnknown(value.cloud_sandbox_id) || undefined,
    connector_auto_approve: value.connector_auto_approve === true,
    connector_windows_shell: value.connector_windows_shell === "pwsh" ? "pwsh" : "cmd",
    connector_approval_mode: normalizeConnectorApprovalMode(value.connector_approval_mode, value.connector_auto_approve === true),
    connector_command_prefixes: stringArrayFromUnknown(value.connector_command_prefixes),
    model_name: stringFromUnknown(value.model_name),
    user_channel_id: Number(value.user_channel_id || 0) || undefined,
    max_tokens: Number(value.max_tokens || 0) || 0,
    temperature: value.temperature === null || value.temperature === undefined ? null : Number(value.temperature),
    reasoning_effort: stringFromUnknown(value.reasoning_effort) || "",
    auto_compress_context: value.auto_compress_context !== false,
    disabled_tool_groups: normalizeDisabledToolGroups(value.disabled_tool_groups),
    archived: value.archived === true,
    sort_order: Number(value.sort_order || 0) || 0,
    created_at: typeof value.created_at === "string" ? value.created_at : new Date().toISOString(),
    updated_at: typeof value.updated_at === "string" ? value.updated_at : new Date().toISOString(),
  }
}

/**
 * Normalises one message, returning the *same* object when it already is.
 *
 * `readConversationRecords` always allocates, so the previous version rebuilt
 * every message on every call. A streaming commit runs this over the whole
 * session, which handed a fresh object to every row sixty times a second and
 * made memoisation impossible. Identity is preserved unless something actually
 * changes, and only the first pass pays for the allocation.
 */
function normalizeRuntimeMessage(message: ChatMessage): ChatMessage {
  const records = readConversationRecords(message.records)
  if (records.length) {
    // Already normalised: the filter kept every entry, so the object is final.
    return Array.isArray(message.records) && message.records.length === records.length
      ? message
      : { ...message, records }
  }
  return {
    ...message,
    records: conversationRecords(
      message.content_parts || (message.content ? [{ round: 1, content: message.content }] : []),
      message.tool_calls || [],
      message.composer_blocks || [],
    ),
  }
}

function normalizeRuntimeSession(session: ChatSession): ChatSession {
  return {
    ...session,
    messages: Array.isArray(session.messages) ? session.messages.map(normalizeRuntimeMessage) : [],
    skill_ids: Array.isArray(session.skill_ids) ? session.skill_ids.filter((id): id is string => typeof id === "string") : [],
    mcp_server_ids: Array.isArray(session.mcp_server_ids) ? session.mcp_server_ids.filter((id): id is string => typeof id === "string") : [],
		knowledge_base_ids: Array.isArray(session.knowledge_base_ids) ? session.knowledge_base_ids.filter((id): id is string => typeof id === "string") : [],
    connector_command_prefixes: Array.isArray(session.connector_command_prefixes)
      ? session.connector_command_prefixes.filter((prefix): prefix is string => typeof prefix === "string")
      : [],
    run_mode: normalizeChatRunMode(session.run_mode),
    latest_run: normalizeRunCached(session.latest_run),
  }
}

function normalizeChatRunMode(value: unknown): ChatRunMode {
  return value === "assistant" || value === "agent_group" ? value : "chat"
}

/**
 * Runs are rebuilt every time their session is normalised, and `activeRun` is a
 * prop of every message row, so an unchanged run keeping its identity is what
 * lets those rows skip a render. Keyed on the raw run object, which a text-only
 * session update carries over untouched.
 */
const normalizedRunCache = new WeakMap<object, ChatRun | undefined>()
function normalizeRunCached(value: unknown): ChatRun | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  if (normalizedRunCache.has(value)) {
    return normalizedRunCache.get(value)
  }
  const normalized = normalizeRun(value)
  normalizedRunCache.set(value, normalized)
  return normalized
}

function normalizeRun(value: unknown): ChatRun | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const id = stringFromUnknown(value.id) || ""
  const sessionID = stringFromUnknown(value.session_id) || ""
  if (!id && !sessionID) {
    return undefined
  }
  return {
    id,
    session_id: sessionID,
    assistant_message_id: stringFromUnknown(value.assistant_message_id) || "",
    mode: normalizeChatRunMode(value.mode),
    status: typeof value.status === "string" && value.status ? value.status : "queued",
    status_message: typeof value.status_message === "string" ? value.status_message : undefined,
    current_round: typeof value.current_round === "number" ? value.current_round : undefined,
    error_message: typeof value.error_message === "string" ? value.error_message : undefined,
    tool_calls: typeof value.tool_calls === "number" ? value.tool_calls : undefined,
    tool_call_details: normalizeToolCalls(value.tool_call_details),
    first_token_ms: typeof value.first_token_ms === "number" ? value.first_token_ms : undefined,
    first_token_count: typeof value.first_token_count === "number" ? value.first_token_count : undefined,
    created_at: typeof value.created_at === "string" ? value.created_at : undefined,
    updated_at: typeof value.updated_at === "string" ? value.updated_at : undefined,
    started_at: typeof value.started_at === "string" ? value.started_at : undefined,
    finished_at: typeof value.finished_at === "string" ? value.finished_at : undefined,
  }
}

function normalizeAgentWorkResponse(value: unknown): AgentWorkResponse | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const runID = stringFromUnknown(value.run_id) || ""
  if (!runID) {
    return undefined
  }
  const rawAgents = Array.isArray(value.agents) ? value.agents : []
  const rawConnectorTasks = Array.isArray(value.connector_tasks) ? value.connector_tasks : []
  return {
    run_id: runID,
    session_id: stringFromUnknown(value.session_id) || "",
    group_id: stringFromUnknown(value.group_id) || "",
    group_name: stringFromUnknown(value.group_name) || "",
    agents: rawAgents.map(normalizeAgentWorkStatus).filter((agent): agent is AgentWorkStatus => Boolean(agent)),
    connector_tasks: rawConnectorTasks.map(normalizeAgentWorkConnectorTask).filter((task): task is AgentWorkConnectorTask => Boolean(task)),
  }
}

function normalizeAgentWorkStatus(value: unknown): AgentWorkStatus | null {
  if (!isRecord(value)) {
    return null
  }
  const agentID = stringFromUnknown(value.agent_id) || ""
  const agentName = stringFromUnknown(value.agent_name) || agentID
  if (!agentID && !agentName) {
    return null
  }
  const rawMessages = Array.isArray(value.messages) ? value.messages : []
  return {
    agent_id: agentID,
    agent_name: agentName,
    agent_type: stringFromUnknown(value.agent_type) || "worker",
    group_id: stringFromUnknown(value.group_id) || "",
    group_name: stringFromUnknown(value.group_name) || "",
    status: stringFromUnknown(value.status) || "idle",
    working: value.working === true,
    updated_at: stringFromUnknown(value.updated_at) || undefined,
    messages: rawMessages.map(normalizeAgentWorkMessage).filter((message): message is AgentWorkMessage => Boolean(message)),
  }
}

function normalizeAgentWorkMessage(value: unknown): AgentWorkMessage | null {
  if (!isRecord(value)) {
    return null
  }
  const content = stringFromUnknown(value.content) || ""
  if (!content.trim()) {
    return null
  }
  return {
    role: stringFromUnknown(value.role) || "system",
    content,
    status: stringFromUnknown(value.status) || undefined,
    tool: stringFromUnknown(value.tool) || undefined,
    created_at: stringFromUnknown(value.created_at) || undefined,
  }
}

function normalizeAgentWorkConnectorTask(value: unknown): AgentWorkConnectorTask | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  return {
    id,
    device_id: stringFromUnknown(value.device_id) || "",
    device_name: stringFromUnknown(value.device_name) || "",
    action: stringFromUnknown(value.action) || "",
    status: stringFromUnknown(value.status) || "queued",
    workspace_path: stringFromUnknown(value.workspace_path) || "",
    workspace_unrestricted: value.workspace_unrestricted === true,
    payload: isRecord(value.payload) ? value.payload : {},
    result: stringFromUnknown(value.result) || undefined,
    error_message: stringFromUnknown(value.error_message) || undefined,
    created_at: stringFromUnknown(value.created_at) || new Date().toISOString(),
    updated_at: stringFromUnknown(value.updated_at) || undefined,
    started_at: stringFromUnknown(value.started_at) || undefined,
    finished_at: stringFromUnknown(value.finished_at) || undefined,
  }
}

function normalizeMessage(value: unknown): ChatMessage | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.role !== "user" && value.role !== "assistant") {
    return null
  }
  if (typeof value.content !== "string") {
    return null
  }
  const records = readConversationRecords(value.records)
  const parts = records.length ? records.flatMap((record) => record.kind === "text" ? [{ round: record.round, content: record.content }] : []) : normalizeContentParts(value.content_parts, value.content)
  const calls = records.length ? records.flatMap((record) => record.kind === "tool_call" ? [record.tool_call] : []) : normalizeToolCalls(value.tool_calls)
  return {
    id: typeof value.id === "string" && value.id ? value.id : createID(),
    user_id: value.user_id !== undefined && value.user_id !== null && value.user_id !== "" && Number.isFinite(Number(value.user_id)) ? Number(value.user_id) : undefined,
    role: value.role,
    content: value.content,
    content_parts: parts,
    records: records.length ? records : conversationRecords(parts, calls),
    created_at: typeof value.created_at === "string" ? value.created_at : new Date().toISOString(),
    updated_at: typeof value.updated_at === "string" ? value.updated_at : undefined,
    processing_duration_ms: typeof value.processing_duration_ms === "number" && Number.isFinite(value.processing_duration_ms) && value.processing_duration_ms >= 0 ? value.processing_duration_ms : undefined,
    input_tokens: tokenCountFromPayload(value.input_tokens),
    output_tokens: tokenCountFromPayload(value.output_tokens),
    cached_input_tokens: tokenCountFromPayload(value.cached_input_tokens),
    tool_calls: calls,
  }
}

function normalizeContentParts(value: unknown, fallback = ""): ChatContentPart[] {
  if (!Array.isArray(value)) {
    return fallback.trim() ? [{ round: 1, content: fallback }] : []
  }
  const parts: ChatContentPart[] = []
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      return
    }
    const content = typeof item.content === "string" ? item.content : ""
    if (!content.trim()) {
      return
    }
    const round = typeof item.round === "number" && Number.isFinite(item.round) && item.round > 0 ? item.round : index + 1
    parts.push({ round, content })
  })
  if (parts.length === 0 && fallback.trim()) {
    return [{ round: 1, content: fallback }]
  }
  return parts
}

function appendContentPart(parts: ChatContentPart[], round: number, delta: string): ChatContentPart[] {
  if (!delta.trim()) {
    return parts
  }
  const nextRound = round > 0 ? round : 1
  const next = [...parts]
  const last = next[next.length - 1]
  if (last && normalizedRound(last.round) === nextRound) {
    next[next.length - 1] = { ...last, content: last.content + delta }
    return next
  }
  next.push({ round: nextRound, content: delta })
  return next
}

function normalizeToolCalls(value: unknown): ChatToolCall[] {
  if (!Array.isArray(value)) {
    return []
  }
  const calls: ChatToolCall[] = []
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      return
    }
    const name = typeof item.name === "string" ? item.name : ""
    const tool = typeof item.tool === "string" ? item.tool : ""
    const server = typeof item.server === "string" ? item.server : ""
    if (!name && !tool) {
      return
    }
    const round = typeof item.round === "number" && Number.isFinite(item.round) && item.round > 0 ? item.round : undefined
    const id = typeof item.id === "string" && item.id ? item.id : `${round || 0}-${server}-${name || tool}-${index}`
    calls.push({
      id,
      round,
      name: name || tool,
      server,
      tool,
      status: typeof item.status === "string" && item.status ? item.status : "ok",
      arguments: isRecord(item.arguments) ? item.arguments : undefined,
      result: typeof item.result === "string" ? item.result : undefined,
    })
  })
  return calls
}

function mergeToolCalls(current: ChatToolCall[], incoming: ChatToolCall[]) {
  return mergeConversationTools(current, incoming)
}

function normalizeAgent(value: unknown): ChatAgent | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  return {
    id,
    name: typeof value.name === "string" ? value.name : "",
    prompt: typeof value.prompt === "string" ? value.prompt : "",
    default_model: typeof value.default_model === "string" ? value.default_model : "",
    user_channel_id: Number(value.user_channel_id || 0) || undefined,
    stream: value.stream === true,
		knowledge_base_ids: stringArrayFromUnknown(value.knowledge_base_ids),
    created_at: typeof value.created_at === "string" ? value.created_at : new Date().toISOString(),
    updated_at: typeof value.updated_at === "string" ? value.updated_at : new Date().toISOString(),
  }
}

function normalizeKnowledgeBases(value: unknown): ChatKnowledgeBase[] {
	const source = isRecord(value) && Array.isArray(value.knowledge_bases) ? value.knowledge_bases : []
	return source.flatMap((item): ChatKnowledgeBase[] => {
		if (!isRecord(item) || typeof item.id !== "string" || !item.id) return []
		return [{ id: item.id, name: typeof item.name === "string" ? item.name : item.id, description: typeof item.description === "string" ? item.description : "", vectorized: item.vectorized === true }]
	})
}

function normalizeSkill(value: unknown): ChatSkill | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  return {
    id,
    name: typeof value.name === "string" ? value.name : "",
    description: typeof value.description === "string" ? value.description : "",
  }
}

function normalizeChatAgentGroup(value: unknown): ChatAgentGroup | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  const agents = Array.isArray(value.agents)
    ? value.agents.map(normalizeChatAgentGroupAgent).filter((agent): agent is ChatAgentGroupAgent => Boolean(agent))
    : []
  return {
    id,
    name: stringFromUnknown(value.name) || id,
    agents,
  }
}

function normalizeChatAgentGroupAgent(value: unknown): ChatAgentGroupAgent | null {
  if (!isRecord(value)) {
    return null
  }
  const id = stringFromUnknown(value.id)
  if (!id) {
    return null
  }
  return {
    id,
    name: stringFromUnknown(value.name) || id,
    type: stringFromUnknown(value.type) || "worker",
  }
}

function agentGroupChiefCount(group: ChatAgentGroup): number {
  return group.agents.filter((agent) => agent.type === "chief").length
}

function runModeLabel(mode: ChatRunMode, copy: ChatCopy, agentGroupCopy: AgentGroupCopy) {
  if (mode === "assistant") {
    return copy.assistantMode
  }
  if (mode === "agent_group") {
    return agentGroupCopy.agentGroupMode
  }
  return copy.chatMode
}

function normalizeConnectorApprovalMode(value: unknown, legacyFullAccess = false): ConnectorApprovalMode {
  if (value === "full_access" || value === "assistant" || value === "sandbox") {
    return value
  }
  // A retired `manual`/`safe`, or a row stored before the sandbox existed, keeps
  // the sandbox bargain rather than falling back to prompting.
  return legacyFullAccess ? "full_access" : "sandbox"
}

function connectorApprovalModeFor(session?: Pick<ChatSession, "connector_approval_mode" | "connector_auto_approve">): ConnectorApprovalMode {
  return normalizeConnectorApprovalMode(session?.connector_approval_mode, session?.connector_auto_approve === true)
}

function createSession(input: { agentID?: string; modelName?: string } = {}): ChatSession {
  const now = new Date().toISOString()
  return {
    id: createID(),
    title: "",
    messages: [],
    run_mode: "assistant",
    agent_id: input.agentID || undefined,
    agent_group_id: undefined,
    skill_ids: [],
    mcp_server_ids: [],
		knowledge_base_ids: [],
    connector_device_id: undefined,
    connector_workspace_path: undefined,
    connector_auto_approve: false,
    connector_approval_mode: "sandbox",
    connector_command_prefixes: [],
    model_name: input.modelName || undefined,
    max_tokens: 0,
    temperature: null,
    reasoning_effort: "",
    auto_compress_context: true,
    disabled_tool_groups: [],
    created_at: now,
    updated_at: now,
  }
}

function createMessage(role: ChatMessage["role"], content: string, toolCalls: ChatToolCall[] = []): ChatMessage {
  return {
    id: createID(),
    role,
    content,
    content_parts: content.trim() ? [{ round: 1, content }] : [],
    created_at: new Date().toISOString(),
    tool_calls: toolCalls,
  }
}

function tokenCountFromPayload(value: unknown) {
  const count = typeof value === "number" ? value : Number(value)
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : undefined
}

function formatTokenCount(count: number) {
  return new Intl.NumberFormat().format(count)
}

/** The ledger's view of a session, as returned by the usage endpoint. */
type SessionUsageSummary = { cost: number; request_count: number; input_tokens: number; total_tokens: number }

function SessionTokenUsage({ session, run, language }: { session?: ChatSession; run?: ChatRun; language: string }) {
  const [open, setOpen] = useState(false)
  const usage = useMemo(() => {
    const messages = session?.messages || []
    // Normalised per message, because the two provider shapes can meet in one session.
    // A cached count larger than the reported input is only possible when that input
    // excluded the cache, so the rule is applied to each message on its own numbers
    // rather than to the summed totals, where a mixed history would hide it.
    return messages.reduce((total, message) => {
      const input = message.input_tokens || 0
      const cached = message.cached_input_tokens || 0
      const inclusive = cached <= input
      return {
        input: total.input + (inclusive ? input : input + cached),
        uncached: total.uncached + (inclusive ? Math.max(0, input - cached) : input),
        cached: total.cached + cached,
        output: total.output + (message.output_tokens || 0),
      }
    }, { input: 0, uncached: 0, cached: 0, output: 0 })
  }, [session?.messages])
  const runSummary = useMemo(() => {
    const messages = session?.messages || []
    const assistantMessage = run?.assistant_message_id
      ? messages.find((message) => message.id === run.assistant_message_id)
      : [...messages].reverse().find((message) => message.role === "assistant")
    const userMessageIndex = lastUserMessageIndex(messages)
    const duration = userMessageIndex >= 0 ? processingDurationForUserMessage(messages, userMessageIndex, run) : undefined
    const toolCalls = run?.tool_calls ?? run?.tool_call_details?.length ?? 0
    const rounds = run?.current_round || Math.max(1, ...(run?.tool_call_details || []).map((call) => normalizedRound(call.round)))
    const input = assistantMessage?.input_tokens || 0
    const output = assistantMessage?.output_tokens || 0
    return {
      visible: Boolean(run || assistantMessage?.input_tokens || assistantMessage?.output_tokens || duration),
      rounds,
      steps: Math.max(1, toolCalls + 1),
      duration,
      toolCalls,
      input,
      output,
      firstTokenAverage: run && Number(run.first_token_count || 0) > 0
        ? Number(run.first_token_ms || 0) / Number(run.first_token_count)
        : undefined,
    }
  }, [run, session?.messages])
  const total = usage.input + usage.output
  const uncached = usage.uncached
  const cacheRate = usage.input > 0 ? usage.cached / usage.input : 0
  const isChinese = language === "zh"
  const isJapanese = language === "ja"
  const label = (zh: string, ja: string, en: string) => isChinese ? zh : isJapanese ? ja : en
  // The price of a token only exists in the ledger, so the cost line is fetched when the
  // panel is opened. Billing is optional and answers `null` when it is not installed.
  const billed = useQuery<{ session: SessionUsageSummary | null; run: SessionUsageSummary | null }>({
    queryKey: ["advanced-chat", "session-usage", session?.id],
    queryFn: async () => (await api.get(`/user/advanced-chat/sessions/${session?.id}/usage`)).data,
    enabled: open && Boolean(session?.id),
    staleTime: 30_000,
  })
  const cost = billed.data?.session?.cost
  const lastRun = billed.data?.run?.total_tokens
  if (total <= 0 && !runSummary.visible) return null
  const title = label("本会话用量", "このセッションの使用量", "Session usage")
  const costText = typeof cost === "number" && Number.isFinite(cost)
    ? (cost === 0 ? "0" : Math.abs(cost) < 0.01 ? cost.toPrecision(3) : cost.toFixed(2))
    : undefined
  const rows = [
    { key: "model", label: label("提供方 / 模型", "提供元 / モデル", "Provider / model"), value: session?.model_name || "--" },
    { key: "hit", label: label("缓存命中", "キャッシュ命中", "Cache hit"), value: usage.input > 0 ? `${(cacheRate * 100).toFixed(1)}%` : "--" },
    { key: "uncached", label: label("未缓存输入", "未キャッシュ入力", "Uncached input"), value: `${formatTokenCount(uncached)} tok` },
    { key: "cached", label: label("缓存读取", "キャッシュ読取", "Cache read"), value: `${formatTokenCount(usage.cached)} tok` },
    { key: "output", label: label("输出", "出力", "Output"), value: `${formatTokenCount(usage.output)} tok` },
    // The ledger bills one row per run, so its newest row is the newest round.
    ...(typeof lastRun === "number" ? [{ key: "run", label: label("最近一轮", "直近の実行", "Latest round"), value: `${formatTokenCount(lastRun)} tok` }] : []),
    ...(costText ? [{ key: "cost", label: label("费用", "費用", "Cost"), value: costText }] : []),
  ]
  const runRows = runSummary.visible ? [
    { key: "rounds", label: label("轮数 / 步数", "ラウンド / ステップ", "Rounds / steps"), value: isChinese ? `${runSummary.rounds}轮 · ${runSummary.steps}步` : `${runSummary.rounds} rounds · ${runSummary.steps} steps` },
    { key: "duration", label: label("耗时", "所要時間", "Duration"), value: runSummary.duration === undefined ? "--" : formatMetricDuration(runSummary.duration) },
    { key: "tools", label: label("工具调用", "ツール呼び出し", "Tool calls"), value: runSummary.toolCalls > 0 ? (isChinese ? `${runSummary.toolCalls}次` : `${runSummary.toolCalls}`) : "--" },
    { key: "ttft", label: label("首 token 平均", "初回トークン平均", "First token avg"), value: runSummary.firstTokenAverage === undefined ? "--" : formatMetricDuration(runSummary.firstTokenAverage) },
    { key: "io", label: label("最近输入 / 输出", "直近の入力 / 出力", "Latest in / out"), value: `${formatCompactTokenCount(runSummary.input)} / ${formatCompactTokenCount(runSummary.output)} tok` },
  ] : []
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="hidden whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline"
          aria-label={`${title}: ${formatTokenCount(total)} tok`}
        >
          {formatTokenCount(total)} tok
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-72 p-0 text-xs">
        <div className="flex items-center justify-between gap-3 border-b px-3 py-2">
          <span className="inline-flex items-center gap-1.5 font-medium"><Coins size={14} />{title}</span>
          <span className="tabular-nums text-muted-foreground">{formatTokenCount(total)} tok</span>
        </div>
        <dl className="grid gap-1.5 px-3 py-2">
          {rows.map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="truncate text-right tabular-nums">{row.value}</dd>
            </div>
          ))}
        </dl>
        {runRows.length > 0 && (
          <div className="border-t px-3 py-2">
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">{label("运行统计", "実行統計", "Run statistics")}</div>
            <dl className="grid gap-1.5">
              {runRows.map((row) => (
                <div key={row.key} className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="truncate text-right tabular-nums">{row.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function formatMetricDuration(durationMS: number) {
  if (!Number.isFinite(durationMS) || durationMS < 0) {
    return "--"
  }
  return `${(durationMS / 1000).toFixed(1)}s`
}

function formatCompactTokenCount(count: number) {
  if (!Number.isFinite(count) || count <= 0) {
    return "0"
  }
  if (count >= 1000) {
    return `${(count / 1000).toFixed(count >= 10000 ? 1 : 2).replace(/\.0+$|(?<=\.\d)0+$/, "")}K`
  }
  return String(Math.floor(count))
}

function createID() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function titleFromMessage(content: string, copy: ChatCopy) {
  const title = content.replace(/\s+/g, " ").trim()
  return title ? title.slice(0, 28) : copy.untitledSession
}

function isRunActive(run?: ChatRun) {
  return isRunActiveStatus(run?.status)
}

function isRunActiveStatus(status?: string) {
  return status === "queued" || status === "running"
}

function runStatusText(run: ChatRun, copy: ChatCopy) {
  if (run.status === "queued") {
    return copy.streamThinking
  }
  const text = streamStatusText({ message: run.status_message || "assistant_started", round: run.current_round }, copy)
  return text || copy.streamThinking
}

function agentWorkStatusText(status: string, copy: AgentGroupCopy) {
  switch (status) {
    case "queued":
      return copy.statusQueued
    case "running":
      return copy.statusRunning
    case "completed":
      return copy.statusCompleted
    case "failed":
    case "error":
      return copy.statusFailed
    case "cancelled":
      return copy.statusCancelled
    case "approval_required":
    case "pending_approval":
      return copy.statusApproval
    case "idle":
    case "":
      return copy.idle
    default:
      return status
  }
}

function agentWorkRoleLabel(role: string, copy: AgentGroupCopy) {
  switch (role) {
    case "user":
      return copy.roleUser
    case "assistant":
      return copy.roleAssistant
    case "tool":
      return copy.roleTool
    case "system":
      return copy.roleSystem
    default:
      return role || copy.roleSystem
  }
}

function formatAgentWorkTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleString()
}


function messageDisplayContent(message: ChatMessage, run: ChatRun | undefined, copy: ChatCopy) {
  if (message.content.trim()) {
    return message.content
  }
  if (run && isRunActive(run) && run.assistant_message_id === message.id) {
    return runStatusText(run, copy)
  }
  if (run?.status === "failed" && run.assistant_message_id === message.id) {
    return run.error_message || copy.sendFailed
  }
  if (message.role === "assistant" && (message.tool_calls || []).length > 0) {
    return ""
  }
  if (message.role === "assistant") {
    // "Thinking" belongs to a turn that is still in flight. Once its run is
    // over, an assistant message with nothing in it has to say what it is: an
    // empty reply, or a turn that was stopped. Answering "正在思考…" here is how
    // a finished turn — a run the page never streamed, a cancelled run, a model
    // that answered with nothing — sat there pretending to think forever.
    if (!run || run.assistant_message_id !== message.id) {
      return ""
    }
    return run.status === "cancelled" ? copy.stopped : copy.emptyResponse
  }
  return message.content
}

function messageContentParts(message: ChatMessage, run: ChatRun | undefined, copy: ChatCopy) {
  const parts = normalizeContentParts(message.content_parts, "")
  if (!message.content.trim() && parts.length === 0 && (message.tool_calls || []).length > 0 && run?.status !== "failed") return []
  const content = messageDisplayContent(message, run, copy)
  if (parts.length === 0) {
    return content.trim() ? [{ round: 1, content }] : []
  }
  const partsText = parts.map((part) => part.content).join("")
  if (partsText === content || partsText.startsWith(content)) {
    return parts
  }
  if (content.startsWith(partsText)) {
    const suffix = content.slice(partsText.length)
    const lastIndex = parts.length - 1
    return lastIndex < 0
      ? [{ round: 1, content }]
      : parts.map((part, index) => index === lastIndex ? { ...part, content: part.content + suffix } : part)
  }
  // Older or partially persisted content_parts can disagree with content.
  // Prefer the longer complete representation so the renderer never silently
  // drops a message tail because one database field was stale.
  return [{ round: 1, content: preferCompleteText(partsText, content) }]
}

function preferCompleteText(streamed: string, reported: string) {
  if (!streamed) return reported
  if (!reported) return streamed
  if (reported.startsWith(streamed)) return reported
  if (streamed.startsWith(reported)) return streamed
  return streamed.length >= reported.length ? streamed : reported
}

type MessageRoundBlock =
  | { kind: "text"; id: string; parts: ChatContentPart[] }
  | { kind: "operations"; id: string; operations: ConversationOperation[]; toolCalls: ChatToolCall[] }

function messageRoundBlocks(records: ConversationRecord[]): MessageRoundBlock[] {
  const blocks: MessageRoundBlock[] = []
  for (const record of records) {
    const previous = blocks.at(-1)
    if (record.kind === "text") {
      if (previous?.kind === "text") previous.parts.push({ round: record.round, content: record.content })
      else blocks.push({ kind: "text", id: record.id, parts: [{ round: record.round, content: record.content }] })
    } else if (record.kind === "operation") {
      if (previous?.kind === "operations") previous.operations.push(record.operation)
      else blocks.push({ kind: "operations", id: record.id, operations: [record.operation], toolCalls: [] })
    } else if (record.kind === "tool_call") {
      const projected = toolCallToOperation(record.tool_call)
      if (previous?.kind === "operations") {
        previous.operations.push(projected)
        previous.toolCalls.push(record.tool_call)
      } else {
        blocks.push({ kind: "operations", id: record.id, operations: [projected], toolCalls: [record.tool_call] })
      }
    }
  }
  return blocks
}

function normalizedRound(round?: number) {
  return typeof round === "number" && Number.isFinite(round) && round > 0 ? round : 1
}

function processingDurationForUserMessage(messages: ChatMessage[], messageIndex: number, run?: ChatRun) {
  const message = messages[messageIndex]
  if (!message || message.role !== "user") {
    return undefined
  }
  const backendRunDuration = backendRunDurationForUserMessage(messages, messageIndex, run)
  if (backendRunDuration !== undefined) {
    return backendRunDuration
  }
  if (typeof message.processing_duration_ms === "number" && Number.isFinite(message.processing_duration_ms)) {
    return Math.max(0, message.processing_duration_ms)
  }
  const startedAt = Date.parse(message.created_at)
  if (!Number.isFinite(startedAt)) {
    return undefined
  }
  let finishedAt = 0
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const candidate = messages[index]
    if (candidate.role === "user") {
      break
    }
    if (candidate.role === "assistant") {
      const timestamp = Date.parse(candidate.updated_at || candidate.created_at)
      if (Number.isFinite(timestamp)) {
        finishedAt = Math.max(finishedAt, timestamp)
      }
    }
  }
  return finishedAt > 0 ? Math.max(0, finishedAt - startedAt) : undefined
}

// 运行结束后以后端上报的 started_at/finished_at 为准，覆盖前端本地计时。
function backendRunDurationForUserMessage(messages: ChatMessage[], messageIndex: number, run?: ChatRun) {
  if (!run || isRunActiveStatus(run.status) || !run.assistant_message_id || !run.started_at || !run.finished_at) {
    return undefined
  }
  const assistantIndex = messages.findIndex((message) => message.id === run.assistant_message_id)
  if (assistantIndex <= messageIndex) {
    return undefined
  }
  for (let index = messageIndex + 1; index < assistantIndex; index += 1) {
    if (messages[index].role === "user") {
      return undefined
    }
  }
  const startedAt = Date.parse(run.started_at)
  const finishedAt = Date.parse(run.finished_at)
  if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt)) {
    return undefined
  }
  return Math.max(0, finishedAt - startedAt)
}

function lastUserMessageIndex(messages: ChatMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") {
      return index
    }
  }
  return -1
}

function liveProcessingDurationMs(message: ChatMessage, nowMs: number) {
  const startedAt = Date.parse(message.created_at)
  if (!Number.isFinite(startedAt)) {
    return 0
  }
  return Math.max(0, nowMs - startedAt)
}

function formatProcessingDuration(durationMs: number) {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  return `已处理${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`
}

function greetingForHour(language: string, hour = new Date().getHours()) {
  if (language === "zh") {
    if (hour >= 5 && hour < 9) return "早上好"
    if (hour < 12) return "上午好"
    if (hour < 14) return "中午好"
    if (hour < 18) return "下午好"
    if (hour < 20) return "傍晚好"
    return "晚上好"
  }
  if (hour >= 5 && hour < 12) return "Good morning"
  if (hour < 18) return "Good afternoon"
  return "Good evening"
}

function welcomeSuggestionsFor(language: string, seed: string) {
  const chinese = language === "zh"
  const options: Array<[string, string]> = chinese ? [
    ["查看项目", "查看当前项目的结构，并说明各个主要目录的职责。"],
    ["了解当前目录", "列出当前工作目录中的重要文件，并给出开始阅读的建议。"],
    ["排查测试失败", "运行相关测试，定位失败原因并提出修复方案。"],
    ["实现一个功能", "请先分析现有代码结构，然后帮我实现一个新功能。"],
    ["审查改动", "审查当前工作区的改动，找出潜在缺陷和遗漏的测试。"],
    ["整理任务", "根据当前项目状态，整理一份按优先级排序的待办事项。"],
    ["查找 Bug", "检查当前项目中可能导致运行错误或边界问题的代码。"],
    ["解释代码", "解释当前项目的核心执行流程和关键模块。"],
    ["补充单元测试", "为最近的功能改动设计并补充覆盖关键路径的单元测试。"],
    ["优化性能", "分析当前实现的性能瓶颈，并给出可执行的优化建议。"],
    ["修复构建", "运行构建并修复出现的编译、类型或打包错误。"],
    ["比较分支", "比较当前分支与主分支的差异，并总结需要关注的改动。"],
    ["准备提交", "检查工作区改动，建议合适的提交拆分和提交信息。"],
    ["查看时事", "查看今天值得关注的国内外时事，并简要总结。"],
    ["总结新闻", "汇总今天科技领域的重要新闻和趋势。"],
    ["研究技术", "调研一个与当前项目相关的技术方案，并比较取舍。"],
    ["撰写文档", "为当前功能撰写清晰的使用文档和示例。"],
    ["起草方案", "针对一个新需求，起草实施方案、风险和验收标准。"],
    ["评估风险", "识别当前改动可能带来的兼容性、安全性和发布风险。"],
    ["设计 API", "为一个新能力设计简洁一致的 API 接口和数据结构。"],
    ["规划重构", "分析可以重构的模块，并给出渐进式重构计划。"],
    ["生成 README", "为当前项目生成或完善 README，包括启动和开发说明。"],
    ["搜索最佳实践", "查找当前技术栈的最佳实践，并结合项目给出建议。"],
    ["更新依赖", "检查项目依赖的可更新项、兼容性风险和升级顺序。"],
    ["分析日志", "分析最近的错误日志，归纳根因和下一步排查路径。"],
    ["处理数据库问题", "检查数据库相关实现，分析潜在的并发、迁移或查询问题。"],
    ["设计数据模型", "为一个新业务场景设计数据模型、关系和索引。"],
    ["准备发布说明", "根据当前改动起草面向用户的发布说明。"],
    ["翻译文本", "帮我把一段产品或技术文本翻译得自然准确。"],
    ["起草邮件", "帮我起草一封清晰、专业的工作邮件。"],
    ["制定学习计划", "根据一个技术目标制定循序渐进的学习计划。"],
    ["头脑风暴", "围绕一个产品或技术问题，提供多个可行方向。"],
    ["设计页面", "根据业务目标设计一个清晰、高效的页面信息架构。"],
    ["检查安全性", "检查当前实现中常见的认证、输入和数据安全风险。"],
    ["整理会议纪要", "把零散的会议记录整理为结论、行动项和负责人。"],
    ["制定排期", "把一个需求拆分为可交付任务，并估算实施顺序。"],
  ] : [
    ["Explore this project", "Inspect the current project structure and explain the responsibility of each major directory."],
    ["Review this folder", "List the important files in the current working directory and suggest where to start reading."],
    ["Investigate test failures", "Run the relevant tests, identify the failure, and propose a fix."],
    ["Build a feature", "Analyze the existing code structure, then help me implement a new feature."],
    ["Review changes", "Review the current workspace changes for defects and missing tests."],
    ["Organize tasks", "Create a prioritized task list based on the current project state."],
    ["Find bugs", "Inspect the project for likely runtime errors and edge cases."],
    ["Explain the code", "Explain the core execution flow and the important modules in this project."],
    ["Add unit tests", "Design and add unit tests that cover the important paths of recent changes."],
    ["Improve performance", "Analyze the implementation for performance bottlenecks and propose actionable improvements."],
    ["Fix the build", "Run the build and fix compilation, type, or packaging errors."],
    ["Compare branches", "Compare the current branch with the main branch and summarize notable changes."],
    ["Prepare a commit", "Review workspace changes and suggest sensible commit splits and messages."],
    ["Check current events", "Summarize notable current events from today."],
    ["Summarize news", "Summarize important technology news and trends from today."],
    ["Research a technology", "Research a technical approach relevant to this project and compare tradeoffs."],
    ["Write documentation", "Write clear usage documentation and examples for the current feature."],
    ["Draft a proposal", "Draft an implementation proposal for a new requirement, including risks and acceptance criteria."],
    ["Assess risks", "Identify compatibility, security, and release risks in the current changes."],
    ["Design an API", "Design a concise, consistent API and data model for a new capability."],
    ["Plan a refactor", "Identify modules worth refactoring and propose an incremental plan."],
    ["Improve the README", "Create or improve the README with setup and development instructions."],
    ["Find best practices", "Find best practices for this stack and adapt them to the current project."],
    ["Update dependencies", "Review available dependency updates, compatibility risks, and upgrade order."],
    ["Analyze logs", "Analyze recent error logs and identify root causes and next investigation steps."],
    ["Check database code", "Review database code for concurrency, migration, and query issues."],
    ["Design a data model", "Design a data model, relations, and indexes for a new business scenario."],
    ["Prepare release notes", "Draft user-facing release notes based on the current changes."],
    ["Translate text", "Help translate product or technical text naturally and accurately."],
    ["Draft an email", "Draft a clear, professional work email."],
    ["Make a study plan", "Create a gradual study plan for a technical goal."],
    ["Brainstorm ideas", "Generate several feasible directions for a product or technical problem."],
    ["Design a page", "Design a clear, efficient information architecture for a page."],
    ["Check security", "Review the implementation for common authentication, input, and data security risks."],
    ["Organize meeting notes", "Turn rough meeting notes into decisions, action items, and owners."],
    ["Make a schedule", "Break a requirement into deliverable tasks and estimate their implementation order."],
  ]
  const shuffled = [...options]
  let value = 2166136261
  for (const character of seed) {
    value = Math.imul(value ^ character.charCodeAt(0), 16777619)
  }
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    value = Math.imul(value ^ (value >>> 13), 1274126177)
    const target = Math.abs(value) % (index + 1)
    const current = shuffled[index]
    shuffled[index] = shuffled[target]
    shuffled[target] = current
  }
  return shuffled.slice(0, 6).map(([title, prompt]) => ({ title, prompt }))
}

function upsertSession(current: ChatSession[], next: ChatSession) {
  const safeNext = normalizeRuntimeSession(next)
  const index = current.findIndex((session) => session.id === safeNext.id)
  if (index < 0) {
    return [safeNext, ...current.map(normalizeRuntimeSession)]
  }
  const updated = current.map(normalizeRuntimeSession)
  updated[index] = safeNext
  return updated
}

function sessionShallowEqual(a: ChatSession, b: ChatSession): boolean {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.title !== b.title ||
    a.updated_at !== b.updated_at ||
    a.messages.length !== b.messages.length ||
    a.latest_run?.id !== b.latest_run?.id ||
    a.latest_run?.status !== b.latest_run?.status ||
    a.latest_run?.updated_at !== b.latest_run?.updated_at ||
    a.archived !== b.archived ||
    a.workspace_id !== b.workspace_id ||
    a.model_name !== b.model_name
  ) {
    return false
  }
  const lastA = a.messages[a.messages.length - 1]
  const lastB = b.messages[b.messages.length - 1]
  if (lastA?.id !== lastB?.id || lastA?.content !== lastB?.content || (lastA?.tool_calls?.length || 0) !== (lastB?.tool_calls?.length || 0)) {
    return false
  }
  return true
}

function mergeServerSessions(current: ChatSession[], serverSessions: ChatSession[], activeSessionID = "") {
  const currentByID = new Map(current.map((s) => [s.id, s]))
  const safeServerSessions = serverSessions.map((incoming) => {
    const existing = currentByID.get(incoming.id)
    if (existing && sessionShallowEqual(existing, incoming)) {
      return existing
    }
    return normalizeRuntimeSession(incoming)
  })
  const serverIDs = new Set(safeServerSessions.map((session) => session.id))
  const localDrafts = current.filter((session) =>
    !serverIDs.has(session.id) && (session.messages.length === 0 || session.id === activeSessionID || isRunActive(session.latest_run))
  )
  const merged = [...localDrafts, ...safeServerSessions]
  if (merged.length === current.length && merged.every((item, idx) => item === current[idx])) {
    return current
  }
  return merged
}

function sessionIDFromAdvancedChatPath(pathname: string) {
  const match = pathname.match(/^\/chat\/session\/([^/]+)$/)
  if (!match) {
    return ""
  }
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function uniqueModels(catalog: UpstreamChannelCatalog[]) {
  return Array.from(new Set(catalog.flatMap((channel) => channel.models))).sort()
}

function normalizeCatalogItem(value: unknown): UpstreamChannelCatalog {
  const item = isRecord(value) ? value : {}
  return {
    id: Number(item.id || 0),
    name: typeof item.name === "string" ? item.name : "",
    models: Array.isArray(item.models) ? item.models.filter((model): model is string => typeof model === "string") : [],
  }
}

function mergeMCPServers(...groups: MCPServer[][]) {
  const servers: MCPServer[] = []
  const seen = new Set<string>()
  for (const server of groups.flat()) {
    if (!server.id || seen.has(server.id)) {
      continue
    }
    seen.add(server.id)
    servers.push(server)
  }
  return servers
}

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)))
}

function stringArrayFromUnknown(value: unknown) {
  return Array.isArray(value) ? uniqueStrings(value.map(stringFromUnknown).filter((item): item is string => Boolean(item))) : []
}

function commandPrefixesFromText(value: string) {
  return uniqueStrings(value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean))
}

function stringFromUnknown(value: unknown) {
  if (typeof value === "string") {
    return value
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

function formatToolArguments(value?: Record<string, unknown>) {
  if (!value || Object.keys(value).length === 0) {
    return "{}"
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}


interface ReplacementEntry {
  path: string
  oldText: string
  newText: string
}

interface DiffLine {
  type: "context" | "remove" | "add"
  text: string
}

function replacementEntriesFromArguments(value?: Record<string, unknown>): ReplacementEntry[] {
  if (!value) {
    return []
  }
  const defaultPath = stringArgument(value, "path")
  const rawReplacements = Array.isArray(value.replacements) ? value.replacements : []
  const entries = rawReplacements
    .filter(isRecord)
    .map((item) => ({
      path: stringArgument(item, "path") || defaultPath,
      oldText: stringArgument(item, "old_text"),
      newText: stringArgument(item, "new_text"),
    }))
    .filter((item) => item.oldText || item.newText)
  if (entries.length > 0) {
    return entries
  }
  const oldText = stringArgument(value, "old_text")
  const newText = stringArgument(value, "new_text")
  return oldText || newText ? [{ path: defaultPath, oldText, newText }] : []
}

function taskChangeSummaryFromToolCalls(toolCalls: ChatToolCall[]): TaskChangeSummary {
  const changes = new Map<string, TaskFileChange>()
  for (const toolCall of toolCalls) {
    if (toolCall.status === "error" || toolCall.status === "invalid_arguments" || toolCall.status === "cancelled") {
      continue
    }
    for (const entry of taskChangeEntriesFromToolCall(toolCall)) {
      const path = entry.path.trim()
      if (!path) {
        continue
      }
      const diff = lineDiff(entry.oldText, entry.newText)
      const additions = diff.filter((line) => line.type === "add").length
      const deletions = diff.filter((line) => line.type === "remove").length
      const existing = changes.get(path) || { path, additions: 0, deletions: 0, entries: [] }
      existing.additions += additions
      existing.deletions += deletions
      existing.entries.push({ ...entry, path })
      changes.set(path, existing)
    }
  }
  const files = Array.from(changes.values())
  return {
    files,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  }
}

function taskChangeEntriesFromToolCall(toolCall: ChatToolCall): ReplacementEntry[] {
  const argumentsValue = toolCall.arguments
  const kind = builtinToolKind(toolCall)
  if (kind === "write") {
    const path = stringArgument(argumentsValue, "path")
    return path ? [{
      path,
      oldText: stringArgument(argumentsValue, "preview_old_content"),
      newText: stringArgument(argumentsValue, "content"),
    }] : []
  }
  if (kind === "replace") {
    return replacementEntriesFromArguments(argumentsValue)
  }
  const action = `${toolCall.name} ${toolCall.tool || ""}`.toLowerCase()
  if (!action.includes("commit_delta")) {
    return []
  }
  const mutations = Array.isArray(argumentsValue?.mutations) ? argumentsValue.mutations : []
  return mutations.flatMap((mutation) => taskChangeEntryFromMutation(mutation))
}

function taskChangeEntryFromMutation(value: unknown): ReplacementEntry[] {
  if (!isRecord(value)) {
    return []
  }
  const action = stringFromUnknown(value.action)?.toLowerCase() || ""
  const path = stringFromUnknown(value.path) || ""
  if (!path) {
    return []
  }
  if (action === "write_file") {
    return [{
      path,
      oldText: stringFromUnknown(value.preview_old_content) || "",
      newText: stringFromUnknown(value.content) || "",
    }]
  }
  if (action === "replace_text") {
    return [{
      path,
      oldText: stringFromUnknown(value.old_text) || "",
      newText: stringFromUnknown(value.new_text) || "",
    }]
  }
  return []
}

function diffHunks(oldText: string, newText: string, contextLines: number): DiffLine[][] {
  const lines = lineDiff(oldText, newText)
  const changed = lines
    .map((line, index) => (line.type === "context" ? -1 : index))
    .filter((index) => index >= 0)
  if (changed.length === 0) {
    return [lines.slice(0, Math.max(1, contextLines * 2 + 1))]
  }

  const ranges: Array<[number, number]> = []
  for (const index of changed) {
    const start = Math.max(0, index - contextLines)
    const end = Math.min(lines.length, index + contextLines + 1)
    const last = ranges[ranges.length - 1]
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end)
    } else {
      ranges.push([start, end])
    }
  }
  return ranges.map(([start, end]) => lines.slice(start, end))
}

function lineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = splitDiffLines(oldText)
  const newLines = splitDiffLines(newText)
  if (oldLines.length * newLines.length > 40000) {
    return [
      ...oldLines.map((text) => ({ type: "remove" as const, text })),
      ...newLines.map((text) => ({ type: "add" as const, text })),
    ]
  }

  const dp = Array.from({ length: oldLines.length + 1 }, () => Array(newLines.length + 1).fill(0) as number[])
  for (let oldIndex = oldLines.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newLines.length - 1; newIndex >= 0; newIndex -= 1) {
      dp[oldIndex][newIndex] = oldLines[oldIndex] === newLines[newIndex]
        ? dp[oldIndex + 1][newIndex + 1] + 1
        : Math.max(dp[oldIndex + 1][newIndex], dp[oldIndex][newIndex + 1])
    }
  }

  const result: DiffLine[] = []
  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < oldLines.length && newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      result.push({ type: "context", text: oldLines[oldIndex] })
      oldIndex += 1
      newIndex += 1
    } else if (dp[oldIndex + 1][newIndex] >= dp[oldIndex][newIndex + 1]) {
      result.push({ type: "remove", text: oldLines[oldIndex] })
      oldIndex += 1
    } else {
      result.push({ type: "add", text: newLines[newIndex] })
      newIndex += 1
    }
  }
  while (oldIndex < oldLines.length) {
    result.push({ type: "remove", text: oldLines[oldIndex] })
    oldIndex += 1
  }
  while (newIndex < newLines.length) {
    result.push({ type: "add", text: newLines[newIndex] })
    newIndex += 1
  }
  return result
}

function splitDiffLines(value: string) {
  return value.replace(/\r\n/g, "\n").split("\n")
}

function toolLabel(toolCall: ChatToolCall) {
  return `${toolCall.server ? `${toolCall.server}: ` : ""}${toolCall.tool || toolCall.name}`
}

function findConnectorApprovalTask(toolCall: ChatToolCall, tasks: ConnectorApprovalTask[]) {
  if (!["approval_required", "running"].includes(toolCall.status) || tasks.length === 0) {
    return undefined
  }
  return tasks.find((task) => connectorApprovalTaskMatchesToolCall(toolCall, task))
}

function connectorApprovalTaskMatchesToolCall(toolCall: ChatToolCall, task: ConnectorApprovalTask) {
  if (task.id === stringArgument(toolCall.arguments, "connector_task_id")) {
    return true
  }
  if (stringArgument(task.payload, "preview_tool_call_id") === toolCall.id) {
    return true
  }
  const action = connectorActionForToolCall(toolCall)
  if (!action || task.action !== action) {
    return false
  }
  if (action === "run_command") {
    return stringArgument(task.payload, "command") === stringArgument(toolCall.arguments, "command")
  }
  return stringArgument(task.payload, "path") === stringArgument(toolCall.arguments, "path")
}

function connectorApprovalTaskTitle(task: ConnectorApprovalTask) {
  const action = task.action || "connector action"
  if (task.action === "run_command") return action
  const target =
    stringArgument(task.payload, "path") ||
    stringArgument(task.payload, "command") ||
    stringArgument(task.payload, "url") ||
    stringArgument(task.payload, "query")
  return target ? `${action}: ${target}` : action
}

function connectorApprovalTaskSubtitle(task: ConnectorApprovalTask) {
  const command = stringArgument(task.payload, "command")
  const parts = [task.device_name, task.workspace_path, command].filter(Boolean)
  return parts.length > 0 ? parts.join("\n") : task.id
}

/**
 * The escalation an approval task asks for, when it asks for one.
 *
 * The record is written by the connector, never read from the tool arguments, so
 * this is the same value the executor will honour once the user approves.
 */
function connectorApprovalEscalation(task: ConnectorApprovalTask): { reason: string } | undefined {
  const value = task.payload["sandbox_escalation"]
  if (!isRecord(value)) return undefined
  return { reason: stringFromUnknown(value.reason) }
}

function connectorActionForToolCall(toolCall: ChatToolCall) {
  if (toolCall.tool) {
    return toolCall.tool
  }
  switch (builtinToolKind(toolCall)) {
    case "list":
      return "list_files"
    case "read":
      return "read_file"
    case "write":
      return "write_file"
    case "replace":
      return "replace_text"
    case "command":
      return "run_command"
    case "search":
      return "web_search"
    case "fetch":
      return "web_fetch"
    default:
      return ""
  }
}

function builtinToolKind(toolCall: ChatToolCall) {
  return toolActivityKind(toolCall)
}

function builtinToolTitle(
  kind: "list" | "read" | "write" | "replace" | "command" | "search" | "fetch",
  path: string,
  command: string,
  copy: ChatCopy,
  writeModifiesExisting: boolean
) {
  const target = kind === "command" || kind === "search" || kind === "fetch" ? command || "." : path || "."
  const template = kind === "list"
    ? copy.toolActionListFiles
    : kind === "read"
      ? copy.toolActionReadFile
      : kind === "command"
        ? copy.toolActionRunCommand
        : kind === "search"
          ? copy.toolActionWebSearch
          : kind === "fetch"
            ? copy.toolActionWebFetch
          : kind === "write"
            ? writeModifiesExisting ? copy.toolActionEditFile : copy.toolActionWriteFile
            : copy.toolActionEditFile
  return template.replace("{target}", target)
}

function stringArgument(value: Record<string, unknown> | undefined, key: string) {
  const item = value?.[key]
  if (typeof item === "string") {
    return item
  }
  if (typeof item === "number" || typeof item === "boolean") {
    return String(item)
  }
  return ""
}

function booleanArgument(value: Record<string, unknown> | undefined, key: string) {
  return value?.[key] === true
}

function toolStatusClassName(status: string) {
  switch (status) {
    case "ok":
      return "bg-primary/10 text-primary"
    case "running":
    case "approval_required":
      return "bg-secondary text-secondary-foreground"
    case "missing":
    case "invalid_arguments":
    case "error":
    default:
      return "bg-destructive/10 text-destructive"
  }
}

function toolStatusLabel(status: string, copy: ChatCopy) {
  switch (status) {
    case "ok":
      return copy.toolStatusOk
    case "running":
      return copy.toolStatusRunning
    case "approval_required":
      return copy.toolStatusApprovalRequired
    case "missing":
      return copy.toolStatusMissing
    case "invalid_arguments":
      return copy.toolStatusInvalidArguments
    default:
      return copy.toolStatusError
  }
}

function apiErrorMessage(err: unknown, fallback: string) {
  if (isRecord(err)) {
    const response = err.response
    if (isRecord(response)) {
      const data = response.data
      if (isRecord(data) && typeof data.error === "string" && data.error) {
        return data.error
      }
    }
  }
  return err instanceof Error && err.message ? err.message : fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) {
    return false
  }
  return Object.values(value).every((item) => typeof item === "string")
}

const chatCopyKeys = {
  title: "chat.title",
  sessions: "chat.sessions",
  openSessions: "chat.openSessions",
  closeSessions: "chat.closeSessions",
  newSession: "chat.newSession",
  untitledSession: "chat.untitledSession",
  messageCount: "chat.messageCount",
  deleteSession: "chat.deleteSession",
  customTitle: "chat.customTitle",
  customTitlePrompt: "chat.customTitlePrompt",
  regenerateTitle: "chat.regenerateTitle",
  regeneratingTitle: "chat.regeneratingTitle",
  regenerateTitleFailed: "chat.regenerateTitleFailed",
  config: "chat.config",
  advancedConfig: "chat.advancedConfig",
  apiKey: "chat.apiKey",
  channel: "chat.channel",
  endpoint: "chat.endpoint",
  agent: "chat.agent",
  noAgentSelected: "chat.noAgentSelected",
  selectAgent: "chat.selectAgent",
  noAgents: "chat.noAgents",
  manageAgents: "chat.manageAgents",
  newAgent: "chat.newAgent",
  editAgent: "chat.editAgent",
  deleteAgent: "chat.deleteAgent",
  agentName: "chat.agentName",
  defaultAgentName: "chat.defaultAgentName",
  agentPrompt: "chat.agentPrompt",
  agentPromptPlaceholder: "chat.agentPromptPlaceholder",
  agentDefaultModel: "chat.agentDefaultModel",
  saveAgent: "chat.saveAgent",
  agentSaved: "chat.agentSaved",
  agentCreated: "chat.agentCreated",
  agentDeleted: "chat.agentDeleted",
  agentNameRequired: "chat.agentNameRequired",
  agentSelectRequired: "chat.agentSelectRequired",
  agentDefaultModelRequired: "chat.agentDefaultModelRequired",
  agentSaveFailed: "chat.agentSaveFailed",
  agentCreateFailed: "chat.agentCreateFailed",
  agentDeleteFailed: "chat.agentDeleteFailed",
  basicSettings: "chat.basicSettings",
  advancedModelSettings: "chat.advancedModelSettings",
  maxTokens: "chat.maxTokens",
  maxTokensPlaceholder: "chat.maxTokensPlaceholder",
  temperature: "chat.temperature",
  reasoningEffort: "chat.reasoningEffort",
  reasoningDefault: "chat.reasoningDefault",
  reasoningMinimal: "chat.reasoningMinimal",
  reasoningLow: "chat.reasoningLow",
  reasoningMedium: "chat.reasoningMedium",
  reasoningHigh: "chat.reasoningHigh",
  reasoningMax: "chat.reasoningMax",
  reasoningCustom: "chat.reasoningCustom",
  reasoningCustomPrompt: "chat.reasoningCustomPrompt",
  reasoningCustomPlaceholder: "chat.reasoningCustomPlaceholder",
  autoCompressContext: "chat.autoCompressContext",
  autoCompressContextHint: "chat.autoCompressContextHint",
  addedAgent: "chat.addedAgent",
  noAgentAdded: "chat.noAgentAdded",
  setAgent: "chat.setAgent",
  replaceAgent: "chat.replaceAgent",
  skills: "chat.skills",
  selectSkills: "chat.selectSkills",
  noSkills: "chat.noSkills",
  addedSkills: "chat.addedSkills",
  noSkillsAdded: "chat.noSkillsAdded",
  manageSkills: "chat.manageSkills",
  mcpServers: "chat.mcpServers",
  noMCPServers: "chat.noMCPServers",
  addedMCPServers: "chat.addedMCPServers",
  noMCPServersAdded: "chat.noMCPServersAdded",
  selectMCPServer: "chat.selectMCPServer",
  manageMCP: "chat.manageMCP",
  fromSkill: "chat.fromSkill",
  devices: "chat.devices",
  connectedDevices: "chat.connectedDevices",
  sessionDevice: "chat.sessionDevice",
  manageDevices: "chat.manageDevices",
  cloudSandbox: "chat.cloudSandbox",
  manageCloudSandboxes: "chat.manageCloudSandboxes",
  selectCloudSandbox: "chat.selectCloudSandbox",
  noCloudSandboxes: "chat.noCloudSandboxes",
  useCloudSandbox: "chat.useCloudSandbox",
  cloudSandboxHint: "chat.cloudSandboxHint",
  connectorApprovalTitle: "chat.connectorApprovalTitle",
  connectorApprovalDescription: "chat.connectorApprovalDescription",
  connectorApprovalFailed: "chat.connectorApprovalFailed",
  escalationApprovalHint: "chat.escalationApprovalHint",
  escalationReasonLabel: "chat.escalationReasonLabel",
  approveConnectorTask: "chat.approveConnectorTask",
  rejectConnectorTask: "chat.rejectConnectorTask",
  connectorAutoApprove: "chat.connectorAutoApprove",
  connectorCommandPrefixes: "chat.connectorCommandPrefixes",
  connectorCommandPrefixesPlaceholder: "chat.connectorCommandPrefixesPlaceholder",
  connectorCommandPrefixesHint: "chat.connectorCommandPrefixesHint",
  localDevice: "chat.localDevice",
  noDeviceSelected: "chat.noDeviceSelected",
  selectDevice: "chat.selectDevice",
  noDevices: "chat.noDevices",
  selectWorkspace: "chat.selectWorkspace",
  workspacePath: "chat.workspacePath",
  workspacePathPlaceholder: "chat.workspacePathPlaceholder",
  unrestrictedWorkspace: "chat.unrestrictedWorkspace",
  workspaceSkills: "chat.workspaceSkills",
  refreshWorkspaceSkills: "chat.refreshWorkspaceSkills",
  refreshingWorkspaceSkills: "chat.refreshingWorkspaceSkills",
  noWorkspaceSkills: "chat.noWorkspaceSkills",
  workspaceSkillsRefreshFailed: "chat.workspaceSkillsRefreshFailed",
  truncated: "chat.truncated",
  noWorkspaces: "chat.noWorkspaces",
  setDevice: "chat.setDevice",
  deviceOnline: "chat.deviceOnline",
  deviceOffline: "chat.deviceOffline",
  add: "chat.add",
  remove: "chat.remove",
  sessionModel: "chat.sessionModel",
  done: "chat.done",
  chatCompletions: "chat.chatCompletions",
  responsesAPI: "chat.responsesAPI",
  claudeMessages: "chat.claudeMessages",
  geminiGenerate: "chat.geminiGenerate",
  selectKey: "chat.selectKey",
  selectChannel: "chat.selectChannel",
  noKeys: "chat.noKeys",
  noChannels: "chat.noChannels",
  selectModel: "chat.selectModel",
  conversation: "chat.conversation",
  noMessages: "chat.noMessages",
  chatMode: "chat.chatMode",
  assistantMode: "chat.assistantMode",
  assistantModeDisabled: "chat.assistantModeDisabled",
  assistantMCPToolsDisabled: "chat.assistantMCPToolsDisabled",
  assistantWorkspaceToolsDisabled: "chat.assistantWorkspaceToolsDisabled",
  promptPlaceholder: "chat.promptPlaceholder",
  assistantPromptPlaceholder: "chat.assistantPromptPlaceholder",
  attachmentMessageTitle: "chat.attachmentMessageTitle",
  addAttachment: "chat.addAttachment",
  removeAttachment: "chat.removeAttachment",
  attachmentLimit: "chat.attachmentLimit",
  attachmentTooLarge: "chat.attachmentTooLarge",
  attachmentTypeBlocked: "chat.attachmentTypeBlocked",
  send: "chat.send",
  sending: "chat.sending",
  runAssistant: "chat.runAssistant",
  runningAssistant: "chat.runningAssistant",
  editMessage: "chat.editMessage",
  deleteMessage: "chat.deleteMessage",
  copyMessage: "chat.copyMessage",
  messageCopied: "chat.messageCopied",
  copyFailed: "chat.copyFailed",
  saveMessage: "chat.saveMessage",
  cancelEdit: "chat.cancelEdit",
  keyRequired: "chat.keyRequired",
  channelRequired: "chat.channelRequired",
  modelRequired: "chat.modelRequired",
  sendFailed: "chat.sendFailed",
  emptyResponse: "chat.emptyResponse",
  stopped: "chat.stopped",
  stop: "chat.stop",
  stopTask: "chat.stopTask",
  taskStarting: "chat.taskStarting",
  stopFailed: "chat.stopFailed",
  streamStarted: "chat.streamStarted",
  streamLoadingTools: "chat.streamLoadingTools",
  assistantStarted: "chat.assistantStarted",
  streamModelRound: "chat.streamModelRound",
  streamRetrying: "chat.streamRetrying",
  streamThinking: "chat.streamThinking",
  usedTools: "chat.usedTools",
  toolRound: "chat.toolRound",
  toolArguments: "chat.toolArguments",
  toolResult: "chat.toolResult",
  toolWriteContent: "chat.toolWriteContent",
  toolReplaceOld: "chat.toolReplaceOld",
  toolReplaceNew: "chat.toolReplaceNew",
  toolActionListFiles: "chat.toolActionListFiles",
  toolActionReadFile: "chat.toolActionReadFile",
  toolActionRunCommand: "chat.toolActionRunCommand",
  toolActionWebSearch: "chat.toolActionWebSearch",
  toolActionWebFetch: "chat.toolActionWebFetch",
  toolActionWriteFile: "chat.toolActionWriteFile",
  toolActionEditFile: "chat.toolActionEditFile",
  jumpToLatest: "chat.jumpToLatest",
  taskPlan: "chat.taskPlan",
  taskPlanToggle: "chat.taskPlanToggle",
  taskStatusPending: "chat.taskStatusPending",
  taskStatusInProgress: "chat.taskStatusInProgress",
  taskStatusCompleted: "chat.taskStatusCompleted",
  taskStatusSkipped: "chat.taskStatusSkipped",
  askUserTitle: "chat.askUserTitle",
  askUserConfirm: "chat.askUserConfirm",
  askUserCustomPlaceholder: "chat.askUserCustomPlaceholder",
  toolGroupsTitle: "chat.toolGroupsTitle",
  toolGroupsHint: "chat.toolGroupsHint",
  toolGroupWorkspace: "chat.toolGroupWorkspace",
  toolGroupWorkspaceHint: "chat.toolGroupWorkspaceHint",
  toolGroupWeb: "chat.toolGroupWeb",
  toolGroupWebHint: "chat.toolGroupWebHint",
  toolGroupTasks: "chat.toolGroupTasks",
  toolGroupTasksHint: "chat.toolGroupTasksHint",
  toolGroupAskUser: "chat.toolGroupAskUser",
  toolGroupAskUserHint: "chat.toolGroupAskUserHint",
  toolGroupMemory: "chat.toolGroupMemory",
  toolGroupMemoryHint: "chat.toolGroupMemoryHint",
  expandToolCall: "chat.expandToolCall",
  toolStatusOk: "chat.toolStatusOk",
  toolStatusRunning: "chat.toolStatusRunning",
  toolStatusApprovalRequired: "chat.toolStatusApprovalRequired",
  toolStatusError: "chat.toolStatusError",
  toolStatusMissing: "chat.toolStatusMissing",
  toolStatusInvalidArguments: "chat.toolStatusInvalidArguments",
} as const satisfies Record<string, TranslationKey>

type ChatCopy = Record<keyof typeof chatCopyKeys, string>
type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

function buildChatCopy(t: Translate): ChatCopy {
  return Object.fromEntries(
    Object.entries(chatCopyKeys).map(([name, key]) => [name, t(key)])
  ) as ChatCopy
}

const zhFileAttachmentCopy = {
  selectFile: "选择文件",
  useFile: "使用",
  selected: "已选择",
  loading: "加载中",
  noFiles: "文件库暂无文件",
  manageFiles: "管理文件库",
  text: "文本",
  close: "关闭",
  uploading: "上传中",
  uploadFailed: "上传附件失败",
  selectFailed: "选择文件失败",
  storageDisabled: "管理员已关闭文件存储功能",
}

const enFileAttachmentCopy: typeof zhFileAttachmentCopy = {
  selectFile: "Select file",
  useFile: "Use",
  selected: "Selected",
  loading: "Loading",
  noFiles: "No files in storage",
  manageFiles: "Manage files",
  text: "Text",
  close: "Close",
  uploading: "Uploading",
  uploadFailed: "Failed to upload attachment",
  selectFailed: "Failed to select file",
  storageDisabled: "File storage is disabled by the administrator",
}

type AgentGroupCopy = typeof enAgentGroupCopy

const enAgentGroupCopy = {
  agentGroupMode: "Agent Studio",
  agentGroups: "Agent Studios",
  selectGroup: "Select studio",
  noGroups: "No agent studios",
  loadingGroups: "Loading studios",
  noAgents: "No agents in this studio",
  manageGroups: "Manage studios",
  noGroupSelected: "No studio selected",
  chiefCount: "{count} chief",
  runAgentGroup: "Send to studio",
  promptPlaceholder: "Tell the Chief what you want done; it will clarify and arrange concrete work for the studio",
  groupRequired: "Select a studio before sending",
  workStatus: "Work status",
  workStatusActive: "{count} working",
  noWorkStatus: "No main agent status yet",
  noWorkMessages: "No messages recorded for this agent",
  working: "Working",
  idle: "Idle",
  updatedAt: "Updated",
  roleUser: "User",
  roleAssistant: "Assistant",
  roleTool: "Tool",
  roleSystem: "System",
  statusQueued: "Queued",
  statusRunning: "Running",
  statusCompleted: "Completed",
  statusFailed: "Failed",
  statusCancelled: "Cancelled",
  statusApproval: "Approval required",
}

const zhAgentGroupCopy: AgentGroupCopy = {
  agentGroupMode: "\u5de5\u4f5c\u5ba4\u6a21\u5f0f",
  agentGroups: "\u5de5\u4f5c\u5ba4",
  selectGroup: "\u9009\u62e9\u5de5\u4f5c\u5ba4",
  noGroups: "\u6682\u65e0\u5de5\u4f5c\u5ba4",
  loadingGroups: "\u6b63\u5728\u52a0\u8f7d\u5de5\u4f5c\u5ba4",
  noAgents: "\u8be5\u5de5\u4f5c\u5ba4\u6682\u65e0\u4ee3\u7406",
  manageGroups: "\u7ba1\u7406\u5de5\u4f5c\u5ba4",
  noGroupSelected: "\u5c1a\u672a\u9009\u62e9\u5de5\u4f5c\u5ba4",
  chiefCount: "{count} \u4e2a chief",
  runAgentGroup: "\u53d1\u9001\u5230\u5de5\u4f5c\u5ba4",
  promptPlaceholder: "告诉 Chief 你希望完成什么；它会澄清需求并安排具体工作",
  groupRequired: "\u53d1\u9001\u524d\u8bf7\u5148\u9009\u62e9\u5de5\u4f5c\u5ba4",
  workStatus: "\u5de5\u4f5c\u72b6\u6001",
  workStatusActive: "{count} \u4e2a\u6b63\u5728\u5de5\u4f5c",
  noWorkStatus: "\u6682\u65e0\u4e3b\u4ee3\u7406\u5de5\u4f5c\u72b6\u6001",
  noWorkMessages: "\u8be5\u4ee3\u7406\u6682\u65e0\u6d88\u606f\u8bb0\u5f55",
  working: "\u5de5\u4f5c\u4e2d",
  idle: "\u7a7a\u95f2",
  updatedAt: "\u66f4\u65b0",
  roleUser: "\u7528\u6237",
  roleAssistant: "\u52a9\u624b",
  roleTool: "\u5de5\u5177",
  roleSystem: "\u7cfb\u7edf",
  statusQueued: "\u6392\u961f\u4e2d",
  statusRunning: "\u8fd0\u884c\u4e2d",
  statusCompleted: "\u5df2\u5b8c\u6210",
  statusFailed: "\u5931\u8d25",
  statusCancelled: "\u5df2\u53d6\u6d88",
  statusApproval: "\u7b49\u5f85\u6279\u51c6",
}

const zhConnectorApprovalModeCopy = {
  label: "连接器权限",
  sandbox: "沙箱",
  sandboxHint: "工作区内的读写和命令直接执行，不用逐条确认；工作区之外的写入会被内核拒绝。",
  fullAccess: "完全访问",
  assistant: "助手审批",
  agentRequired: "请先在个人设置中选择审批助手。",
}

const enConnectorApprovalModeCopy: typeof zhConnectorApprovalModeCopy = {
  label: "Connector access",
  sandbox: "Sandbox",
  sandboxHint: "Reads, writes and commands inside the workspace run without approval; writes outside it are refused by the kernel.",
  fullAccess: "Full access",
  assistant: "Assistant approval",
  agentRequired: "Select an approval assistant in personal settings first.",
}



const zhWorkspacePickerCopy = {
  title: "选择工作区文件夹",
  computer: "此电脑",
  up: "上一级",
  refresh: "刷新",
  loading: "正在读取文件夹",
  loadFailed: "读取文件夹失败",
  empty: "该文件夹中没有子文件夹",
  cancel: "取消",
  selectCurrent: "选择当前文件夹",
  pickFolder: "浏览本机文件夹…",
  pickingFolder: "等待文件夹窗口",
  pickFolderFailed: "打开文件夹窗口失败",
}

const enWorkspacePickerCopy: typeof zhWorkspacePickerCopy = {
  title: "Select workspace folder",
  computer: "This PC",
  up: "Up one level",
  refresh: "Refresh",
  loading: "Loading folders",
  loadFailed: "Failed to load folders",
  empty: "No subfolders in this folder",
  cancel: "Cancel",
  selectCurrent: "Select current folder",
  pickFolder: "Browse this computer…",
  pickingFolder: "Waiting for the folder window",
  pickFolderFailed: "Could not open the folder window",
}

const zhTaskChangeCopy = {
  title: "本轮修改",
  summary: "已修改 {count} 个文件",
  inProgress: "进行中",
  empty: "本轮任务没有可显示的文件修改。",
  loadingFile: "正在读取文件…",
}

const enTaskChangeCopy: typeof zhTaskChangeCopy = {
  title: "Task changes",
  summary: "{count} files changed",
  inProgress: "In progress",
  empty: "This task has no file changes to show.",
  loadingFile: "Reading file…",
}

const zhSessionSidebarCopy = {
  search: "搜索会话",
  noSessions: "没有匹配的会话",
  filters: "会话筛选与排序",
  groupMode: "分组方式",
  groupByWorkspace: "按工作区",
  groupByList: "单列表",
  sortMode: "排序方式",
  sortManual: "手动排序",
  sortRecent: "最近更新",
  archiveFilter: "筛选会话",
  archiveHide: "隐藏已归档",
  archiveAll: "全部对话（显示已归档）",
  archiveOnly: "仅显示已归档",
}

const enSessionSidebarCopy: typeof zhSessionSidebarCopy = {
  search: "Search sessions",
  noSessions: "No matching sessions",
  filters: "Filter and sort sessions",
  groupMode: "Group by",
  groupByWorkspace: "Workspace",
  groupByList: "Single list",
  sortMode: "Sort by",
  sortManual: "Manual order",
  sortRecent: "Last updated",
  archiveFilter: "Filter sessions",
  archiveHide: "Hide archived",
  archiveAll: "All conversations (with archived)",
  archiveOnly: "Archived only",
}

function VSCodeIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="#29B6F6" d="M17.8 2.4 11 8.9 7.3 6.1 3.6 8v8l3.7 1.9 3.7-2.8 6.8 6.5 3.9-1.9V4.3l-3.9-1.9Zm.6 5.1v8.9l-4.5-4.5 4.5-4.4Z" />
      <path fill="#0179CB" d="m7.3 6.1 3.7 2.8v6.2l-3.7 2.8L2 14.8V9.2l5.3-3.1Z" />
    </svg>
  )
}
