import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Maximize2, Minimize2, PanelRightClose, PanelRightOpen, Plus, X } from "lucide-react"
import { api, Button, DashboardSlot, pageForPath, ResizableSidebar, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"

let open = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const snapshot = () => open
function useOpen() { return useSyncExternalStore(subscribe, snapshot, snapshot) }
function setOpen(next: boolean) {
  if (open === next) return
  open = next
  listeners.forEach((listener) => listener())
}

const DOCK_MIME = "application/x-veloce-dock-tab"
const EDITOR_TAB_MIME = "application/x-veloce-tab"
const DOCK_STORAGE_KEY = "veloce-dock-placements"

type DockLocation = "right" | "bottom" | "editor"
type Tab = { id: string; type: string; label: string; state?: Record<string, unknown> }
type SidebarProps = Record<string, unknown> & { session?: { id?: string } }

interface DockBridgeSnapshot {
  sessionID: string
  tabs: Tab[]
  data: Record<string, unknown>
  ready: boolean
  selectTab: (id: string) => void
  createTab: (
    type: string,
    label: string,
    state?: Record<string, unknown>,
    requestedID?: string,
    targetLocation?: DockLocation,
  ) => Promise<string>
  updateTab: (id: string, state: Record<string, unknown>, label?: string) => Promise<void>
  closeTab: (id: string) => Promise<void>
}

let dockBridgeState: DockBridgeSnapshot = {
  sessionID: "",
  tabs: [],
  data: {},
  ready: false,
  selectTab: () => undefined,
  createTab: async () => "",
  updateTab: async () => undefined,
  closeTab: async () => undefined,
}
const dockBridgeListeners = new Set<() => void>()
const subscribeDockBridge = (listener: () => void) => {
  dockBridgeListeners.add(listener)
  return () => { dockBridgeListeners.delete(listener) }
}
const getDockBridgeSnapshot = () => dockBridgeState
function publishDockBridge(next: DockBridgeSnapshot) {
  dockBridgeState = next
  dockBridgeListeners.forEach((listener) => listener())
}
function useDockBridge() {
  return useSyncExternalStore(subscribeDockBridge, getDockBridgeSnapshot, getDockBridgeSnapshot)
}

function dockIdFromEditorPath(tabPath?: string): string {
  if (!tabPath) return ""
  const [clean, query] = tabPath.split("?")
  if (clean !== "/chat/dock-panel" || !query) return ""
  return new URLSearchParams(query).get("dock_id") || ""
}

function readDockPlacements(): Record<string, DockLocation> {
  if (typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(DOCK_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

function writeDockPlacement(tabId: string, target: DockLocation) {
  if (typeof window === "undefined") return
  try {
    const map = readDockPlacements()
    map[tabId] = target
    window.localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // ignore storage errors
  }
}

function SidebarToggle(_props: Record<string, unknown>) {
  const visible = useOpen()
  const { language } = useI18n()
  const label = language === "zh" ? (visible ? "收起右侧栏" : "右侧栏") : (visible ? "Close secondary side bar" : "Secondary side bar")
  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-8 w-8"
      onClick={() => setOpen(!open)}
      aria-label={label}
      title={label}
      aria-expanded={visible}
      aria-controls="chat-right-sidebar"
    >
      {visible ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
    </Button>
  )
}

function Sidebar(data: Record<string, unknown>) {
  const sessionID = "__global__"
  const visible = useOpen()
  const { language } = useI18n()
  const zh = language === "zh"

  const [activeTab, setActiveTab] = useState("home")
  const [tabs, setTabs] = useState<Tab[]>([])
  const [placements, setPlacements] = useState<Record<string, DockLocation>>(readDockPlacements)
  const [ready, setReady] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    if (!visible) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      setOpen(false)
    }
    window.addEventListener("keydown", closeOnEscape)
    return () => window.removeEventListener("keydown", closeOnEscape)
  }, [visible])

  useEffect(() => {
    let active = true
    setTabs([]); setActiveTab("home"); setReady(false)
    if (!sessionID) return () => { active = false }
    void api.get("/sidebar/tabs", { params: { session_id: sessionID } }).then(({ data: result }) => {
      if (!active) return
      setTabs(Array.isArray(result.tabs) ? result.tabs : [])
      setActiveTab(result.activeTab || "home")
    }).catch(() => { if (active) { setTabs([]); setActiveTab("home") } }).finally(() => { if (active) setReady(true) })
    return () => { active = false }
  }, [sessionID])

  const rightTabs = useMemo(
    () => tabs.filter((tab) => (placements[tab.id] || "right") === "right"),
    [tabs, placements],
  )

  const selectTab = (id: string) => {
    setActiveTab(id)
    if (sessionID) void api.put("/sidebar/tabs/active", { session_id: sessionID, active_tab: id })
  }

  const createTab = async (
    type: string,
    label: string,
    state: Record<string, unknown> = {},
    requestedID?: string,
    targetLocation: DockLocation = "right",
  ) => {
    const ctxData = latestDataRef.current as {
      device?: { id?: string; name?: string; os?: string }
      session?: { connector_workspace_path?: string }
    }
    const nextState: Record<string, unknown> = {
      ...(ctxData.device?.id ? { deviceId: ctxData.device.id, deviceName: ctxData.device.name, deviceOS: ctxData.device.os } : {}),
      ...(ctxData.session?.connector_workspace_path ? { workspacePath: ctxData.session.connector_workspace_path } : {}),
      ...state,
    }
    let tab: Tab
    try {
      const { data: created } = await api.post("/sidebar/tabs", { id: requestedID, session_id: sessionID, type, label, state: nextState })
      tab = created
    } catch {
      tab = { id: requestedID || `dock-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type, label, state: nextState }
    }
    writeDockPlacement(tab.id, targetLocation)
    setPlacements((prev) => ({ ...prev, [tab.id]: targetLocation }))
    setTabs((current) => [...current, tab])
    if (targetLocation === "right") setActiveTab(tab.id)
    return tab.id as string
  }

  const updateTab = async (id: string, state: Record<string, unknown>, label?: string) => {
    if (!sessionID) return
    const { data: updated } = await api.put(`/sidebar/tabs/${encodeURIComponent(id)}`, { session_id: sessionID, state, label })
    setTabs((current) => current.map((tab) => tab.id === id ? updated : tab))
  }

  const closeTab = async (id: string) => {
    const index = rightTabs.findIndex((tab) => tab.id === id)
    await api.delete(`/sidebar/tabs/${encodeURIComponent(id)}`, { params: { session_id: sessionID } })
    setTabs((current) => current.filter((tab) => tab.id !== id))
    if (activeTab === id) {
      const fallback = rightTabs[index - 1]?.id ?? rightTabs[index + 1]?.id ?? "home"
      selectTab(fallback)
    }
  }

  const latestDataRef = useRef(data)
  latestDataRef.current = data
  const handlersRef = useRef({ selectTab, createTab, updateTab, closeTab })
  handlersRef.current = { selectTab, createTab, updateTab, closeTab }

  // Broadcast live tabs and handlers only when structural tab state changes (never on every Chat render)
  useEffect(() => {
    publishDockBridge({
      sessionID,
      tabs,
      data: latestDataRef.current,
      ready,
      selectTab: (id) => handlersRef.current.selectTab(id),
      createTab: (...args) => handlersRef.current.createTab(...args),
      updateTab: (...args) => handlersRef.current.updateTab(...args),
      closeTab: (...args) => handlersRef.current.closeTab(...args),
    })
    window.dispatchEvent(new CustomEvent("veloce:sidebar-tabs-sync", {
      detail: {
        sessionID,
        tabs,
        placements,
        ready,
        updateTab: (...args: Parameters<typeof updateTab>) => handlersRef.current.updateTab(...args),
        closeTab: (...args: Parameters<typeof closeTab>) => handlersRef.current.closeTab(...args),
        createTab: (...args: Parameters<typeof createTab>) => handlersRef.current.createTab(...args),
      },
    }))
  }, [sessionID, tabs, placements, ready])

  // Listen to cross-panel dock moves and tab open events
  useEffect(() => {
    const onMoveTab = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; target?: DockLocation; beforeId?: string }>).detail
      if (!detail?.id || !detail?.target) return
      writeDockPlacement(detail.id, detail.target)
      setPlacements((prev) => ({ ...prev, [detail.id!]: detail.target! }))
      if (detail.beforeId && detail.beforeId !== detail.id) {
        setTabs((current) => {
          const fromIdx = current.findIndex((t) => t.id === detail.id)
          const toIdx = current.findIndex((t) => t.id === detail.beforeId)
          if (fromIdx < 0 || toIdx < 0) return current
          const next = [...current]
          const [moved] = next.splice(fromIdx, 1)
          next.splice(toIdx, 0, moved)
          return next
        })
      }
      if (detail.target === "right") {
        setOpen(true)
        selectTab(detail.id)
      } else if (activeTab === detail.id) {
        const remaining = tabs.filter((t) => t.id !== detail.id && (placements[t.id] || "right") === "right")
        selectTab(remaining[0]?.id || "home")
      }
    }
    const onCloseDockTab = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail
      if (!detail?.id) return
      void closeTab(detail.id)
    }
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; label?: string }>).detail
      if (!detail?.type) return
      if (!sessionID) {
        setOpen(true)
        return
      }
      const existing = tabs.find((tab) => tab.type === detail.type)
      if (existing) {
        const loc = placements[existing.id] || "right"
        if (loc === "bottom") {
          window.dispatchEvent(new CustomEvent("veloce:bottombar-open", { detail: { panelId: existing.id } }))
        } else if (loc === "editor") {
          window.dispatchEvent(
            new CustomEvent("veloce:framework-open-tab", {
              detail: {
                path: `/chat/dock-panel?dock_id=${encodeURIComponent(existing.id)}&type=${encodeURIComponent(existing.type)}`,
                title: existing.label,
              },
            }),
          )
        } else {
          setOpen(true)
          selectTab(existing.id)
        }
      } else {
        setOpen(true)
        void createTab(detail.type, detail.label || detail.type)
      }
    }
    const onToggleFullscreen = () => {
      setOpen(true)
      setFullscreen((current) => !current)
    }
    window.addEventListener("veloce:dock-move-tab", onMoveTab)
    window.addEventListener("veloce:dock-close-tab", onCloseDockTab)
    window.addEventListener("veloce:sidebar-open-tab", onOpenTab)
    window.addEventListener("veloce:sidebar-toggle-fullscreen", onToggleFullscreen)
    return () => {
      window.removeEventListener("veloce:dock-move-tab", onMoveTab)
      window.removeEventListener("veloce:dock-close-tab", onCloseDockTab)
      window.removeEventListener("veloce:sidebar-open-tab", onOpenTab)
      window.removeEventListener("veloce:sidebar-toggle-fullscreen", onToggleFullscreen)
    }
  }, [sessionID, tabs, placements, activeTab])

  if (!visible) return null

  const active = rightTabs.find((tab) => tab.id === activeTab)
  const effectiveActiveTab = active ? activeTab : (activeTab === "new" ? "new" : "home")
  const tabData = {
    ...data,
    activeTab: effectiveActiveTab,
    tabs: rightTabs,
    activeTabState: active?.state ?? {},
    onSelectTab: selectTab,
    onCreateTab: createTab,
    onUpdateTab: updateTab,
    onCloseTab: closeTab,
  }

  const handleDragOver = (event: React.DragEvent) => {
    const types = event.dataTransfer.types
    if (!types.includes(DOCK_MIME) && !types.includes(EDITOR_TAB_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    if (!dragOver) setDragOver(true)
  }

  const handleDrop = (event: React.DragEvent, beforeId?: string) => {
    event.preventDefault()
    setDragOver(false)
    const rawDock = event.dataTransfer.getData(DOCK_MIME)
    if (rawDock) {
      try {
        const payload = JSON.parse(rawDock) as { id?: string; editorTabId?: string }
        if (payload?.id) {
          window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", {
            detail: { id: payload.id, target: "right", beforeId },
          }))
          if (payload.editorTabId) {
            window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", {
              detail: { tabId: payload.editorTabId },
            }))
          }
          return
        }
      } catch {
        // ignore invalid dock payload
      }
    }
    const rawEditor = event.dataTransfer.getData(EDITOR_TAB_MIME)
    if (rawEditor) {
      try {
        const payload = JSON.parse(rawEditor) as {
          tab?: { id?: string; path?: string; kind?: string; title?: string; resourceKey?: string }
        }
        const tab = payload?.tab
        if (!tab?.id || !tab?.path) return
        const existingDockId = dockIdFromEditorPath(tab.path)
        if (existingDockId) {
          window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", {
            detail: { id: existingDockId, target: "right", beforeId },
          }))
          window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", {
            detail: { tabId: tab.id },
          }))
          return
        }
        setOpen(true)
        void createTab(
          "editor-embed",
          tab.title || tab.path,
          { path: tab.path, kind: tab.kind || "page", resourceKey: tab.resourceKey || tab.id },
          undefined,
          "right",
        ).then((createdId) => {
          if (createdId) {
            window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", {
              detail: { tabId: tab.id },
            }))
          }
        })
      } catch {
        // ignore invalid editor tab payload
      }
    }
  }

  return (
    <ResizableSidebar
      storageKey="chat-workspace"
      side="right"
      defaultWidth={380}
      minWidth={260}
      maxWidth={960}
      resizable={!fullscreen}
      style={fullscreen ? { width: "100%" } : undefined}
      className={
        fullscreen
          ? "absolute inset-0 z-40 flex h-full w-full"
          : "flex h-full min-h-0 shrink-0 max-w-[85vw]"
      }
    >
      <aside
        id="chat-right-sidebar"
        aria-label={zh ? "右侧栏" : "Secondary Side Bar"}
        onDragOver={handleDragOver}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
        onDrop={(e) => handleDrop(e)}
        className={`flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border bg-sidebar text-sidebar-foreground transition-colors ${
          dragOver ? "ring-2 ring-inset ring-primary/70" : ""
        }`}
      >
        {/* VS Code Secondary Side Bar Header */}
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/80 px-3 select-none">
          <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {zh ? "辅助侧边栏" : "Secondary Side Bar"}
          </span>
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={fullscreen ? (zh ? "还原右侧栏" : "Restore secondary side bar") : (zh ? "最大化右侧栏" : "Maximize secondary side bar")}
              title={fullscreen ? (zh ? "还原右侧栏" : "Restore secondary side bar") : (zh ? "最大化右侧栏" : "Maximize secondary side bar")}
              onClick={() => setFullscreen((current) => !current)}
            >
              {fullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={zh ? "关闭右侧栏" : "Close secondary side bar"}
              title={zh ? "关闭右侧栏" : "Close secondary side bar"}
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </Button>
          </div>
        </div>

        {/* VS Code Draggable Tab Strip */}
        <div
          className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/80 bg-background/40 px-2 select-none"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveActiveTab === "home"}
            onClick={() => selectTab("home")}
            className={`relative flex h-9 shrink-0 items-center px-2.5 text-xs font-medium transition-colors ${
              effectiveActiveTab === "home"
                ? "text-foreground after:absolute after:right-1 after:bottom-0 after:left-1 after:h-[2px] after:bg-primary"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {zh ? "主页" : "Home"}
          </button>

          {rightTabs.map((tab) => {
            const isActive = effectiveActiveTab === tab.id
            return (
              <span
                key={tab.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DOCK_MIME, JSON.stringify({ id: tab.id, source: "right", tab }))
                  e.dataTransfer.effectAllowed = "move"
                  window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: true } }))
                }}
                onDragEnd={() => {
                  window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: false } }))
                }}
                onDragOver={handleDragOver}
                onDrop={(e) => {
                  e.stopPropagation()
                  handleDrop(e, tab.id)
                }}
                title={zh ? "拖动可排序或移至底栏" : "Drag to reorder or move to bottom panel"}
                className={`group relative flex h-9 shrink-0 cursor-grab items-center gap-1 pl-2.5 pr-1.5 text-xs font-medium active:cursor-grabbing transition-colors ${
                  isActive
                    ? "text-foreground after:absolute after:right-1 after:bottom-0 after:left-1 after:h-[2px] after:bg-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <button type="button" role="tab" aria-selected={isActive} onClick={() => selectTab(tab.id)} className="max-w-[120px] truncate">
                  {tab.label}
                </button>
                <button
                  type="button"
                  aria-label={zh ? "关闭标签页" : "Close tab"}
                  title={zh ? "关闭标签页" : "Close tab"}
                  onClick={() => void closeTab(tab.id)}
                  className={`rounded p-0.5 transition-opacity hover:bg-muted ${isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100"}`}
                >
                  <X size={12} />
                </button>
              </span>
            )
          })}

          <button
            type="button"
            role="tab"
            aria-selected={effectiveActiveTab === "new"}
            aria-label={zh ? "新建标签页" : "New tab"}
            title={zh ? "新建标签页" : "New tab"}
            onClick={() => selectTab("new")}
            className={`relative ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded transition-colors ${
              effectiveActiveTab === "new"
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            }`}
          >
            <Plus size={14} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-background p-2.5">
          <DashboardSlot name="chat.sidebar.panels" scope="/chat" data={tabData} className={effectiveActiveTab === "home" ? "flex min-h-0 flex-col gap-3" : "hidden"} />
          <DashboardSlot name="chat.sidebar.tab-types" scope="/chat" data={tabData} className={effectiveActiveTab === "new" ? "flex min-h-0 flex-col gap-2" : "hidden"} />
          {ready && <DashboardSlot name="chat.sidebar.tab-content" scope="/chat" data={tabData} className={effectiveActiveTab !== "home" && effectiveActiveTab !== "new" ? "flex min-h-0 flex-1 flex-col gap-3" : "hidden"} />}
        </div>
      </aside>
    </ResizableSidebar>
  )
}

