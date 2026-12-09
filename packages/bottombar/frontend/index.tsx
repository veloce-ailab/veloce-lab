import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Maximize2, Minimize2, PanelBottomClose, PanelBottomOpen, Plus, X } from "lucide-react"
import { api, Button, DashboardSlot, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"

let open = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const snapshot = () => open
function useOpen() {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
function setOpen(next: boolean) {
  if (open === next) return
  open = next
  listeners.forEach((listener) => listener())
}

const DOCK_MIME = "application/x-veloce-dock-tab"
const EDITOR_TAB_MIME = "application/x-veloce-tab"
const DOCK_STORAGE_KEY = "veloce-dock-placements"
const HEIGHT_STORAGE_KEY = "veloce-bottombar-height"
const DEFAULT_HEIGHT = 260
const MIN_HEIGHT = 150

type DockLocation = "right" | "bottom" | "editor"
type DockedTab = { id: string; type: string; label: string; state?: Record<string, unknown> }

function dockIdFromEditorPath(tabPath?: string): string {
  if (!tabPath) return ""
  const [clean, query] = tabPath.split("?")
  if (clean !== "/chat/dock-panel" || !query) return ""
  return new URLSearchParams(query).get("dock_id") || ""
}

function readStoredHeight(): number {
  if (typeof window === "undefined") return DEFAULT_HEIGHT
  try {
    const raw = Number(window.localStorage.getItem(HEIGHT_STORAGE_KEY))
    if (Number.isFinite(raw) && raw >= MIN_HEIGHT) return raw
  } catch {
    // ignore storage errors
  }
  return DEFAULT_HEIGHT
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

function useIsDesktopViewport(): boolean {
  const [desktop, setDesktop] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 768px)").matches,
  )
  useEffect(() => {
    if (typeof window === "undefined") return
    const mq = window.matchMedia("(min-width: 768px)")
    const onChange = () => setDesktop(mq.matches)
    onChange()
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  return desktop
}

export interface BottomBarPanelItem {
  id: string
  label: string
  labelZh?: string
  icon?: string
  order?: number
  badge?: string | number
}

type BottomBarProps = Record<string, unknown> & { session?: { id?: string } }

function BottomBarToggle(props: Record<string, unknown>) {
  const visible = useOpen()
  const isDesktopViewport = useIsDesktopViewport()
  const { language } = useI18n()
  if (!isDesktopViewport) return null
  if (!(props as BottomBarProps).session?.id) return null
  const label =
    language === "zh"
      ? visible
        ? "收起底栏"
        : "底栏"
      : visible
        ? "Close bottom panel"
        : "Bottom panel"
  return (
    <Button
      variant="ghost"
      size="icon"
      className="hidden h-8 w-8 md:inline-flex"
      onClick={() => setOpen(!open)}
      aria-label={label}
      title={label}
      aria-expanded={visible}
      aria-controls="chat-bottom-panel"
    >
      {visible ? <PanelBottomClose size={17} /> : <PanelBottomOpen size={17} />}
    </Button>
  )
}

interface SidebarSyncDetail {
  sessionID: string
  tabs: DockedTab[]
  placements: Record<string, DockLocation>
  ready: boolean
  updateTab?: (id: string, state: Record<string, unknown>, label?: string) => Promise<void>
  closeTab?: (id: string) => Promise<void>
  createTab?: (
    type: string,
    label: string,
    state?: Record<string, unknown>,
    requestedID?: string,
    targetLocation?: DockLocation,
  ) => Promise<string>
}

function BottomBar(data: Record<string, unknown>) {
  const sessionID = (data as BottomBarProps).session?.id || ""
  const visible = useOpen()
  const isDesktopViewport = useIsDesktopViewport()
  const { language } = useI18n()
  const zh = language === "zh"

  const [panels, setPanels] = useState<BottomBarPanelItem[]>([])
  const [syncedTabs, setSyncedTabs] = useState<DockedTab[]>([])
  const [placements, setPlacements] = useState<Record<string, DockLocation>>(readDockPlacements)
  const [tabsReady, setTabsReady] = useState(false)
  const handlersRef = useRef<Pick<SidebarSyncDetail, "updateTab" | "closeTab" | "createTab">>({})
  const [activePanel, setActivePanel] = useState("")
  const [adding, setAdding] = useState(false)
  const [height, setHeight] = useState<number>(readStoredHeight)
  const [maximized, setMaximized] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null)

  useEffect(() => {
    let active = true
    void api
      .get("/bottombar/panels")
      .then(({ data: result }) => {
        if (!active) return
        const list: BottomBarPanelItem[] = Array.isArray(result?.panels) ? result.panels : []
        setPanels(list)
        setActivePanel((current) => current || list[0]?.id || "")
      })
      .catch(() => {
        if (active) setPanels([])
      })
    return () => {
      active = false
    }
  }, [])

  // Subscribe to tabs synced from @velocelab/sidebar so dragged tabs work natively here
  useEffect(() => {
    const onTabsSync = (event: Event) => {
      const detail = (event as CustomEvent<SidebarSyncDetail>).detail
      if (!detail || detail.sessionID !== sessionID) return
      setSyncedTabs(Array.isArray(detail.tabs) ? detail.tabs : [])
      setPlacements(detail.placements || readDockPlacements())
      setTabsReady(Boolean(detail.ready))
      handlersRef.current = {
        updateTab: detail.updateTab,
        closeTab: detail.closeTab,
        createTab: detail.createTab,
      }
    }
    const onMoveTab = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; target?: DockLocation }>).detail
      if (!detail?.id || !detail?.target) return
      setPlacements((prev) => ({ ...prev, [detail.id!]: detail.target! }))
      if (detail.target === "bottom") {
        setOpen(true)
        setActivePanel(detail.id)
      }
    }
    window.addEventListener("veloce:sidebar-tabs-sync", onTabsSync)
    window.addEventListener("veloce:dock-move-tab", onMoveTab)
    return () => {
      window.removeEventListener("veloce:sidebar-tabs-sync", onTabsSync)
      window.removeEventListener("veloce:dock-move-tab", onMoveTab)
    }
  }, [sessionID])

  const bottomTabs = useMemo(
    () => syncedTabs.filter((tab) => placements[tab.id] === "bottom"),
    [syncedTabs, placements],
  )

  useEffect(() => {
    if (!activePanel) {
      const first = bottomTabs[0]?.id || panels[0]?.id || ""
      if (first) setActivePanel(first)
      return
    }
    const stillExists =
      bottomTabs.some((t) => t.id === activePanel) || panels.some((p) => p.id === activePanel)
    if (!stillExists) {
      setActivePanel(bottomTabs[0]?.id || panels[0]?.id || "")
    }
  }, [activePanel, bottomTabs, panels])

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
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ panelId?: string }>).detail
      setOpen(true)
      if (detail?.panelId) setActivePanel(detail.panelId)
    }
    const onToggle = () => setOpen(!open)
    const onMaximize = () => {
      setOpen(true)
      setMaximized((current) => !current)
    }
    const onCreateTabEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; label?: string }>).detail
      if (!detail?.type) return
      void createBottomTab(detail.type, detail.label || detail.type)
    }
    window.addEventListener("veloce:bottombar-open", onOpen)
    window.addEventListener("veloce:bottombar-toggle", onToggle)
    window.addEventListener("veloce:bottombar-maximize", onMaximize)
    window.addEventListener("veloce:bottombar-create-tab", onCreateTabEvent)
    return () => {
      window.removeEventListener("veloce:bottombar-open", onOpen)
      window.removeEventListener("veloce:bottombar-toggle", onToggle)
      window.removeEventListener("veloce:bottombar-maximize", onMaximize)
      window.removeEventListener("veloce:bottombar-create-tab", onCreateTabEvent)
    }
  }, [])

  const createBottomTab = async (type: string, label: string) => {
    setOpen(true)
    const id = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const nextPlacements = { ...readDockPlacements(), [id]: "bottom" as DockLocation }
    try {
      window.localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify(nextPlacements))
    } catch {
      // ignore
    }
    setPlacements(nextPlacements)
    window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", { detail: { id, target: "bottom" } }))
    const createdId = (await handlersRef.current.createTab?.(type, label, {}, id, "bottom")) || id
    setActivePanel(createdId)
  }

  const startResize = (event: React.MouseEvent<HTMLDivElement>) => {
    if (maximized) return
    event.preventDefault()
    dragRef.current = { startY: event.clientY, startHeight: height }
    const onMove = (moveEvent: MouseEvent) => {
      if (!dragRef.current) return
      const maxH = Math.max(MIN_HEIGHT, Math.round(window.innerHeight * 0.72))
      const next = Math.min(
        maxH,
        Math.max(
          MIN_HEIGHT,
          dragRef.current.startHeight + (dragRef.current.startY - moveEvent.clientY),
        ),
      )
      setHeight(next)
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  useEffect(() => {
    try {
      window.localStorage.setItem(HEIGHT_STORAGE_KEY, String(height))
    } catch {
      // ignore
    }
  }, [height])

  if (!sessionID || !isDesktopViewport) return null

  const activeDockedTab = bottomTabs.find((tab) => tab.id === activePanel)
  const slotData = {
    ...data,
    activePanel,
    panels,
    onSelectPanel: setActivePanel,
    onClose: () => setOpen(false),
  }
  const dockedTabData = {
    ...data,
    activeTab: activeDockedTab?.id || "",
    tabs: bottomTabs,
    activeTabState: activeDockedTab?.state ?? {},
    onSelectTab: setActivePanel,
    onCreateTab: handlersRef.current.createTab,
    onUpdateTab: handlersRef.current.updateTab,
    onCloseTab: handlersRef.current.closeTab,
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
            detail: { id: payload.id, target: "bottom", beforeId },
          }))
          if (payload.editorTabId) {
            window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", {
              detail: { tabId: payload.editorTabId },
            }))
          }
          return
        }
      } catch {
        // ignore invalid payload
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
            detail: { id: existingDockId, target: "bottom", beforeId },
          }))
          window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", {
            detail: { tabId: tab.id },
          }))
          return
        }
        setOpen(true)
        const id = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
        const nextPlacements = { ...readDockPlacements(), [id]: "bottom" as DockLocation }
        try {
          window.localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify(nextPlacements))
        } catch {
          // ignore
        }
        setPlacements(nextPlacements)
        void handlersRef.current
          .createTab?.(
            "editor-embed",
            tab.title || tab.path,
            { path: tab.path, kind: tab.kind || "page", resourceKey: tab.resourceKey || tab.id },
            id,
            "bottom",
          )
          .then(() => {
            setActivePanel(id)
            window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", { detail: { id, target: "bottom", beforeId } }))
            window.dispatchEvent(new CustomEvent("veloce:framework-close-tab", { detail: { tabId: tab.id } }))
          })
      } catch {
        // ignore invalid editor payload
      }
    }
  }

  return (
    <section
      id="chat-bottom-panel"
      aria-label={zh ? "底栏" : "Bottom Panel"}
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
      }}
      onDrop={(e) => handleDrop(e)}
      style={maximized ? { height: "100%" } : { height }}
      className={`${visible ? "hidden md:flex" : "hidden"} w-full shrink-0 flex-col overflow-hidden border-t border-border bg-sidebar text-sidebar-foreground transition-colors ${
        maximized ? "absolute inset-0 z-30 border-t-0" : ""
      } ${dragOver ? "ring-2 ring-inset ring-primary/70" : ""}`}
    >
      {/* Top VS Code sash resize handle */}
      {!maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={zh ? "调整底栏高度" : "Resize bottom panel"}
          onMouseDown={startResize}
          className="h-[3px] w-full shrink-0 cursor-row-resize bg-transparent transition-colors hover:bg-primary/50"
        />
      )}

      {/* VS Code style panel header + draggable tabs */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/80 px-2.5 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist">
          {bottomTabs.map((tab) => {
            const isActive = activePanel === tab.id
            return (
              <span
                key={tab.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DOCK_MIME, JSON.stringify({ id: tab.id, source: "bottom", tab }))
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
                title={zh ? "拖动可排序或移回右侧栏" : "Drag to reorder or move back to right sidebar"}
                className={`group relative flex h-9 shrink-0 cursor-grab items-center gap-1 pl-2 pr-1 text-[11px] font-semibold uppercase tracking-wider active:cursor-grabbing transition-colors ${
                  isActive
                    ? "text-foreground after:absolute after:right-1 after:bottom-0 after:left-1 after:h-[2px] after:bg-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActivePanel(tab.id)}
                  className="max-w-[140px] truncate"
                >
                  {tab.label}
                </button>
                {handlersRef.current.closeTab && (
                  <button
                    type="button"
                    aria-label={zh ? "关闭标签页" : "Close tab"}
                    title={zh ? "关闭标签页" : "Close tab"}
                    onClick={() => void handlersRef.current.closeTab?.(tab.id)}
                    className={`rounded p-0.5 transition-opacity hover:bg-muted ${
                      isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100"
                    }`}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            )
          })}

          {panels.map((item) => {
            const isActive = activePanel === item.id
            const title = zh ? item.labelZh || item.label : item.label
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActivePanel(item.id)}
                className={`relative flex h-9 shrink-0 items-center gap-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
                  isActive
                    ? "text-foreground after:absolute after:right-1 after:bottom-0 after:left-1 after:h-[2px] after:bg-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{title}</span>
                {item.badge !== undefined && item.badge !== "" && (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                    {item.badge}
                  </span>
                )}
              </button>
            )
          })}

          <DashboardSlot
            name="chat.bottombar.tabs"
            scope="/chat"
            data={slotData}
            className="flex items-center gap-1"
          />
          {handlersRef.current.createTab && (
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              title={zh ? "新建底栏标签页" : "New bottom panel tab"}
              aria-label={zh ? "新建底栏标签页" : "New bottom panel tab"}
              className={`ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground ${adding ? "bg-muted text-foreground" : ""}`}
            >
              <Plus size={14} />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <DashboardSlot
            name="chat.bottombar.actions"
            scope="/chat"
            data={slotData}
            className="flex items-center gap-0.5"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={
              maximized
                ? zh
                  ? "还原底栏大小"
                  : "Restore panel size"
                : zh
                  ? "最大化底栏"
                  : "Maximize panel"
            }
            title={
              maximized
                ? zh
                  ? "还原底栏大小"
                  : "Restore panel size"
                : zh
                  ? "最大化底栏"
                  : "Maximize panel"
            }
            onClick={() => setMaximized((current) => !current)}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={zh ? "关闭底栏" : "Close bottom panel"}
            title={zh ? "关闭底栏" : "Close bottom panel"}
            onClick={() => setOpen(false)}
          >
            <X size={14} />
          </Button>
        </div>
      </div>

      {/* Panel body */}
      <div
        className={`flex min-h-0 flex-1 flex-col bg-background ${
          !adding && activeDockedTab?.type === "terminal" ? "overflow-hidden p-0" : "overflow-auto p-2.5"
        }`}
      >
        {adding ? (
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">
              {zh ? "选择要在底栏新建的面板" : "Choose a panel to open in the bottom bar"}
            </div>
            <DashboardSlot
              name="chat.sidebar.tab-types"
              scope="/chat"
              data={{
                ...slotData,
                onCreateTab: (type: string, label: string) => {
                  setAdding(false)
                  void createBottomTab(type, label)
                },
              }}
              className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4"
            />
          </div>
        ) : activeDockedTab && tabsReady ? (
          <DashboardSlot
            name="chat.sidebar.tab-content"
            scope="/chat"
            data={dockedTabData}
            className="flex min-h-0 flex-1 flex-col gap-2"
          />
        ) : (
          <DashboardSlot
            name="chat.bottombar.panels"
            scope="/chat"
            data={slotData}
            className="flex min-h-0 flex-1 flex-col"
          />
        )}
        {!activeDockedTab && panels.length === 0 && (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            {zh
              ? "可将右侧栏的任意标签（如终端、源代码管理等）拖放至此停靠"
              : "Drag any tab from the right sidebar here to dock it in the bottom panel"}
          </div>
        )}
      </div>
    </section>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("frame.bottom-panel", BottomBar, "bottombar.chat", 0, "/chat")
  ctx.slot("chat.toolbar.sidebar", BottomBarToggle, "bottombar.toggle", -5, "/chat")
  ctx.paletteCommand({
    id: "bottombar.toggle",
    category: (lang) => (lang === "zh" ? "底栏" : "Bottom Panel"),
    title: (lang) => (lang === "zh" ? "打开/收起底栏" : "Toggle bottom panel"),
    keywords: ["bottombar", "panel", "bottom", "底栏", "底部面板"],
    icon: PanelBottomOpen,
    run: () => setOpen(!open),
    order: 32,
  })
  ctx.paletteCommand({
    id: "bottombar.maximize",
    category: (lang) => (lang === "zh" ? "底栏" : "Bottom Panel"),
    title: (lang) => (lang === "zh" ? "最大化/还原底栏" : "Maximize/restore bottom panel"),
    keywords: ["bottombar", "maximize", "底栏", "最大化"],
    icon: Maximize2,
    run: () => {
      window.dispatchEvent(new CustomEvent("veloce:bottombar-maximize"))
    },
    order: 33,
  })
}
