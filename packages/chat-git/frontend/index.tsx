import { useEffect, useMemo, useState } from "react"
import { DiffEditor, loader } from "@monaco-editor/react"
import * as monaco from "monaco-editor"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  Folder,
  GitBranch,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react"
import {
  api,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useI18n,
  useTheme,
  useToast,
  type DashboardContext,
} from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"
import { computeGitGraphLayout, type GitGraphRowLayout } from "./graph"

loader.config({ monaco })

interface GitDiffEntry {
  file: WorkspaceGitFile
  label: string
  diff?: string
}

const MAX_GIT_DIFF_ENTRIES = 50
const gitDiffStore = new Map<string, GitDiffEntry>()

function toHexColor(raw: string, fallback: string): string {
  const value = raw.trim()
  if (!value || typeof document === "undefined") return fallback
  const el = document.createElement("span")
  el.style.color = value
  el.style.display = "none"
  document.body.appendChild(el)
  const computed = window.getComputedStyle(el).color
  el.remove()
  const match = computed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (!match) return fallback
  const hex = (n: string) => Number(n).toString(16).padStart(2, "0")
  return `#${hex(match[1])}${hex(match[2])}${hex(match[3])}`
}

function applyGlobalMonacoTheme(isDark: boolean): string {
  const themeName = isDark ? "veloce-diff-dark" : "veloce-diff-light"
  const style = typeof document !== "undefined" ? window.getComputedStyle(document.documentElement) : null
  const bg = toHexColor(style?.getPropertyValue("--background") || "", isDark ? "#1e1e1e" : "#ffffff")
  const fg = toHexColor(style?.getPropertyValue("--foreground") || "", isDark ? "#d4d4d4" : "#1f2328")
  const muted = toHexColor(style?.getPropertyValue("--muted") || "", isDark ? "#2a2d2e" : "#f3f4f6")
  const border = toHexColor(style?.getPropertyValue("--border") || "", isDark ? "#333333" : "#e5e7eb")
  monaco.editor.defineTheme(themeName, {
    base: isDark ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      "editorGutter.background": bg,
      "editorLineHighlightBackground": `${muted}66`,
      "editorWidget.background": muted,
      "editorWidget.border": border,
    },
  })
  return themeName
}

function openDiffInEditorTab(entry: GitDiffEntry) {
  const key = `${entry.label}::${entry.file.path}`
  gitDiffStore.delete(key)
  gitDiffStore.set(key, entry)
  while (gitDiffStore.size > MAX_GIT_DIFF_ENTRIES) {
    const oldest = gitDiffStore.keys().next().value
    if (oldest === undefined) break
    gitDiffStore.delete(oldest)
  }
  const { name } = splitFilePath(entry.file.path)
  const params = new URLSearchParams({ key })
  window.dispatchEvent(
    new CustomEvent("veloce:framework-open-tab", {
      detail: {
        path: `/chat/git/diff?${params.toString()}`,
        title: `${name} (Diff)`,
      },
    }),
  )
  window.dispatchEvent(new CustomEvent("veloce:git-open-diff", { detail: { key } }))
}

function readActiveDiffKey(tabPath?: string): string {
  if (tabPath) {
    const queryIdx = tabPath.indexOf("?")
    if (queryIdx >= 0) {
      const key = new URLSearchParams(tabPath.slice(queryIdx + 1)).get("key")
      if (key) return key
    }
  }
  if (typeof window === "undefined") return ""
  try {
    const activeId = window.sessionStorage.getItem("veloce-framework-active-tab") || ""
    const rawTabs = window.sessionStorage.getItem("veloce-framework-editor-tabs")
    const tabs: Array<{ id: string; path: string }> = rawTabs ? JSON.parse(rawTabs) : []
    const activeTab = tabs.find((t) => t.id === activeId)
    const rawPath = activeTab?.path || `${window.location.pathname}${window.location.search}`
    const queryIdx = rawPath.indexOf("?")
    if (queryIdx < 0) return ""
    return new URLSearchParams(rawPath.slice(queryIdx + 1)).get("key") || ""
  } catch {
    return ""
  }
}

function GitDiffEditorPage({ tabPath }: { tabPath?: string } = {}) {
  const { language } = useI18n()
  const { resolvedTheme } = useTheme()
  const zh = language === "zh"
  const [diffKey, setDiffKey] = useState<string>(() => readActiveDiffKey(tabPath))

  useEffect(() => {
    const next = readActiveDiffKey(tabPath)
    if (next) setDiffKey((cur) => (cur === next ? cur : next))
  }, [tabPath])

  const entry = diffKey ? gitDiffStore.get(diffKey) : undefined
  const diffContents = useMemo(
    () => (entry?.diff ? parseUnifiedDiff(entry.diff, entry.file.path) : null),
    [entry],
  )

  if (!entry) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        {zh ? "请在源代码管理中选择一个更改的文件查看差异" : "Select a changed file in Source Control to inspect its diff"}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-background px-3 text-xs select-none">
        <span className="truncate font-mono text-foreground/90" title={entry.file.path}>
          {entry.file.path}
        </span>
        <span className="shrink-0 truncate text-muted-foreground">
          {entry.label}
          {entry.file.status ? ` · ${entry.file.status}` : ""}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {diffContents ? (
          <DiffEditor
            height="100%"
            original={diffContents.original}
            modified={diffContents.modified}
            language={diffContents.language}
            theme={applyGlobalMonacoTheme(resolvedTheme === "dark")}
            beforeMount={() => {
              applyGlobalMonacoTheme(resolvedTheme === "dark")
            }}
            onMount={() => {
              monaco.editor.setTheme(applyGlobalMonacoTheme(resolvedTheme === "dark"))
            }}
            options={{
              readOnly: true,
              originalEditable: false,
              renderSideBySide: true,
              minimap: { enabled: false },
              wordWrap: "off",
              automaticLayout: true,
              renderOverviewRuler: false,
              renderIndicators: true,
              diffCodeLens: false,
              fontSize: 13,
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
            {entry.file.status.includes("?")
              ? zh
                ? "未跟踪文件，暂无 Git 差异"
                : "Untracked file; no Git diff yet."
              : zh
                ? "该文件暂无文本差异"
                : "No text diff is available for this comparison."}
          </div>
        )}
      </div>
    </div>
  )
}

interface WorkspaceGitFile {
  path: string
  status: string
  staged_status?: string
  worktree_status?: string
  staged?: boolean
  unstaged?: boolean
  additions: number
  deletions: number
  diff?: string
  staged_diff?: string
}

interface WorkspaceGitCommit {
  hash: string
  short_hash: string
  parents: string[]
  subject: string
  author: string
  date: string
  refs: string[]
  is_head: boolean
  is_outgoing: boolean
}

interface WorkspaceGitStatus {
  current_branch: string
  compare_branch?: string
  branches: string[]
  ahead: number
  behind: number
  changed_files: number
  additions: number
  deletions: number
  clean: boolean
  files: WorkspaceGitFile[]
  commits: WorkspaceGitCommit[]
}

interface ConnectorTaskStatus {
  id: string
  status: string
  result?: string
  error_message?: string
}

type GitActionName =
  | "commit"
  | "commit_push"
  | "push"
  | "pull"
  | "fetch"
  | "checkout"
  | "create_branch"
  | "stash"
  | "stash_pop"
  | "rollback"
  | "stage"
  | "unstage"
  | "discard"

type SidebarTab = { id: string; type: string; label: string }
type SidebarTabSlotProps = ChatSlotData & {
  activeTab?: string
  tabs?: SidebarTab[]
  onCreateTab?: (type: string, label: string) => Promise<string> | void
}

function splitFilePath(fullPath: string): { name: string; dir: string } {
  const normalized = fullPath.replace(/\\/g, "/")
  const idx = normalized.lastIndexOf("/")
  if (idx < 0) return { name: normalized, dir: "" }
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) }
}