/** Renders a regular editor/settings page when docked inside Right Sidebar or Bottom Bar. */
function EmbeddedEditorTabContent(data: Record<string, unknown>) {
  const tabs = Array.isArray(data.tabs) ? (data.tabs as Tab[]) : []
  const activeTab = typeof data.activeTab === "string" ? data.activeTab : ""
  const current = tabs.find((tab) => tab.id === activeTab)
  if (!current || current.type !== "editor-embed") return null
  const tabPath = typeof current.state?.path === "string" ? current.state.path : ""
  const tabKind = typeof current.state?.kind === "string" ? current.state.kind : "page"
  if (!tabPath) return null
  const cleanPath = tabPath.split("?")[0]
  const page =
    tabKind === "settings"
      ? pageForPath("settings", cleanPath)
      : pageForPath("chat", cleanPath)
  const Comp = page?.component as React.ComponentType<{ tabPath?: string; tabId?: string; isPrimaryPane?: boolean; isActive?: boolean }> | undefined
  if (!Comp) return null
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-auto">
      <Comp tabPath={tabPath} tabId={`dock:${current.id}`} isPrimaryPane={false} isActive />
    </div>
  )
}

/** Renders a sidebar/bottombar dock panel inside a main Editor Group tab. */
function DockPanelEditorPage({ tabPath }: { tabPath?: string } = {}) {
  const { language } = useI18n()
  const zh = language === "zh"
  const bridge = useDockBridge()
  const dockId = dockIdFromEditorPath(tabPath)
  const tab = bridge.tabs.find((item) => item.id === dockId)

  if (!dockId || !tab) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        {zh ? "该停靠面板当前会话不可用或已关闭" : "This docked panel is unavailable in the current session"}
      </div>
    )
  }

  const panelData = {
    ...bridge.data,
    activeTab: tab.id,
    tabs: [tab],
    activeTabState: tab.state ?? {},
    onSelectTab: bridge.selectTab,
    onCreateTab: bridge.createTab,
    onUpdateTab: bridge.updateTab,
    onCloseTab: bridge.closeTab,
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto bg-background p-3">
      <DashboardSlot
        name="chat.sidebar.tab-content"
        scope="/chat"
        data={panelData}
        className="flex min-h-0 flex-1 flex-col gap-3"
      />
    </div>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("frame.right-sidebar", Sidebar, "sidebar.chat", 0, "/chat")
  ctx.slot("chat.toolbar.sidebar", SidebarToggle, "sidebar.toggle", 0, "/chat")
  ctx.slot("chat.sidebar.tab-content", EmbeddedEditorTabContent, "sidebar.editor-embed", 5, "/chat")
  ctx.page({
    frame: "chat",
    path: "/chat/dock-panel",
    component: DockPanelEditorPage,
    layout: "full",
    minimumPermissionLevel: 10,
  })
  ctx.paletteCommand({
    id: "sidebar.toggle",
    category: (lang) => (lang === "zh" ? "右侧栏" : "Sidebar"),
    title: (lang) => (lang === "zh" ? "打开/收起右侧栏" : "Toggle secondary side bar"),
    keywords: ["sidebar", "tools", "panel", "工具栏", "侧边栏", "右侧栏"],
    icon: PanelRightOpen,
    run: () => setOpen(!open),
    order: 30,
  })
  ctx.paletteCommand({
    id: "sidebar.fullscreen",
    category: (lang) => (lang === "zh" ? "右侧栏" : "Sidebar"),
    title: (lang) => (lang === "zh" ? "切换右侧栏最大化" : "Toggle secondary side bar maximize"),
    keywords: ["sidebar", "fullscreen", "maximize", "全屏", "最大化", "右侧栏"],
    icon: Maximize2,
    run: () => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-toggle-fullscreen"))
    },
    order: 31,
  })
}
