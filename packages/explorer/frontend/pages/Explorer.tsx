import { useEffect, useMemo, useRef, useState } from "react"
import Editor, { loader } from "@monaco-editor/react"
import * as monaco from "monaco-editor"
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  FileCode2,
  FilePlus,
  FileText,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  MonitorUp,
  RefreshCw,
  Save,
  Search,
  Settings,
  TerminalSquare,
  X,
} from "lucide-react"
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  api,
  useI18n,
  useTheme,
  useToast,
} from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"

loader.config({ monaco })

interface Entry {
  name: string
  path: string
  type: string
  size: number
}

interface Tab {
  id: string
  type: string
}

interface ContextMenuState {
  x: number
  y: number
  entry: Entry
}

export default function Explorer(props: Record<string, unknown>) {
  const data = props as ChatSlotData & {
    activeTab?: string
    tabs?: Tab[]
    activeTabState?: Record<string, unknown>
    onCloseTab?: (id: string) => void
    standalone?: boolean
  }
  if (!data.standalone) {
    const active = data.tabs?.find((tab) => tab.id === data.activeTab)
    if (active?.type !== "explorer") return null
  }
  return <ExplorerView data={data} />
}

const MAX_VIEWABLE_FILE_BYTES = 1024 * 1024

const BINARY_FILE_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".tiff", ".tif", ".avif", ".psd",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".zst",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".dat", ".o", ".a", ".obj", ".lib", ".node", ".wasm",
  ".class", ".jar", ".war", ".pyc", ".pyo",
  ".mp3", ".mp4", ".wav", ".flac", ".ogg", ".m4a", ".avi", ".mov", ".mkv", ".webm",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".db", ".sqlite", ".sqlite3", ".parquet", ".arrow", ".pb",
])

function isBinaryFileName(name: string): boolean {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf(".")
  if (dot < 0) return false
  return BINARY_FILE_EXTS.has(lower.slice(dot))
}

function fileIcon(name: string) {
  const lower = name.toLowerCase()
  if (lower.endsWith(".json")) return <Braces size={14} className="shrink-0 text-amber-400" />
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return <FileCode2 size={14} className="shrink-0 text-sky-400" />
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".jsx")) {
    return <FileCode2 size={14} className="shrink-0 text-yellow-400" />
  }
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return <FileText size={14} className="shrink-0 text-sky-300" />
  if (lower.endsWith(".css") || lower.endsWith(".scss")) return <FileCode2 size={14} className="shrink-0 text-pink-400" />
  if (lower.startsWith(".env") || lower.endsWith(".yml") || lower.endsWith(".yaml") || lower.endsWith(".toml") || lower === ".gitignore") {
    return <Settings size={14} className="shrink-0 text-slate-400" />
  }
  return <File size={14} className="shrink-0 text-muted-foreground" />
}

function relativeToRoot(root: string, target: string): string {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "")
  const normTarget = target.replace(/\\/g, "/")
  if (normTarget === normRoot) return "."
  if (normTarget.startsWith(`${normRoot}/`)) return normTarget.slice(normRoot.length + 1)
  return normTarget
}

function parentDir(path: string, fallback: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "")
  const idx = normalized.lastIndexOf("/")
  return idx > 0 ? normalized.slice(0, idx) : fallback
}

