import { useEffect, useRef, useState } from "react"
import Editor, { loader } from "@monaco-editor/react"
import * as monaco from "monaco-editor"
import { Clipboard, Copy, RefreshCw, Save, Scissors, Search, Sparkles } from "lucide-react"
import { api, Button, useI18n, useTheme, useToast } from "@velocelab/dashboard/frontend"

loader.config({ monaco })

function toHexColor(raw: string, fallback: string): string {
  const value = raw.trim()
  if (!value) return fallback
  if (typeof document === "undefined") return fallback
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
  const themeName = isDark ? "veloce-dark" : "veloce-light"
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

interface EditorTarget {
  deviceId: string
  workspacePath: string
  filePath: string
}

function parseTargetFromPath(rawPath: string): EditorTarget | null {
  const queryIdx = rawPath.indexOf("?")
  if (queryIdx < 0) return null
  const params = new URLSearchParams(rawPath.slice(queryIdx + 1))
  const deviceId = params.get("device_id") || ""
  const workspacePath = params.get("workspace_path") || ""
  const filePath = params.get("path") || ""
  if (!deviceId || !workspacePath || !filePath) return null
  return { deviceId, workspacePath, filePath }
}

function readTargetFromActiveTab(tabPath?: string): EditorTarget | null {
  if (tabPath) {
    const parsed = parseTargetFromPath(tabPath)
    if (parsed) return parsed
  }
  if (typeof window === "undefined") return null
  try {
    const activeId = window.sessionStorage.getItem("veloce-framework-active-tab") || ""
    const rawTabs = window.sessionStorage.getItem("veloce-framework-editor-tabs")
    const tabs: Array<{ id: string; path: string }> = rawTabs ? JSON.parse(rawTabs) : []
    const activeTab = tabs.find((t) => t.id === activeId)
    const rawPath = activeTab?.path || `${window.location.pathname}${window.location.search}`
    return parseTargetFromPath(rawPath)
  } catch {
    return null
  }
}

function draftStorageKey(t: EditorTarget): string {
  return `veloce-editor-draft:${t.deviceId}:${t.workspacePath}:${t.filePath}`
}

export default function FileEditorPage({
  tabPath,
  tabId,
  isActive = true,
}: {
  tabPath?: string
  tabId?: string
  isActive?: boolean
} = {}) {
  const { language } = useI18n()
  const { resolvedTheme } = useTheme()
  const { success, error } = useToast()
  const zh = language === "zh"

  const [target, setTarget] = useState<EditorTarget | null>(() => readTargetFromActiveTab(tabPath))
  const [content, setContent] = useState("")
  const [dirty, setDirty] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState("")
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)

  useEffect(() => {
    if (!menuPos) return
    const close = () => setMenuPos(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuPos(null)
    }
    window.addEventListener("click", close)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("click", close)
      window.removeEventListener("keydown", onKey)
    }
  }, [menuPos])

  // Lock target on initial mount (each editor tab now stays mounted independently)
  useEffect(() => {
    if (target) return
    const next = readTargetFromActiveTab(tabPath)
    if (next) setTarget(next)
  }, [target, tabPath])

  const loadFile = async (t: EditorTarget, ignoreDraft = false) => {
    setLoading(true)
    setLoadError("")
    try {
      if (ignoreDraft) {
        try {
          window.localStorage.removeItem(draftStorageKey(t))
        } catch {
          // ignore
        }
      } else {
        try {
          const savedDraft = window.localStorage.getItem(draftStorageKey(t))
          if (savedDraft !== null) {
            setContent(savedDraft)
            setDirty(true)
            setLoading(false)
            return
          }
        } catch {
          // ignore
        }
      }
      const res = (
        await api.get("/explorer/read", {
          params: {
            device_id: t.deviceId,
            workspace_path: t.workspacePath,
            path: t.filePath,
          },
        })
      ).data
      setContent(String(res?.content ?? ""))
      setDirty(false)
    } catch (cause) {
      const msg =
        (cause as { response?: { data?: { error?: string } } }).response?.data?.error ||
        (zh ? "文件无法编辑，可能是二进制文件" : "This file cannot be edited; it may be binary")
      setLoadError(msg)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (target) void loadFile(target)
  }, [target?.deviceId, target?.workspacePath, target?.filePath])

  useEffect(() => {
    if (!tabId) return
    window.dispatchEvent(
      new CustomEvent("veloce:framework-tab-dirty", {
        detail: { tabId, dirty },
      }),
    )
  }, [tabId, dirty])

  // Wire menubar Edit(E) commands directly into the active/focused Monaco editor instance
  useEffect(() => {
    const onMenubarEdit = (event: Event) => {
      const editor = editorRef.current
      const domNode = editor?.getDomNode()
      if (!editor || !domNode || domNode.offsetParent === null) return
      if (!isActive && !editor.hasTextFocus()) return
      const cmd = (event as CustomEvent<{ command?: string }>).detail?.command
      if (!cmd) return
      event.preventDefault()
      editor.focus()
      if (cmd === "undo") {
        editor.trigger("menubar", "undo", null)
      } else if (cmd === "redo") {
        editor.trigger("menubar", "redo", null)
      } else if (cmd === "cut") {
        void editor.getAction("editor.action.clipboardCutAction")?.run()
      } else if (cmd === "copy") {
        void editor.getAction("editor.action.clipboardCopyAction")?.run()
      } else if (cmd === "selectAll") {
        void editor.getAction("editor.action.selectAll")?.run()
      } else if (cmd === "find") {
        void editor.getAction("actions.find")?.run()
      } else if (cmd === "replace") {
        void editor.getAction("editor.action.startFindReplaceAction")?.run()
      } else if (cmd === "paste") {
        void navigator.clipboard
          ?.readText()
          .then((text) => {
            if (!text) return
            const sel = editor.getSelection()
            if (sel) {
              editor.executeEdits("menubar", [{ range: sel, text, forceMoveMarkers: true }])
            } else {
              editor.trigger("menubar", "type", { text })
            }
          })
          .catch(() => {
            void editor.getAction("editor.action.clipboardPasteAction")?.run()
          })
      }
    }
    window.addEventListener("veloce:menubar-edit", onMenubarEdit)
    return () => window.removeEventListener("veloce:menubar-edit", onMenubarEdit)
  }, [isActive])

  const save = async () => {
    if (!target || saving) return
    setSaving(true)
    try {
      await api.post("/explorer/write", {
        device_id: target.deviceId,
        workspace_path: target.workspacePath,
        path: target.filePath,
        content,
      })
      try {
        window.localStorage.removeItem(draftStorageKey(target))
      } catch {
        // ignore
      }
      setDirty(false)
      success(zh ? "文件已保存" : "File saved")
    } catch (cause) {
      const msg =
        (cause as { response?: { data?: { error?: string } } }).response?.data?.error ||
        (zh ? "保存失败" : "Save failed")
      error(msg)
    } finally {
      setSaving(false)
    }
  }

  if (!target) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        {zh ? "请在右侧资源管理器中选择要编辑的文件" : "Select a file from the Explorer to edit"}
      </div>
    )
  }

  const relativePath = target.filePath.startsWith(`${target.workspacePath.replace(/\/+$/, "")}/`)
    ? target.filePath.slice(target.workspacePath.replace(/\/+$/, "").length + 1)
    : target.filePath

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      {/* VS Code Breadcrumb + Save Toolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-background px-3 text-xs select-none">
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-muted-foreground">
          <span className="truncate text-foreground/90" title={target.filePath}>
            {relativePath}
          </span>
          {dirty && (
            <span
              className="h-2 w-2 shrink-0 rounded-full bg-primary"
              title={zh ? "未保存的更改" : "Unsaved changes"}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            disabled={loading}
            onClick={() => void loadFile(target, true)}
            title={zh ? "重新加载文件" : "Reload file"}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs"
            disabled={!dirty || saving}
            onClick={() => void save()}
            title={zh ? "保存 (Ctrl+S)" : "Save (Ctrl+S)"}
          >
            <Save size={13} />
            <span>{zh ? "保存" : "Save"}</span>
          </Button>
        </div>
      </div>

      {/* Full-height Monaco Editor */}
      <div
        className="min-h-0 flex-1 overflow-hidden"
        onContextMenu={(e) => {
          e.preventDefault()
          const menuW = 216
          const menuH = 290
          setMenuPos({
            x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
            y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
          })
        }}
      >
        {loading ? (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            {zh ? "加载中..." : "Loading..."}
          </div>
        ) : loadError ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
            {loadError}
          </div>
        ) : (
          <Editor
            height="100%"
            path={target.filePath}
            value={content}
            theme={applyGlobalMonacoTheme(resolvedTheme === "dark")}
            beforeMount={() => {
              applyGlobalMonacoTheme(resolvedTheme === "dark")
            }}
            onChange={(value) => {
              const nextVal = value ?? ""
              setContent(nextVal)
              setDirty(true)
              if (target) {
                try {
                  window.localStorage.setItem(draftStorageKey(target), nextVal)
                } catch {
                  // ignore
                }
              }
            }}
            onMount={(instance) => {
              editorRef.current = instance
              monaco.editor.setTheme(applyGlobalMonacoTheme(resolvedTheme === "dark"))
              instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save())
            }}
            options={{
              contextmenu: false,
              minimap: { enabled: false },
              wordWrap: "off",
              automaticLayout: true,
              fontSize: 13,
            }}
          />
        )}
      </div>

      {/* Custom Theme-Aware Editor Context Menu */}
      {menuPos && (
        <div
          style={{ left: menuPos.x, top: menuPos.y }}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-52 rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-xl select-none"
        >
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              const sel = ed.getSelection()
              const text = sel ? ed.getModel()?.getValueInRange(sel) || "" : ""
              if (text) {
                void navigator.clipboard?.writeText(text).catch(() => undefined)
                ed.executeEdits("context-cut", [{ range: sel!, text: "" }])
              }
              ed.focus()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Scissors size={13} />{zh ? "剪切" : "Cut"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+X</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              const sel = ed.getSelection()
              const text = sel ? ed.getModel()?.getValueInRange(sel) || "" : ""
              if (text) void navigator.clipboard?.writeText(text).catch(() => undefined)
              ed.focus()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Copy size={13} />{zh ? "复制" : "Copy"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+C</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              void navigator.clipboard?.readText().then((text) => {
                const sel = ed.getSelection()
                if (sel && text) ed.executeEdits("context-paste", [{ range: sel, text }])
                ed.focus()
              }).catch(() => undefined)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Clipboard size={13} />{zh ? "粘贴" : "Paste"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+V</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              const model = ed?.getModel()
              if (ed && model) {
                ed.setSelection(model.getFullModelRange())
                ed.focus()
              }
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span>{zh ? "全选" : "Select All"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+A</span>
          </button>

          <div className="my-1 h-px bg-border" />

          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              ed.focus()
              void ed.getAction("actions.find")?.run()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Search size={13} />{zh ? "查找" : "Find"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+F</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              ed.focus()
              void ed.getAction("editor.action.startFindReplaceAction")?.run()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Search size={13} />{zh ? "替换" : "Replace"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+H</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              const ed = editorRef.current
              if (!ed) return
              ed.focus()
              void ed.getAction("editor.action.formatDocument")?.run()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Sparkles size={13} />{zh ? "格式化文档" : "Format Document"}</span>
            <span className="font-mono text-[10px] opacity-70">Shift+Alt+F</span>
          </button>

          <div className="my-1 h-px bg-border" />

          <button
            type="button"
            disabled={!dirty || saving}
            onClick={() => {
              setMenuPos(null)
              void save()
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            <span className="flex items-center gap-2"><Save size={13} />{zh ? "保存" : "Save"}</span>
            <span className="font-mono text-[10px] opacity-70">Ctrl+S</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null)
              navigator.clipboard?.writeText(target.filePath).then(() => success(zh ? "已复制路径" : "Path copied")).catch(() => undefined)
            }}
            className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left hover:bg-primary hover:text-primary-foreground"
          >
            <span className="flex items-center gap-2"><Copy size={13} />{zh ? "复制文件路径" : "Copy File Path"}</span>
          </button>
        </div>
      )}
    </div>
  )
}