function statusLetter(raw: string): { letter: string; cls: string } {
  const code = raw.trim()
  if (code === "??" || code === "U") return { letter: "U", cls: "text-emerald-500" }
  if (code.includes("A")) return { letter: "A", cls: "text-emerald-500" }
  if (code.includes("D")) return { letter: "D", cls: "text-rose-500" }
  if (code.includes("R")) return { letter: "R", cls: "text-sky-500" }
  return { letter: "M", cls: "text-amber-500" }
}

function groupFilesByDir(files: WorkspaceGitFile[]): Array<{ dir: string; files: WorkspaceGitFile[] }> {
  const map = new Map<string, WorkspaceGitFile[]>()
  for (const file of files) {
    const { dir } = splitFilePath(file.path)
    const bucket = map.get(dir)
    if (bucket) bucket.push(file)
    else map.set(dir, [file])
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dir, items]) => ({ dir, files: items }))
}

function GitPanel(props: Record<string, unknown>) {
  const data = props as ChatSlotData
  const currentSession = data.session
  const currentConnectorDeviceID = currentSession?.connector_device_id || data.device?.id || ""
  const workspacePath = currentSession?.connector_workspace_path || ""
  const approvalMode = currentSession?.connector_approval_mode || "sandbox"
  const { language } = useI18n()
  const { resolvedTheme } = useTheme()
  const { error } = useToast()
  const zh = language === "zh"
  const gitCopy = useMemo(() => zh ? zhGitWorkspaceCopy : enGitWorkspaceCopy, [zh])

  const [gitCommitMessage, setGitCommitMessage] = useState("")
  const [gitActionTaskID, setGitActionTaskID] = useState("")
  const [isGitActionSubmitting, setIsGitActionSubmitting] = useState(false)
  const [treeView, setTreeView] = useState(false)
  const [changesPaneOpen, setChangesPaneOpen] = useState(true)
  const [stagedOpen, setStagedOpen] = useState(true)
  const [unstagedOpen, setUnstagedOpen] = useState(true)
  const [graphPaneOpen, setGraphPaneOpen] = useState(true)
  const [selectedCommitHash, setSelectedCommitHash] = useState("")
  const [copiedHash, setCopiedHash] = useState("")
  const [selectedDiff, setSelectedDiff] = useState<{ file: WorkspaceGitFile; label: string; diff?: string } | null>(null)

  const diffContents = useMemo(
    () => selectedDiff?.diff ? parseUnifiedDiff(selectedDiff.diff, selectedDiff.file.path) : null,
    [selectedDiff],
  )

  const canInspectGitWorkspace = Boolean(currentConnectorDeviceID && workspacePath)

  const gitStatusQuery = useQuery<WorkspaceGitStatus>({
    queryKey: ["advanced-chat-workspace-git-status", currentConnectorDeviceID, workspacePath],
    enabled: canInspectGitWorkspace,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspace/git/status", {
        params: {
          connector_device_id: currentConnectorDeviceID,
          connector_workspace_path: workspacePath,
        },
      })
      return normalizeWorkspaceGitStatus(res.data)
    },
  })
  const { refetch: refetchGitStatus } = gitStatusQuery

  const commitFilesQuery = useQuery<WorkspaceGitFile[]>({
    queryKey: ["advanced-chat-workspace-git-commit-files", currentConnectorDeviceID, workspacePath, selectedCommitHash],
    enabled: canInspectGitWorkspace && Boolean(selectedCommitHash),
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspace/git/status", {
        params: {
          connector_device_id: currentConnectorDeviceID,
          connector_workspace_path: workspacePath,
          commit_hash: selectedCommitHash,
        },
      })
      return normalizeWorkspaceGitStatus(res.data).files
    },
  })

  const gitTaskQuery = useQuery<ConnectorTaskStatus | undefined>({
    queryKey: ["advanced-chat-workspace-git-task", gitActionTaskID],
    enabled: Boolean(gitActionTaskID),
    refetchInterval: (query) => isActiveConnectorTask(query.state.data?.status) ? 1000 : false,
    queryFn: async () => {
      const res = await api.get(`/user/advanced-chat/connector-tasks/${encodeURIComponent(gitActionTaskID)}`)
      return normalizeConnectorTaskStatus(res.data)
    },
  })

  useEffect(() => {
    if (gitTaskQuery.data?.status === "completed") void refetchGitStatus()
  }, [gitTaskQuery.data?.status, refetchGitStatus])

  const busy = isGitActionSubmitting || isActiveConnectorTask(gitTaskQuery.data?.status)

  const runGitAction = async (action: GitActionName, filePath = "") => {
    if (!currentConnectorDeviceID || busy) return
    if (action === "discard") {
      const prompt = filePath
        ? (zh ? `确定放弃对 ${filePath} 的更改吗？此操作无法撤销。` : `Discard changes in ${filePath}? This cannot be undone.`)
        : (zh ? "确定放弃所有未暂存的已跟踪文件更改吗？" : "Discard all unstaged changes to tracked files?")
      if (!window.confirm(prompt)) return
    }
    if (action === "create_branch") {
      const name = window.prompt(zh ? "输入新分支名称：" : "New branch name:")?.trim()
      if (!name) return
      filePath = name
    }
    if ((action === "commit" || action === "commit_push") && !gitCommitMessage.trim()) {
      error(gitCopy.commitMessageRequired)
      return
    }
    setIsGitActionSubmitting(true)
    try {
      const res = await api.post("/user/advanced-chat/workspace/git/action", {
        connector_device_id: currentConnectorDeviceID,
        connector_workspace_path: workspacePath,
        approval_mode: approvalMode,
        action,
        path: filePath,
        message: (action === "commit" || action === "commit_push") ? gitCommitMessage.trim() : "",
      })
      const task = normalizeConnectorTaskStatus(res.data)
      if (task.id) setGitActionTaskID(task.id)
      if (action === "commit" || action === "commit_push") setGitCommitMessage("")
      await gitStatusQuery.refetch()
    } catch (err) {
      error(apiErrorMessage(err, gitCopy.actionFailed))
    } finally {
      setIsGitActionSubmitting(false)
    }
  }

  const decideGitTask = async (approved: boolean) => {
    if (!gitActionTaskID) return
    try {
      await api.post(`/user/advanced-chat/connector-tasks/${encodeURIComponent(gitActionTaskID)}/decision`, { approved })
      await gitTaskQuery.refetch()
    } catch (err) {
      error(apiErrorMessage(err, gitCopy.actionFailed))
    }
  }

  const branch = gitStatusQuery.data?.current_branch || "main"
  const branches = gitStatusQuery.data?.branches || []
  const files = gitStatusQuery.data?.files || []
  const commits = gitStatusQuery.data?.commits || []
  const graphLayout = useMemo(() => computeGitGraphLayout(commits), [commits])
  const LANE_WIDTH = 13
  const ROW_HEIGHT = 24
  const GRAPH_PAD_X = 8
  const graphWidth = Math.max(22, GRAPH_PAD_X * 2 + Math.max(0, graphLayout.maxLanes - 1) * LANE_WIDTH)
  const laneX = (col: number) => GRAPH_PAD_X + col * LANE_WIDTH
  const stagedFiles = useMemo(() => files.filter((f) => f.staged), [files])
  const unstagedFiles = useMemo(() => files.filter((f) => f.unstaged !== false && (!f.staged || Boolean(f.worktree_status))), [files])
  const ahead = gitStatusQuery.data?.ahead || 0
  const behind = gitStatusQuery.data?.behind || 0

  const renderFileRows = (list: WorkspaceGitFile[], staged: boolean) => {
    const renderOne = (file: WorkspaceGitFile, showDir: boolean) => {
      const { name, dir } = splitFilePath(file.path)
      const badge = statusLetter(staged ? (file.staged_status || file.status) : (file.worktree_status || file.status))
      return (
        <div key={`${staged ? "staged" : "change"}-${file.path}`} className={cn("group flex items-center gap-1 rounded px-2 py-1 text-xs hover:bg-muted/60", !showDir && "pl-6")}>
          <button
            type="button"
            onClick={() => openDiffInEditorTab({
              file,
              label: staged ? (zh ? "已暂存的差异 (Index vs HEAD)" : "Staged diff (Index vs HEAD)") : (zh ? "工作区差异 (Working Tree)" : "Working tree diff"),
              diff: staged ? (file.staged_diff || file.diff) : file.diff,
            })}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title={file.path}
          >
            <FileCode2 size={13} className="shrink-0 text-sky-400" />
            <span className="truncate font-medium text-foreground">{name}</span>
            {showDir && dir && <span className="truncate text-[11px] text-muted-foreground/75">{dir}</span>}
          </button>
          {staged ? (
            <button type="button" disabled={busy} onClick={() => void runGitAction("unstage", file.path)} title={zh ? "取消暂存" : "Unstage"} className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100">
              <Minus size={12} />
            </button>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={() => void runGitAction("discard", file.path)} title={zh ? "放弃更改" : "Discard"} className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-destructive group-hover:opacity-100">
                <RotateCcw size={11} />
              </button>
              <button type="button" disabled={busy} onClick={() => void runGitAction("stage", file.path)} title={zh ? "暂存更改" : "Stage"} className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100">
                <Plus size={12} />
              </button>
            </>
          )}
          <span className={cn("w-3.5 text-center font-mono text-[11px] font-semibold", badge.cls)}>{badge.letter}</span>
        </div>
      )
    }

    if (!treeView) return list.map((file) => renderOne(file, true))
    return groupFilesByDir(list).map(({ dir, files: group }) => (
      <div key={`${staged ? "s" : "u"}-dir-${dir || "."}`}>
        {dir && (
          <div className="flex items-center gap-1.5 px-2 py-0.5 text-[11px] text-muted-foreground">
            <Folder size={12} className="shrink-0" />
            <span className="truncate">{dir}</span>
          </div>
        )}
        {group.map((file) => renderOne(file, !dir))}
      </div>
    ))
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden text-foreground">
      {/* Workspace Path & Actions */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border/70 px-2.5">
        <span className="truncate text-[11px] font-medium text-muted-foreground" title={workspacePath || data.device?.name || ""}>
          {workspacePath ? workspacePath.replace(/\\/g, "/").split("/").filter(Boolean).pop() || workspacePath : (data.device?.name || "")}
        </span>
        <div className="flex items-center gap-0.5">
          <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={!canInspectGitWorkspace || gitStatusQuery.isFetching} onClick={() => void gitStatusQuery.refetch()} title={gitCopy.refresh}>
            <RefreshCw size={13} className={gitStatusQuery.isFetching ? "animate-spin" : ""} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={!canInspectGitWorkspace || busy} title={zh ? "更多操作" : "More Actions"}>
                <MoreHorizontal size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => setTreeView((v) => !v)}>
                {treeView ? (zh ? "以列表形式查看" : "View as List") : (zh ? "以树形式查看" : "View as Tree")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void runGitAction("pull")}>{zh ? "拉取" : "Pull"}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void runGitAction("push")}>{zh ? "推送" : "Push"}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void runGitAction("fetch")}>{zh ? "抓取" : "Fetch"}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{zh ? "提交" : "Commit"}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-40">
                  <DropdownMenuItem onSelect={() => void runGitAction("commit")}>{zh ? "提交" : "Commit"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void runGitAction("commit_push")}>{zh ? "提交并推送" : "Commit & Push"}</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{zh ? "更改" : "Changes"}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44">
                  <DropdownMenuItem onSelect={() => void runGitAction("stage")}>{zh ? "暂存所有更改" : "Stage All Changes"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void runGitAction("unstage")}>{zh ? "取消暂存所有更改" : "Unstage All Changes"}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void runGitAction("discard")}>{zh ? "放弃所有更改" : "Discard All Changes"}</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{zh ? "拉取，推送" : "Pull, Push"}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-40">
                  <DropdownMenuItem onSelect={() => void runGitAction("pull")}>{zh ? "拉取" : "Pull"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void runGitAction("push")}>{zh ? "推送" : "Push"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void runGitAction("fetch")}>{zh ? "抓取" : "Fetch"}</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{zh ? "分支" : "Branch"}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-44">
                  <DropdownMenuItem onSelect={() => void runGitAction("create_branch")}>{zh ? "创建分支..." : "Create Branch..."}</DropdownMenuItem>
                  {branches.length > 0 && <DropdownMenuSeparator />}
                  {branches.map((b) => (
                    <DropdownMenuItem key={b} onSelect={() => { if (b !== branch) void runGitAction("checkout", b) }}>
                      <span className="truncate font-mono text-xs">{b}</span>
                      {b === branch && <Check size={12} className="ml-auto text-primary" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{zh ? "存储" : "Stash"}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-40">
                  <DropdownMenuItem onSelect={() => void runGitAction("stash")}>{zh ? "贮藏更改" : "Stash"}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void runGitAction("stash_pop")}>{zh ? "弹出最新贮藏" : "Pop Latest Stash"}</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void gitStatusQuery.refetch()}>{gitCopy.refresh}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {!canInspectGitWorkspace ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">{gitCopy.noWorkspace}</div>
      ) : gitStatusQuery.isLoading ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">{gitCopy.loading}</div>
      ) : gitStatusQuery.isError ? (
        <div className="p-4 text-xs text-destructive">{apiErrorMessage(gitStatusQuery.error, gitCopy.actionFailed)}</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* PANE 1: 更改 (Changes) — flex-1 when open, shrink-0 when collapsed */}
          <div className={cn("flex min-h-0 flex-col overflow-hidden", changesPaneOpen ? "flex-1" : "shrink-0")}>
            <button
              type="button"
              onClick={() => setChangesPaneOpen((v) => !v)}
              className="flex shrink-0 items-center gap-1 border-b border-border/50 bg-muted/20 px-2 py-1.5 text-[11px] font-semibold hover:bg-muted/40"
            >
              {changesPaneOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>{zh ? "更改" : "Changes"}</span>
              {files.length > 0 && <span className="ml-auto rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">{files.length}</span>}
            </button>

            {changesPaneOpen && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {/* Commit Box + Split Commit Button */}
                <div className="shrink-0 space-y-2 p-2.5">
                  <textarea
                    id="git-commit-message"
                    rows={2}
                    value={gitCommitMessage}
                    maxLength={300}
                    placeholder={zh ? `消息(Ctrl+Enter 在“${branch}”提交)` : `Message (Ctrl+Enter to commit on "${branch}")`}
                    onChange={(event) => setGitCommitMessage(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                        event.preventDefault()
                        void runGitAction("commit")
                      }
                    }}
                    className="w-full resize-none rounded border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
                  />
                  <div className="flex items-stretch overflow-hidden rounded bg-primary text-primary-foreground">
                    <button
                      type="button"
                      disabled={busy || gitStatusQuery.data?.clean}
                      onClick={() => void runGitAction("commit")}
                      className="flex h-7 flex-1 items-center justify-center gap-1.5 px-3 text-xs font-medium transition-opacity hover:bg-primary/90 disabled:opacity-50"
                    >
                      <Check size={13} />
                      <span>
                        {stagedFiles.length > 0
                          ? (zh ? `提交已暂存 (${stagedFiles.length})` : `Commit Staged (${stagedFiles.length})`)
                          : gitCopy.commit}
                      </span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={zh ? "提交选项" : "Commit options"}
                          className="flex h-7 w-7 items-center justify-center border-l border-primary-foreground/20 hover:bg-primary/90 disabled:opacity-50"
                        >
                          <ChevronDown size={13} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onSelect={() => void runGitAction("commit")}>{zh ? "提交" : "Commit"}</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void runGitAction("commit_push")}>{zh ? "提交并推送" : "Commit & Push"}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                {/* Staged & Unstaged Scrollable Lists */}
                <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
                  {stagedFiles.length > 0 && (
                    <div className="mb-1">
                      <div className="group flex items-center justify-between rounded px-1.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted/40">
                        <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left" onClick={() => setStagedOpen((v) => !v)}>
                          {stagedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <span className="truncate">{zh ? "暂存的更改" : "Staged Changes"}</span>
                        </button>
                        <div className="flex items-center gap-1">
                          <button type="button" disabled={busy} onClick={() => void runGitAction("unstage")} title={zh ? "取消暂存所有更改" : "Unstage All"} className="rounded p-0.5 opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100">
                            <Minus size={12} />
                          </button>
                          <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{stagedFiles.length}</span>
                        </div>
                      </div>
                      {stagedOpen && renderFileRows(stagedFiles, true)}
                    </div>
                  )}

                  <div>
                    <div className="group flex items-center justify-between rounded px-1.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted/40">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left" onClick={() => setUnstagedOpen((v) => !v)}>
                        {unstagedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span className="truncate">{zh ? "更改" : "Changes"}</span>
                      </button>
                      <div className="flex items-center gap-1">
                        {unstagedFiles.length > 0 && (
                          <>
                            <button type="button" disabled={busy} onClick={() => void runGitAction("discard")} title={zh ? "放弃所有更改" : "Discard All"} className="rounded p-0.5 opacity-0 hover:bg-muted hover:text-destructive group-hover:opacity-100">
                              <RotateCcw size={11} />
                            </button>
                            <button type="button" disabled={busy} onClick={() => void runGitAction("stage")} title={zh ? "暂存所有更改" : "Stage All"} className="rounded p-0.5 opacity-0 hover:bg-muted hover:text-foreground group-hover:opacity-100">
                              <Plus size={12} />
                            </button>
                          </>
                        )}
                        <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{unstagedFiles.length}</span>
                      </div>
                    </div>
                    {unstagedOpen && (
                      unstagedFiles.length === 0 ? (
                        <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                          {stagedFiles.length > 0 ? (zh ? "所有更改均已暂存" : "All changes are staged.") : gitCopy.clean}
                        </div>
                      ) : renderFileRows(unstagedFiles, false)
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* PANE 2: 图表 (VS Code Commit Graph) — expands to flex-1 whenever Changes is collapsed */}
          <div className={cn("flex min-h-0 flex-col border-t border-border", graphPaneOpen ? "flex-1" : "shrink-0")}>
            <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border/50 bg-muted/20 px-2 py-1.5 text-[11px] font-semibold">
              <button type="button" onClick={() => setGraphPaneOpen((v) => !v)} className="flex items-center gap-1 hover:text-foreground">
                {graphPaneOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{zh ? "图表" : "Graph"}</span>
              </button>
              <div className="flex items-center gap-0.5 font-normal text-muted-foreground">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-muted hover:text-foreground" title={zh ? "切换分支" : "Switch Branch"}>
                      <GitBranch size={12} />
                      <span className="max-w-[72px] truncate font-mono">{branch}</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem onSelect={() => void runGitAction("create_branch")}>{zh ? "创建分支..." : "Create Branch..."}</DropdownMenuItem>
                    {branches.length > 0 && <DropdownMenuSeparator />}
                    {branches.map((b) => (
                      <DropdownMenuItem key={b} onSelect={() => { if (b !== branch) void runGitAction("checkout", b) }}>
                        <span className="truncate font-mono text-xs">{b}</span>
                        {b === branch && <Check size={12} className="ml-auto text-primary" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={busy} onClick={() => void runGitAction("fetch")} title={zh ? "获取 (Fetch)" : "Fetch"}>
                  <Download size={12} />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={busy} onClick={() => void runGitAction("pull")} title={zh ? `拉取 (Pull)${behind > 0 ? ` ↓${behind}` : ""}` : "Pull"}>
                  <ArrowDownToLine size={12} />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={busy} onClick={() => void runGitAction("push")} title={zh ? `推送 (Push)${ahead > 0 ? ` ↑${ahead}` : ""}` : "Push"}>
                  <ArrowUpFromLine size={12} />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={gitStatusQuery.isFetching} onClick={() => void gitStatusQuery.refetch()} title={gitCopy.refresh}>
                  <RefreshCw size={12} className={gitStatusQuery.isFetching ? "animate-spin" : ""} />
                </Button>
              </div>
            </div>

            {graphPaneOpen && (
              <div className="min-h-0 flex-1 overflow-y-auto py-1">
                {(ahead > 0 || behind > 0) && (
                  <div className="flex h-6 items-center gap-2 px-2 text-xs text-muted-foreground">
                    <svg
                      width={graphWidth}
                      height={ROW_HEIGHT}
                      viewBox={`0 0 ${graphWidth} ${ROW_HEIGHT}`}
                      className="shrink-0 overflow-visible"
                      aria-hidden="true"
                    >
                      {(() => {
                        const x = laneX(graphLayout.rows[0]?.col ?? 0)
                        const midY = ROW_HEIGHT / 2
                        const color = graphLayout.rows[0]?.color || "#38bdf8"
                        return (
                          <>
                            <line x1={x} y1={midY} x2={x} y2={ROW_HEIGHT} stroke={color} strokeWidth={1.75} strokeOpacity={0.8} />
                            <circle cx={x} cy={midY} r={4} className="fill-card" stroke={color} strokeWidth={1.5} strokeDasharray="2 1.5" />
                          </>
                        )
                      })()}
                    </svg>
                    <span className="truncate font-medium text-foreground/85">
                      {ahead > 0 ? (zh ? "传出的更改" : "Outgoing Changes") : (zh ? "传入的更改" : "Incoming Changes")}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">{branch}</span>
                    <span className="ml-auto inline-flex items-center gap-1 font-mono text-[10px] text-sky-400">
                      {behind > 0 && <span className="inline-flex items-center"><ArrowDown size={10} />{behind}</span>}
                      {ahead > 0 && <span className="inline-flex items-center"><ArrowUp size={10} />{ahead}</span>}
                    </span>
                  </div>
                )}

                {commits.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-muted-foreground">{zh ? "暂无提交历史" : "No commit history."}</div>
                ) : (
                  commits.map((commit, idx) => {
                    const row: GitGraphRowLayout | undefined = graphLayout.rows[idx]
                    if (!row) return null
                    const isFirst = idx === 0
                    const selected = selectedCommitHash === commit.hash
                    const commitFiles = selected ? (commitFilesQuery.data || []) : []
                    const midY = ROW_HEIGHT / 2
                    const nodeX = laneX(row.col)
                    const showTopLine = row.hasTopLine || (isFirst && (ahead > 0 || behind > 0))
                    return (
                      <div key={commit.hash}>
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedCommitHash(selected ? "" : commit.hash)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSelectedCommitHash(selected ? "" : commit.hash) }}
                          className={cn(
                            "group flex h-6 w-full cursor-pointer items-center gap-2 px-2 text-left text-xs transition-colors",
                            selected
                              ? "bg-primary/20 ring-1 ring-inset ring-primary/70"
                              : "hover:bg-muted/50",
                          )}
                        >
                          {/* Multi-lane SVG Commit Graph */}
                          <svg
                            width={graphWidth}
                            height={ROW_HEIGHT}
                            viewBox={`0 0 ${graphWidth} ${ROW_HEIGHT}`}
                            className="shrink-0 overflow-visible"
                            aria-hidden="true"
                          >
                            {/* Straight pass-through lanes */}
                            {row.passThrough.map((lane) => {
                              const x = laneX(lane.col)
                              return (
                                <line
                                  key={`pass-${lane.col}`}
                                  x1={x}
                                  y1={0}
                                  x2={x}
                                  y2={ROW_HEIGHT}
                                  stroke={lane.color}
                                  strokeWidth={1.75}
                                  strokeLinecap="round"
                                />
                              )
                            })}

                            {/* Top vertical entry into current node */}
                            {showTopLine && (
                              <line
                                x1={nodeX}
                                y1={0}
                                x2={nodeX}
                                y2={midY}
                                stroke={row.color}
                                strokeWidth={1.75}
                                strokeLinecap="round"
                              />
                            )}

                            {/* Converging incoming branch curves (top half) */}
                            {row.inEdges.map((edge, edgeIdx) => {
                              const x1 = laneX(edge.fromCol)
                              const x2 = laneX(edge.toCol)
                              return (
                                <path
                                  key={`in-${edgeIdx}`}
                                  d={`M ${x1} 0 C ${x1} ${midY * 0.7}, ${x2} ${midY * 0.3}, ${x2} ${midY}`}
                                  fill="none"
                                  stroke={edge.color}
                                  strokeWidth={1.75}
                                  strokeLinecap="round"
                                />
                              )
                            })}

                            {/* Outgoing parent edges (bottom half: straight or curved branch-out) */}
                            {row.outEdges.map((edge, edgeIdx) => {
                              const x1 = laneX(edge.fromCol)
                              const x2 = laneX(edge.toCol)
                              if (x1 === x2) {
                                return (
                                  <line
                                    key={`out-${edgeIdx}`}
                                    x1={x1}
                                    y1={midY}
                                    x2={x2}
                                    y2={ROW_HEIGHT}
                                    stroke={edge.color}
                                    strokeWidth={1.75}
                                    strokeLinecap="round"
                                  />
                                )
                              }
                              const span = ROW_HEIGHT - midY
                              return (
                                <path
                                  key={`out-${edgeIdx}`}
                                  d={`M ${x1} ${midY} C ${x1} ${midY + span * 0.7}, ${x2} ${midY + span * 0.3}, ${x2} ${ROW_HEIGHT}`}
                                  fill="none"
                                  stroke={edge.color}
                                  strokeWidth={1.75}
                                  strokeLinecap="round"
                                />
                              )
                            })}

                            {/* Commit Node: HEAD hollow ring / Merge double-ring / Regular dot */}
                            {row.isHead ? (
                              <circle
                                cx={nodeX}
                                cy={midY}
                                r={4.2}
                                className="fill-card"
                                stroke={row.color}
                                strokeWidth={2}
                              />
                            ) : row.isMerge ? (
                              <>
                                <circle
                                  cx={nodeX}
                                  cy={midY}
                                  r={4.3}
                                  className="fill-card"
                                  stroke={row.color}
                                  strokeWidth={1.5}
                                />
                                <circle
                                  cx={nodeX}
                                  cy={midY}
                                  r={2}
                                  fill={row.color}
                                />
                              </>
                            ) : (
                              <circle
                                cx={nodeX}
                                cy={midY}
                                r={3.1}
                                fill={row.color}
                                className="stroke-card"
                                strokeWidth={1}
                              />
                            )}
                          </svg>

                          {/* Commit Subject + Author */}
                          <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                            <span className={cn("truncate", commit.is_head ? "font-semibold text-foreground" : "text-foreground/90")} title={`${commit.short_hash} · ${commit.subject}`}>
                              {commit.subject}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground/75">{commit.author}</span>
                          </div>

                          {/* Branch / Ref Badges */}
                          {commit.refs.length > 0 && (
                            <div className="flex shrink-0 items-center gap-1">
                              {commit.refs.slice(0, 2).map((ref) => {
                                const isRemote = ref.includes("/")
                                return (
                                  <span
                                    key={ref}
                                    className={cn(
                                      "max-w-[84px] truncate rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none",
                                      isRemote
                                        ? "bg-purple-500/25 text-purple-600 dark:text-purple-200"
                                        : "bg-sky-500/25 text-sky-600 dark:text-sky-200",
                                    )}
                                    title={ref}
                                  >
                                    {ref}
                                  </span>
                                )
                              })}
                            </div>
                          )}

                          {/* Quick Copy Commit Hash button (matches VS Code right-edge action) */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              navigator.clipboard?.writeText(commit.hash).then(() => {
                                setCopiedHash(commit.hash)
                                window.setTimeout(() => setCopiedHash((cur) => cur === commit.hash ? "" : cur), 1200)
                              }).catch(() => undefined)
                            }}
                            title={zh ? `复制提交哈希 (${commit.short_hash})` : `Copy commit hash (${commit.short_hash})`}
                            className={cn(
                              "rounded p-0.5 text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground",
                              selected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                            )}
                          >
                            {copiedHash === commit.hash ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                          </button>
                        </div>

                        {/* Expanded Commit Changed Files with continuous multi-lane vertical rails */}
                        {selected && (
                          <div className="relative flex px-2">
                            <svg
                              width={graphWidth}
                              className="shrink-0 self-stretch overflow-visible"
                              aria-hidden="true"
                            >
                              {row.continuationLanes.map((lane) => {
                                const x = laneX(lane.col)
                                return (
                                  <line
                                    key={`cont-${lane.col}`}
                                    x1={x}
                                    y1="0"
                                    x2={x}
                                    y2="100%"
                                    stroke={lane.color}
                                    strokeWidth={lane.col === row.col ? 2.25 : 1.75}
                                  />
                                )
                              })}
                            </svg>
                            <div className="min-w-0 flex-1 border-l border-border/50 py-1 pl-2">
                              {commitFilesQuery.isLoading ? (
                                <div className="py-1.5 text-[11px] text-muted-foreground">{gitCopy.loading}</div>
                              ) : commitFiles.length === 0 ? (
                                <div className="py-1.5 text-[11px] text-muted-foreground">{zh ? "该提交无文件变更" : "No file changes in this commit."}</div>
                              ) : (
                                commitFiles.map((file) => {
                                  const { name, dir } = splitFilePath(file.path)
                                  const badge = statusLetter(file.status)
                                  return (
                                    <button
                                      key={`${commit.hash}-${file.path}`}
                                      type="button"
                                      onClick={() => openDiffInEditorTab({
                                        file,
                                        label: `${commit.short_hash} · ${commit.subject}`,
                                        diff: file.diff,
                                      })}
                                      className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-muted/60"
                                      title={file.path}
                                    >
                                      <FileCode2 size={13} className="shrink-0 text-sky-400" />
                                      <span className="truncate font-medium text-foreground">{name}</span>
                                      {dir && <span className="truncate text-[11px] text-muted-foreground/75">{dir}</span>}
                                      <span className={cn("ml-auto w-3.5 shrink-0 text-center font-mono text-[11px] font-semibold", badge.cls)}>{badge.letter}</span>
                                    </button>
                                  )
                                })
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>

          {/* Task Status / Approval Banner */}
          {gitTaskQuery.data && (
            <div className="shrink-0 border-t border-border/70 bg-muted/25 px-2.5 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{gitTaskStatusLabel(gitTaskQuery.data.status, gitCopy)}</span>
                {gitTaskQuery.data.status === "pending_approval" && (
                  <div className="flex items-center gap-1">
                    <Button type="button" size="sm" variant="outline" className="h-6 gap-1 px-2 text-[11px]" onClick={() => void decideGitTask(false)}><X size={12} />{gitCopy.reject}</Button>
                    <Button type="button" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={() => void decideGitTask(true)}><Check size={12} />{gitCopy.approve}</Button>
                  </div>
                )}
              </div>
              {gitTaskQuery.data.error_message && <div className="mt-1 whitespace-pre-wrap text-[11px] text-destructive">{gitTaskQuery.data.error_message}</div>}
              {gitTaskQuery.data.result && gitTaskQuery.data.status === "completed" && <div className="mt-1 max-h-14 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">{gitTaskQuery.data.result}</div>}
            </div>
          )}
        </div>
      )}

      {/* Monaco Diff Dialog */}
      <Dialog open={Boolean(selectedDiff)} onOpenChange={(open) => !open && setSelectedDiff(null)}>
        <DialogContent className="max-w-5xl overflow-hidden bg-popover p-0 text-popover-foreground">
          <DialogHeader className="border-b px-5 py-3">
            <DialogTitle className="truncate font-mono text-sm">{selectedDiff?.file.path || gitCopy.changes}</DialogTitle>
            <DialogDescription className="text-xs">
              {selectedDiff?.label}
              {selectedDiff?.file.status ? ` · ${selectedDiff.file.status}` : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-hidden">
            {diffContents ? (
              <DiffEditor
                height="68vh"
                original={diffContents.original}
                modified={diffContents.modified}
                language={diffContents.language}
                theme={resolvedTheme === "dark" ? "vs-dark" : "vs"}
                options={{
                  readOnly: true,
                  originalEditable: false,
                  renderSideBySide: true,
                  minimap: { enabled: false },
                  wordWrap: "off",
                  automaticLayout: true,
                  renderOverviewRuler: false,
                  renderIndicators: true,
                  diffCodeLens: false,
                }}
              />
            ) : (
              <div className="p-8 text-center text-sm text-muted-foreground">
                {selectedDiff?.file.status.includes("?") ? gitCopy.untracked : gitCopy.noDiff}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function parseUnifiedDiff(diff: string, fallbackPath?: string) {
  const original: string[] = []
  const modified: string[] = []
  let inHunk = false
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      inHunk = true
      continue
    }
    if (!inHunk || line.startsWith("\\")) continue
    if (line.startsWith(" ")) {
      original.push(line.slice(1))
      modified.push(line.slice(1))
    } else if (line.startsWith("-")) {
      original.push(line.slice(1))
    } else if (line.startsWith("+")) {
      modified.push(line.slice(1))
    }
  }
  if (original.length === 0 && modified.length === 0) return null
  return { original: original.join("\n"), modified: modified.join("\n"), language: inferMonacoLanguage(diff, fallbackPath) }
}

function inferMonacoLanguage(diff: string, fallbackPath?: string) {
  const path = diff.match(/^\+\+\+ b\/(.+)$/m)?.[1] || diff.match(/^--- a\/(.+)$/m)?.[1] || fallbackPath || ""
  const extension = path.split(".").pop()?.toLowerCase()
  const languages: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", json: "json", css: "css", html: "html", md: "markdown", py: "python", go: "go", rs: "rust", java: "java", yaml: "yaml", yml: "yaml", toml: "ini", sh: "shell", sql: "sql", xml: "xml", c: "c", cpp: "cpp", h: "cpp", hpp: "cpp" }
  return extension ? languages[extension] || "plaintext" : "plaintext"
}

function GitTabType(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const label = language === "zh" ? "源代码管理" : "Source Control"
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted"
      onClick={() => { void data.onCreateTab?.("git", label) }}
    >
      <GitBranch size={16} />
      {label}
    </button>
  )
}

function GitTabContent(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const active = data.tabs?.find((tab) => tab.id === data.activeTab)
  if (active?.type !== "git") return null
  return <GitPanel key={`${data.session?.id}:${data.session?.connector_device_id || data.device?.id}:${data.session?.connector_workspace_path}`} {...data} />
}

function GitStatusBarItem(props: Record<string, unknown>) {
  const { language } = useI18n()
  const zh = language === "zh"
  const pathname = typeof props.pathname === "string" ? props.pathname : (typeof window !== "undefined" ? window.location.pathname : "")
  const sessionMatch = pathname.match(/\/chat\/session\/([^/?#]+)/)
  const sessionId = sessionMatch ? decodeURIComponent(sessionMatch[1]) : ""

  const sessionQuery = useQuery<{ connector_device_id?: string; connector_workspace_path?: string } | null>({
    queryKey: ["chat-git-statusbar-session", sessionId],
    enabled: Boolean(sessionId),
    staleTime: 10_000,
    queryFn: async () => {
      try {
        const res = await api.get(`/user/advanced-chat/sessions/${encodeURIComponent(sessionId)}`)
        const data = res.data as Record<string, unknown>
        const session = (data?.session && typeof data.session === "object" ? data.session : data) as Record<string, unknown>
        return {
          connector_device_id: stringFromUnknown(session?.connector_device_id) || "",
          connector_workspace_path: stringFromUnknown(session?.connector_workspace_path) || "",
        }
      } catch {
        return null
      }
    },
  })

  const deviceId = sessionQuery.data?.connector_device_id || ""
  const workspacePath = sessionQuery.data?.connector_workspace_path || ""

  const statusQuery = useQuery<WorkspaceGitStatus>({
    queryKey: ["advanced-chat-workspace-git-status", deviceId, workspacePath],
    enabled: Boolean(deviceId && workspacePath),
    refetchInterval: 20_000,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/workspace/git/status", {
        params: {
          connector_device_id: deviceId,
          connector_workspace_path: workspacePath,
        },
      })
      return normalizeWorkspaceGitStatus(res.data)
    },
  })

  const openGitTab = () => {
    window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
      detail: { type: "git", label: zh ? "源代码管理" : "Source Control" },
    }))
  }

  const gitData = statusQuery.data
  if (!gitData?.current_branch) {
    return (
      <button
        type="button"
        onClick={openGitTab}
        title={zh ? "打开源代码管理" : "Open Source Control"}
        className="inline-flex h-[26px] cursor-pointer items-center gap-1 px-2 font-mono text-[11px] leading-normal transition-colors hover:bg-current/15"
      >
        <GitBranch size={12} className="shrink-0" />
        <span>{zh ? "源代码管理" : "Source Control"}</span>
      </button>
    )
  }

  const dirty = !gitData.clean || gitData.changed_files > 0
  const tooltip = zh
    ? `分支 ${gitData.current_branch}${dirty ? ` · ${gitData.changed_files} 个变更 (+${gitData.additions} -${gitData.deletions})` : " · 工作区干净"} · 待拉取 ${gitData.behind} · 待推送 ${gitData.ahead}`
    : `Branch ${gitData.current_branch}${dirty ? ` · ${gitData.changed_files} changes (+${gitData.additions} -${gitData.deletions})` : " · Clean"} · Behind ${gitData.behind} · Ahead ${gitData.ahead}`

  return (
    <div className="inline-flex items-center">
      <button
        type="button"
        onClick={openGitTab}
        title={tooltip}
        className="inline-flex h-[26px] cursor-pointer items-center gap-1 px-2 font-mono text-[11px] leading-normal transition-colors hover:bg-current/15"
      >
        <GitBranch size={12} className="shrink-0" />
        <span>{gitData.current_branch}{dirty ? "*" : ""}</span>
      </button>
      <button
        type="button"
        onClick={openGitTab}
        title={tooltip}
        className="inline-flex h-[26px] cursor-pointer items-center gap-1 px-1.5 font-mono text-[11px] leading-normal tabular-nums transition-colors hover:bg-current/15"
      >
        <RefreshCw size={11} className={cn("shrink-0", statusQuery.isFetching && "animate-spin")} />
        <span>{gitData.behind}↓ {gitData.ahead}↑</span>
        {dirty && <span className="ml-0.5 opacity-90">({gitData.changed_files})</span>}
      </button>
    </div>
  )
}

function GitActivityView(props: Record<string, unknown>) {
  if (props.activeView !== "workbench-git") return null
  const data = props as SidebarTabSlotProps
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <GitPanel key={`${data.session?.connector_device_id || data.device?.id}:${data.session?.connector_workspace_path}`} {...data} />
    </div>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/git",
    component: () => null,
    nav: { id: "workbench-git", label: "源代码管理", icon: GitBranch, order: 3, scope: "chat", group: "direct" },
  })
  ctx.page({
    frame: "chat",
    path: "/chat/git/diff",
    component: GitDiffEditorPage,
    layout: "full",
  })
  ctx.slot("framework.sidebar.view", GitActivityView, "chat-git.activity-view", 6)
  ctx.slot("chat.sidebar.tab-content", GitTabContent, "chat-git.tab-content", 15, "/chat")
  ctx.slot("statusbar.left", GitStatusBarItem, "chat-git.statusbar", 10)
  ctx.paletteCommand({
    id: "chat-git.open",
    category: (lang) => (lang === "zh" ? "源代码管理" : "Source Control"),
    title: (lang) => (lang === "zh" ? "打开源代码管理" : "Open Source Control"),
    keywords: ["git", "source control", "commit", "diff", "源代码管理", "提交", "分支"],
    icon: GitBranch,
    run: () => {
      window.dispatchEvent(new CustomEvent("veloce:framework-select-activity-view", {
        detail: { viewId: "workbench-git" },
      }))
    },
    order: 35,
  })
}

function normalizeConnectorTaskStatus(value: unknown): ConnectorTaskStatus {
  const item = isRecord(value) ? value : {}
  return {
    id: stringFromUnknown(item.id) || "",
    status: stringFromUnknown(item.status) || "",
    result: stringFromUnknown(item.result) || undefined,
    error_message: stringFromUnknown(item.error_message) || undefined,
  }
}

function isActiveConnectorTask(status?: string) {
  return status === "pending_approval" || status === "queued" || status === "running"
}

function gitTaskStatusLabel(status: string, copy: typeof zhGitWorkspaceCopy) {
  switch (status) {
    case "pending_approval": return copy.pendingApproval
    case "queued": return copy.queued
    case "running": return copy.running
    case "completed": return copy.completed
    default: return copy.failed
  }
}

function normalizeWorkspaceGitStatus(value: unknown): WorkspaceGitStatus {
  const item = isRecord(value) ? value : {}
  const numberValue = (candidate: unknown) => {
    const parsed = Number(candidate)
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
  }
  return {
    current_branch: stringFromUnknown(item.current_branch) || "",
    compare_branch: stringFromUnknown(item.compare_branch) || undefined,
    branches: stringArrayFromUnknown(item.branches),
    ahead: numberValue(item.ahead),
    behind: numberValue(item.behind),
    changed_files: numberValue(item.changed_files),
    additions: numberValue(item.additions),
    deletions: numberValue(item.deletions),
    clean: item.clean === true,
    files: Array.isArray(item.files) ? item.files.flatMap((entry) => {
      if (!isRecord(entry)) return []
      const path = stringFromUnknown(entry.path)
      if (!path) return []
      return [{
        path,
        status: stringFromUnknown(entry.status) || "",
        staged_status: stringFromUnknown(entry.staged_status) || undefined,
        worktree_status: stringFromUnknown(entry.worktree_status) || undefined,
        staged: entry.staged === true,
        unstaged: entry.unstaged === undefined ? true : entry.unstaged === true,
        additions: numberValue(entry.additions),
        deletions: numberValue(entry.deletions),
        diff: stringFromUnknown(entry.diff) || undefined,
        staged_diff: stringFromUnknown(entry.staged_diff) || undefined,
      }]
    }) : [],
    commits: Array.isArray(item.commits) ? item.commits.flatMap((entry) => {
      if (!isRecord(entry)) return []
      const hash = stringFromUnknown(entry.hash)
      if (!hash) return []
      return [{
        hash,
        short_hash: stringFromUnknown(entry.short_hash) || hash.slice(0, 7),
        parents: stringArrayFromUnknown(entry.parents),
        subject: stringFromUnknown(entry.subject) || "",
        author: stringFromUnknown(entry.author) || "",
        date: stringFromUnknown(entry.date) || "",
        refs: stringArrayFromUnknown(entry.refs),
        is_head: entry.is_head === true,
        is_outgoing: entry.is_outgoing === true,
      }]
    }) : [],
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

function stringFromUnknown(value: unknown) {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return undefined
}

function stringArrayFromUnknown(value: unknown) {
  return Array.isArray(value) ? Array.from(new Set(value.map(stringFromUnknown).filter((item): item is string => Boolean(item)))) : []
}

const zhGitWorkspaceCopy = {
  changes: "更改",
  clean: "工作目录干净，没有待提交更改。",
  untracked: "未跟踪文件，尚无 Git diff。",
  noDiff: "当前比较范围没有可展示的文本差异。",
  commit: "提交",
  commitMessageRequired: "请输入提交说明。",
  approve: "批准",
  reject: "拒绝",
  refresh: "刷新",
  loading: "加载中…",
  actionFailed: "Git 操作失败",
  noWorkspace: "请选择本地设备和工作区。",
  pendingApproval: "等待审批",
  queued: "已排队",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
}

const enGitWorkspaceCopy: typeof zhGitWorkspaceCopy = {
  changes: "Changes",
  clean: "Working tree is clean.",
  untracked: "Untracked file; no Git diff yet.",
  noDiff: "No text diff is available for this comparison.",
  commit: "Commit",
  commitMessageRequired: "Enter a commit message.",
  approve: "Approve",
  reject: "Reject",
  refresh: "Refresh",
  loading: "Loading…",
  actionFailed: "Git action failed",
  noWorkspace: "Select a local device and workspace.",
  pendingApproval: "Approval required",
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
}