function ExplorerView({
  data,
}: {
  data: ChatSlotData & {
    activeTab?: string
    tabs?: Tab[]
    activeTabState?: Record<string, unknown>
    onUpdateTab?: (id: string, state: Record<string, unknown>) => Promise<void>
    onCloseTab?: (id: string) => void
  }
}) {
  const { language } = useI18n()
  const { resolvedTheme } = useTheme()
  const { success, error } = useToast()
  const zh = language === "zh"
  const root = data.session?.connector_workspace_path || ""
  const deviceID = data.session?.connector_device_id || data.device?.id || ""
  const rootName = useMemo(() => {
    const parts = root.replace(/\\/g, "/").split("/").filter(Boolean)
    return parts.at(-1) || root || "workspace"
  }, [root])

  const [rootExpanded, setRootExpanded] = useState(true)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [childrenByPath, setChildrenByPath] = useState<Record<string, Entry[]>>({})
  const [loadingPaths, setLoadingPaths] = useState<Record<string, boolean>>({})
  const [selectedPath, setSelectedPath] = useState("")
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [searchEntries, setSearchEntries] = useState<Entry[] | null>(null)
  const [editor, setEditor] = useState<{ path: string; content: string; dirty: boolean } | null>(null)
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [clipboard, setClipboard] = useState<{ entry: Entry; mode: "copy" | "cut" } | null>(null)
  const workspaceVersionRef = useRef(0)

  const loadDirectory = async (dirPath: string) => {
    if (!deviceID || !dirPath) return
    const version = workspaceVersionRef.current
    setLoadingPaths((prev) => ({ ...prev, [dirPath]: true }))
    try {
      const result = (
        await api.get("/explorer/list", {
          params: { device_id: deviceID, workspace_path: root, path: dirPath },
        })
      ).data
      if (workspaceVersionRef.current !== version) return
      const sorted = ((result.entries ?? []) as Entry[]).sort(
        (a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name),
      )
      setChildrenByPath((prev) => ({ ...prev, [dirPath]: sorted }))
    } catch (cause) {
      if (workspaceVersionRef.current === version) {
        error(apiError(cause, zh ? "无法读取目录" : "Could not read directory"))
      }
    } finally {
      if (workspaceVersionRef.current === version) {
        setLoadingPaths((prev) => ({ ...prev, [dirPath]: false }))
      }
    }
  }

  useEffect(() => {
    workspaceVersionRef.current += 1
    if (!root || !deviceID) return
    setExpandedDirs({})
    setChildrenByPath({})
    setSelectedPath("")
    setSelectedPaths([])
    void loadDirectory(root)
  }, [root, deviceID])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null)
    }
    window.addEventListener("click", close)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("click", close)
      window.removeEventListener("keydown", onKey)
    }
  }, [contextMenu])

  useEffect(() => {
    const needle = search.trim()
    if (needle.length < 2 || !root || !deviceID) {
      setSearchEntries(null)
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      void api
        .get("/explorer/search", {
          params: { device_id: deviceID, workspace_path: root, query: needle },
        })
        .then(({ data: result }) => {
          if (active) setSearchEntries(result.entries ?? [])
        })
        .catch((cause) => {
          if (active) {
            setSearchEntries([])
            error(apiError(cause, zh ? "搜索失败" : "Search failed"))
          }
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [search, root, deviceID])

  const toggleDirectory = (entry: Entry) => {
    setSelectedPath(entry.path)
    const nextOpen = !expandedDirs[entry.path]
    setExpandedDirs((prev) => ({ ...prev, [entry.path]: nextOpen }))
    if (nextOpen && !childrenByPath[entry.path]) {
      void loadDirectory(entry.path)
    }
  }

  const openFileInEditorTab = (filePath: string, name: string, preview = true) => {
    setSelectedPath(filePath)
    const params = new URLSearchParams({
      device_id: deviceID,
      workspace_path: root,
      path: filePath,
    })
    window.dispatchEvent(
      new CustomEvent("veloce:framework-open-tab", {
        detail: {
          path: `/chat/explorer/edit?${params.toString()}`,
          title: name,
          preview,
        },
      }),
    )
    window.dispatchEvent(
      new CustomEvent("veloce:explorer-open-file", {
        detail: { deviceId: deviceID, workspacePath: root, filePath },
      }),
    )
  }

  const readFile = async (entry: Entry) => {
    if (isBinaryFileName(entry.name)) {
      error(zh ? "二进制文件不支持查看" : "Binary files cannot be viewed")
      return
    }
    if (typeof entry.size === "number" && entry.size > MAX_VIEWABLE_FILE_BYTES) {
      error(zh ? "文件过大（超过 1 MB），不支持查看" : "File is too large (> 1 MB) to view")
      return
    }
    openFileInEditorTab(entry.path, entry.name)
  }

  const save = async () => {
    if (!editor) return
    try {
      await api.post("/explorer/write", {
        device_id: deviceID,
        workspace_path: root,
        path: editor.path,
        content: editor.content,
      })
      setEditor({ ...editor, dirty: false })
      success(zh ? "文件已保存" : "File saved")
    } catch (cause) {
      error(apiError(cause, zh ? "保存失败" : "Save failed"))
    }
  }

  const [creating, setCreating] = useState<{ kind: "file" | "folder"; dir: string } | null>(null)
  const [creatingName, setCreatingName] = useState("")
  const [creatingBusy, setCreatingBusy] = useState(false)

  const startCreating = (kind: "file" | "folder", targetDir: string) => {
    setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }))
    if (!childrenByPath[targetDir]) {
      void loadDirectory(targetDir)
    }
    setCreating({ kind, dir: targetDir })
    setCreatingName("")
  }

  const cancelCreating = () => {
    setCreating(null)
    setCreatingName("")
    setCreatingBusy(false)
  }

  const submitCreating = async () => {
    if (!creating || creatingBusy) return
    const name = creatingName.trim().replace(/^\/+|\/+$/g, "")
    if (!name) {
      cancelCreating()
      return
    }
    const { kind, dir } = creating
    const fullPath = `${dir.replace(/\/+$/, "")}/${name}`
    setCreatingBusy(true)
    try {
      if (kind === "folder") {
        await api.post("/explorer/mkdir", {
          device_id: deviceID,
          workspace_path: root,
          path: fullPath,
        })
        await loadDirectory(dir)
        setExpandedDirs((prev) => ({ ...prev, [dir]: true, [fullPath]: true }))
        setSelectedPath(fullPath)
        success(zh ? "文件夹已创建" : "Folder created")
      } else {
        await api.post("/explorer/write", {
          device_id: deviceID,
          workspace_path: root,
          path: fullPath,
          content: "",
        })
        await loadDirectory(dir)
        setExpandedDirs((prev) => ({ ...prev, [dir]: true }))
        setSelectedPath(fullPath)
        openFileInEditorTab(fullPath, name.split("/").pop() || name)
        success(zh ? "文件已创建" : "File created")
      }
      cancelCreating()
    } catch (cause) {
      setCreatingBusy(false)
      error(apiError(cause, kind === "folder" ? (zh ? "创建文件夹失败" : "Failed to create folder") : (zh ? "创建文件失败" : "Failed to create file")))
    }
  }

  const openLocal = async (action: string, path: string) => {
    try {
      await api.post("/explorer/open", { action, device_id: deviceID, workspace_path: root, path })
      success(zh ? "已打开" : "Opened")
    } catch (cause) {
      error(apiError(cause, zh ? "打开失败" : "Could not open"))
    }
  }

  const copyText = (text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => success(zh ? "已复制" : "Copied"))
      .catch(() => undefined)
  }

  const pasteEntryInto = async (targetDir: string) => {
    if (!clipboard) return
    const { entry: sourceEntry, mode } = clipboard
    const existingNames = new Set((childrenByPath[targetDir] || []).map((e) => e.name))
    let targetName = sourceEntry.name
    if (existingNames.has(targetName)) {
      const dot = sourceEntry.type === "directory" ? -1 : targetName.lastIndexOf(".")
      const base = dot > 0 ? targetName.slice(0, dot) : targetName
      const ext = dot > 0 ? targetName.slice(dot) : ""
      let n = 1
      do {
        targetName = n === 1 ? `${base} copy${ext}` : `${base} copy ${n}${ext}`
        n += 1
      } while (existingNames.has(targetName))
    }
    const targetPath = `${targetDir.replace(/\/+$/, "")}/${targetName}`
    try {
      await api.post("/explorer/copy", {
        device_id: deviceID,
        workspace_path: root,
        source_path: sourceEntry.path,
        target_path: targetPath,
        move: mode === "cut",
      })
      const sourceParent = parentDir(sourceEntry.path, root)
      await loadDirectory(targetDir)
      if (mode === "cut") {
        if (sourceParent !== targetDir) await loadDirectory(sourceParent)
        setClipboard(null)
      }
      setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }))
      setSelectedPath(targetPath)
      success(
        mode === "cut"
          ? zh
            ? `已移动为 ${targetName}`
            : `Moved as ${targetName}`
          : zh
            ? `已粘贴为 ${targetName}`
            : `Pasted as ${targetName}`,
      )
    } catch (cause) {
      error(apiError(cause, zh ? "粘贴失败" : "Paste failed"))
    }
  }

  const handleContextMenu = (event: React.MouseEvent, entry: Entry) => {
    event.preventDefault()
    event.stopPropagation()
    setSelectedPath(entry.path)
    const menuW = 224
    const menuH = 260
    const x = Math.min(event.clientX, window.innerWidth - menuW - 8)
    const y = Math.min(event.clientY, window.innerHeight - menuH - 8)
    setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), entry })
  }

  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths])

  const visibleTreePaths = useMemo(() => {
    const out: string[] = []
    const walk = (dir: string) => {
      const list = childrenByPath[dir] || []
      for (const entry of list) {
        out.push(entry.path)
        if (entry.type === "directory" && expandedDirs[entry.path]) {
          walk(entry.path)
        }
      }
    }
    if (root) walk(root)
    return out
  }, [childrenByPath, expandedDirs, root])

  const handleEntryClick = (event: React.MouseEvent, entry: Entry) => {
    const isDir = entry.type === "directory"
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      setSelectedPaths((prev) =>
        prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path],
      )
      setSelectedPath(entry.path)
      return
    }
    if (event.shiftKey && selectedPath) {
      event.preventDefault()
      const startIdx = visibleTreePaths.indexOf(selectedPath)
      const endIdx = visibleTreePaths.indexOf(entry.path)
      if (startIdx >= 0 && endIdx >= 0) {
        const [from, to] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
        setSelectedPaths(visibleTreePaths.slice(from, to + 1))
        return
      }
    }
    setSelectedPaths([entry.path])
    setSelectedPath(entry.path)
    if (isDir) {
      toggleDirectory(entry)
    } else {
      void readFile(entry)
    }
  }

  const renderTree = (dirPath: string, depth: number): React.ReactNode => {
    const list = childrenByPath[dirPath] || []
    const isCreatingHere = creating?.dir === dirPath
    if (loadingPaths[dirPath] && list.length === 0 && !isCreatingHere) {
      return (
        <div style={{ paddingLeft: 12 + depth * 14 }} className="py-1 text-xs text-muted-foreground">
          {zh ? "加载中..." : "Loading..."}
        </div>
      )
    }
    return (
      <>
        {isCreatingHere && (
          <div
            style={{ paddingLeft: 8 + depth * 14 }}
            className="flex h-6 w-full min-w-0 items-center gap-1.5 pr-2"
          >
            {creating.kind === "folder" ? (
              <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
            ) : (
              <span className="w-[14px] shrink-0" />
            )}
            {creating.kind === "folder" ? (
              <FolderOpen size={14} className="shrink-0 text-muted-foreground" />
            ) : (
              fileIcon(creatingName || "file")
            )}
            <input
              type="text"
              autoFocus
              disabled={creatingBusy}
              value={creatingName}
              onChange={(e) => setCreatingName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  void submitCreating()
                } else if (e.key === "Escape") {
                  e.preventDefault()
                  cancelCreating()
                }
              }}
              onBlur={() => {
                if (creatingName.trim()) {
                  void submitCreating()
                } else {
                  cancelCreating()
                }
              }}
              placeholder={creating.kind === "folder" ? (zh ? "文件夹名" : "Folder name") : (zh ? "文件名" : "File name")}
              className="h-5 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1.5 text-[13px] leading-none text-foreground outline-none"
            />
          </div>
        )}
        {list.map((entry) => {
      const isDir = entry.type === "directory"
      const isOpen = Boolean(expandedDirs[entry.path])
      const isSelected = selectedSet.has(entry.path) || selectedPath === entry.path
      return (
        <div key={entry.path}>
          <button
            type="button"
            onClick={(e) => handleEntryClick(e, entry)}
            onContextMenu={(e) => handleContextMenu(e, entry)}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={entry.path}
            className={cn(
              "flex h-6 w-full min-w-0 items-center gap-1.5 pr-2 text-left text-[13px] leading-none transition-colors select-none",
              isSelected
                ? "bg-primary/20 text-foreground ring-1 ring-inset ring-primary/70"
                : "text-foreground/85 hover:bg-muted/60",
            )}
          >
            {isDir ? (
              isOpen ? (
                <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRight size={14} className="shrink-0 text-muted-foreground" />
              )
            ) : (
              <span className="w-[14px] shrink-0" />
            )}
            {!isDir && fileIcon(entry.name)}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </button>
          {isDir && isOpen && renderTree(entry.path, depth + 1)}
        </div>
      )
    })}
      </>
    )
  }

  if (!root || !data.device?.online) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
        {zh ? "请先选择在线设备和工作区。" : "Select an online device and workspace first."}
      </div>
    )
  }

  const rootEntry: Entry = { name: rootName, path: root, type: "directory", size: 0 }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden text-foreground">
      {/* Workspace Path & Actions */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border/70 px-2.5 select-none">
        <span className="truncate text-[11px] font-medium text-muted-foreground" title={root}>
          {rootName}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title={zh ? "新建文件" : "New File"}
            onClick={() => startCreating("file", root)}
          >
            <FilePlus size={13} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title={zh ? "新建文件夹" : "New Folder"}
            onClick={() => startCreating("folder", root)}
          >
            <FolderPlus size={13} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title={zh ? "搜索文件" : "Search Files"}
            onClick={() => {
              setSearchOpen((v) => !v)
              if (searchOpen) setSearch("")
            }}
          >
            <Search size={13} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title={zh ? "折叠全部文件夹" : "Collapse Folders"}
            onClick={() => setExpandedDirs({})}
          >
            <FolderMinus size={13} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title={zh ? "刷新资源管理器" : "Refresh Explorer"}
            onClick={() => void loadDirectory(root)}
          >
            <RefreshCw size={13} className={loadingPaths[root] ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>

      {/* Multi-select action bar */}
      {selectedPaths.length > 1 && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-1 border-b border-border/70 bg-primary/10 px-2.5 text-[11px]">
          <span className="truncate font-medium text-foreground">
            {zh ? `已选 ${selectedPaths.length} 项` : `${selectedPaths.length} selected`}
          </span>
          <div className="flex items-center gap-1">
            {data.addFileToPrompt && (
              <button
                type="button"
                onClick={() => {
                  selectedPaths.forEach((p) => data.addFileToPrompt?.(p))
                  success(zh ? `已引用 ${selectedPaths.length} 个路径到对话` : `Added ${selectedPaths.length} paths to prompt`)
                }}
                className="rounded px-1.5 py-0.5 text-primary hover:bg-primary/15"
              >
                {zh ? "引用到对话" : "Add to chat"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedPaths([])}
              className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {zh ? "取消" : "Clear"}
            </button>
          </div>
        </div>
      )}

      {/* Optional inline search input */}
      {searchOpen && (
        <div className="shrink-0 border-b border-border/70 px-2 py-1.5">
          <div className="relative flex items-center">
            <Search size={13} className="pointer-events-none absolute left-2 text-muted-foreground" />
            <input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-7 w-full rounded border border-border bg-background pl-7 pr-2 text-xs outline-none focus:border-ring"
              placeholder={zh ? "搜索项目文件..." : "Search project files..."}
            />
          </div>
        </div>
      )}

      {/* VS Code Tree Container */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {search.trim().length >= 2 ? (
          (searchEntries ?? []).length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              {zh ? "无匹配文件" : "No matching files"}
            </div>
          ) : (
            (searchEntries ?? []).map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => (entry.type === "directory" ? toggleDirectory(entry) : void readFile(entry))}
                onContextMenu={(e) => handleContextMenu(e, entry)}
                className={cn(
                  "flex h-7 w-full min-w-0 items-center gap-2 px-2.5 text-left text-xs",
                  selectedPath === entry.path ? "bg-primary/20 ring-1 ring-inset ring-primary/70" : "hover:bg-muted/60",
                )}
              >
                {fileIcon(entry.name)}
                <span className="truncate font-medium">{entry.name}</span>
                <span className="truncate text-[11px] text-muted-foreground">
                  {relativeToRoot(root, entry.path)}
                </span>
              </button>
            ))
          )
        ) : (
          <>
            {/* Workspace Root Section Row */}
            <button
              type="button"
              onClick={() => setRootExpanded((v) => !v)}
              onContextMenu={(e) => handleContextMenu(e, rootEntry)}
              className="flex h-6 w-full items-center gap-1 px-1.5 text-left text-xs font-semibold tracking-wide text-foreground hover:bg-muted/50 select-none"
            >
              {rootExpanded ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
              <span className="truncate">{rootName}</span>
            </button>
            {rootExpanded && renderTree(root, 1)}
          </>
        )}
      </div>

      {/* VS Code Context Menu */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl select-none"
        >
          <button
            type="button"
            onClick={() => {
              const dir =
                contextMenu.entry.type === "directory"
                  ? contextMenu.entry.path
                  : parentDir(contextMenu.entry.path, root)
              setContextMenu(null)
              startCreating("file", dir)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <FilePlus size={13} />
              {zh ? "新建文件..." : "New File..."}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const dir =
                contextMenu.entry.type === "directory"
                  ? contextMenu.entry.path
                  : parentDir(contextMenu.entry.path, root)
              setContextMenu(null)
              startCreating("folder", dir)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <FolderPlus size={13} />
              {zh ? "新建文件夹..." : "New Folder..."}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry.path
              setContextMenu(null)
              void openLocal("open_file_manager", target)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <FolderOpen size={13} />
              {zh ? "打开所在的文件夹" : "Reveal in File Explorer"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const dir =
                contextMenu.entry.type === "directory"
                  ? contextMenu.entry.path
                  : parentDir(contextMenu.entry.path, root)
              setContextMenu(null)
              window.dispatchEvent(
                new CustomEvent("veloce:sidebar-open-tab", {
                  detail: { type: "terminal", label: zh ? "终端" : "Terminal", cwd: dir },
                }),
              )
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <TerminalSquare size={13} />
              {zh ? "在集成终端中打开" : "Open in Integrated Terminal"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry.path
              setContextMenu(null)
              void openLocal("open_vscode", target)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <MonitorUp size={13} />
              {zh ? "在 VS Code 中打开" : "Open in VS Code"}
            </span>
          </button>

          <div className="my-1 h-px bg-border" />

          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry.path
              setContextMenu(null)
              data.addFileToPrompt?.(target)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <MessageSquarePlus size={13} />
              {contextMenu.entry.type === "directory"
                ? zh
                  ? "将文件夹添加到聊天"
                  : "Add Folder to Chat"
                : zh
                  ? "将文件添加到聊天"
                  : "Add File to Chat"}
            </span>
          </button>

          <div className="my-1 h-px bg-border" />

          <button
            type="button"
            onClick={() => {
              setClipboard({ entry: contextMenu.entry, mode: "cut" })
              setContextMenu(null)
              success(zh ? `已剪切 ${contextMenu.entry.name}` : `Cut ${contextMenu.entry.name}`)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <Copy size={13} />
              {zh ? "剪切" : "Cut"}
            </span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+X</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setClipboard({ entry: contextMenu.entry, mode: "copy" })
              setContextMenu(null)
              success(zh ? `已复制 ${contextMenu.entry.name}` : `Copied ${contextMenu.entry.name}`)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <Copy size={13} />
              {zh ? "复制" : "Copy"}
            </span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+C</span>
          </button>
          <button
            type="button"
            disabled={!clipboard}
            onClick={() => {
              const dir =
                contextMenu.entry.type === "directory"
                  ? contextMenu.entry.path
                  : parentDir(contextMenu.entry.path, root)
              setContextMenu(null)
              void pasteEntryInto(dir)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            <span className="flex items-center gap-2">
              <FilePlus size={13} />
              {zh ? "粘贴" : "Paste"}
            </span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+V</span>
          </button>

          <div className="my-1 h-px bg-border" />

          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry.path
              setContextMenu(null)
              copyText(target)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <Copy size={13} />
              {zh ? "复制路径" : "Copy Path"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const rel = relativeToRoot(root, contextMenu.entry.path)
              setContextMenu(null)
              copyText(rel)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2">
              <Copy size={13} />
              {zh ? "复制相对路径" : "Copy Relative Path"}
            </span>
          </button>
        </div>
      )}

      {/* Monaco Editor Dialog */}
      <Dialog
        open={Boolean(editor)}
        onOpenChange={(open) => {
          if (!open) {
            setEditor(null)
            setOpenPath(null)
          }
        }}
      >
        <DialogContent className="max-w-5xl overflow-hidden bg-popover p-0 text-popover-foreground">
          <DialogHeader className="border-b px-5 py-3">
            <DialogTitle className="truncate font-mono text-sm">{openPath}</DialogTitle>
          </DialogHeader>
          {editor && (
            <Editor
              height="65vh"
              path={editor.path}
              value={editor.content}
              theme={resolvedTheme === "dark" ? "vs-dark" : "vs"}
              onChange={(value) => setEditor({ ...editor, content: value ?? "", dirty: true })}
              onMount={(instance) => instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save())}
              options={{ minimap: { enabled: false }, wordWrap: "on", automaticLayout: true }}
            />
          )}
          {editor && (
            <DialogFooter className="border-t bg-popover px-5 py-3">
              <Button
                variant="outline"
                onClick={() => {
                  setEditor(null)
                  setOpenPath(null)
                }}
              >
                <X size={15} />
                {zh ? "关闭" : "Close"}
              </Button>
              <Button disabled={!editor.dirty} onClick={() => void save()} className="gap-1">
                <Save size={15} />
                {zh ? "保存" : "Save"}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function apiError(cause: unknown, fallback: string) {
  return (cause as { response?: { data?: { error?: string } } }).response?.data?.error || fallback
}
