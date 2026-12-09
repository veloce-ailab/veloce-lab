import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import {
  Bot,
  Check,
  Eye,
  EyeOff,
  Home,
  LayoutTemplate,
  Maximize,
  Minimize2,
  PanelBottom,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PanelTop,
  Plus,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  Terminal,
  UserCircle,
  X,
} from "lucide-react"
import {
  api,
  apiURL,
  Button,
  cn,
  DashboardSlot,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  frameHome,
  Input,
  isDesktopTarget,
  nav,
  navItemForPath,
  navItemLabel,
  navSections,
  pageForPath,
  paletteCommands,
  subscribeExtensions,
  useI18n,
  type DashboardContext,
  type DashboardNavItem,
} from "@velocelab/dashboard/frontend"

interface EditorTab {
  id: string
  kind: "home" | "settings" | "page"
  path: string
  title: string
}

const TAB_CHANNEL_NAME = "veloce-framework-tabs"
const TAB_DND_MIME = "application/x-veloce-tab"

const EDITOR_TABS_KEY = "veloce-framework-editor-tabs"
const ACTIVE_TAB_KEY = "veloce-framework-active-tab"
const LAYOUT_PREFS_KEY = "veloce-framework-layout-prefs"
const LEFT_SIDEBAR_WIDTH_KEY = "veloce-framework-left-sidebar-width"
const DEFAULT_LEFT_WIDTH = 264
const MIN_LEFT_WIDTH = 200
const MAX_LEFT_WIDTH = 520

interface WorkbenchLayoutPrefs {
  showMenuBar: boolean
  showActivityBar: boolean
  showStatusBar: boolean
  primarySidebarSide: "left" | "right"
}

const DEFAULT_LAYOUT_PREFS: WorkbenchLayoutPrefs = {
  showMenuBar: true,
  showActivityBar: true,
  showStatusBar: true,
  primarySidebarSide: "left",
}

function readLayoutPrefs(): WorkbenchLayoutPrefs {
  if (typeof window === "undefined") return DEFAULT_LAYOUT_PREFS
  try {
    const raw = window.localStorage.getItem(LAYOUT_PREFS_KEY)
    if (!raw) return DEFAULT_LAYOUT_PREFS
    const parsed = JSON.parse(raw)
    return {
      showMenuBar: parsed?.showMenuBar !== false,
      showActivityBar: parsed?.showActivityBar !== false,
      showStatusBar: parsed?.showStatusBar !== false,
      primarySidebarSide: parsed?.primarySidebarSide === "right" ? "right" : "left",
    }
  } catch {
    return DEFAULT_LAYOUT_PREFS
  }
}

function readStoredTabs(): EditorTab[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.sessionStorage.getItem(EDITOR_TABS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed
          .filter((item) => item && typeof item.id === "string" && typeof item.path === "string")
          .map((item) => ({
            ...item,
            kind: item.kind === "chat" ? "home" : item.kind,
          }))
      : []
  } catch {
    return []
  }
}

function readStoredLeftWidth(): number {
  if (typeof window === "undefined") return DEFAULT_LEFT_WIDTH
  try {
    const raw = Number(window.localStorage.getItem(LEFT_SIDEBAR_WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= MIN_LEFT_WIDTH && raw <= MAX_LEFT_WIDTH) return raw
  } catch {
    // ignore
  }
  return DEFAULT_LEFT_WIDTH
}

/**
 * Renders whatever plugins registered under the "settings" frame without
 * knowing about any specific settings plugin.
 */
function EmbeddedSettingsView({ initialPath }: { initialPath?: string }) {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const sections = useMemo(() => navSections("settings"), [])
  const fallbackPath = sections[0]?.items[0]?.path || ""
  const [activePath, setActivePath] = useState(
    initialPath && initialPath.startsWith("/settings/") ? initialPath : fallbackPath,
  )

  const currentPage = useMemo(
    () => (activePath ? pageForPath("settings", activePath) : undefined),
    [activePath],
  )
  const PageComponent = currentPage?.component
  const isFullLayout = currentPage?.layout === "full"

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background">
      <aside className="flex w-52 shrink-0 flex-col overflow-y-auto border-r border-border bg-sidebar/50 py-3 select-none">
        <div className="mb-2 flex items-center gap-2 px-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <SettingsIcon size={13} />
          <span>{zh ? "设置" : "Settings"}</span>
        </div>
        <div className="space-y-4 px-2">
          {sections.map((section) => {
            const sectionLabel = section.labelKey ? t(section.labelKey) : section.label || section.id
            return (
              <div key={section.id} className="space-y-0.5">
                <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                  {sectionLabel}
                </div>
                {section.items.map((item) => {
                  const Icon = item.icon
                  const isActive = activePath === item.path
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActivePath(item.path)}
                      className={cn(
                        "relative flex h-8 w-full min-w-0 items-center gap-2 rounded px-2.5 text-left text-[13px] transition-colors",
                        isActive
                          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-1 before:left-0 before:w-[2px] before:bg-primary"
                          : "text-foreground/75 hover:bg-muted/70 hover:text-foreground",
                      )}
                    >
                      {Icon && <Icon size={14} className="shrink-0 opacity-80" />}
                      <span className="truncate">{navItemLabel(item, t)}</span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </aside>

      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", isFullLayout ? "overflow-hidden" : "overflow-y-auto p-6")}>
        {isFullLayout ? (
          PageComponent ? (
            <div className="h-full min-h-0 w-full min-w-0 overflow-hidden">
              <PageComponent />
            </div>
          ) : null
        ) : (
          <div className="mx-auto w-full max-w-4xl">
            {PageComponent ? (
              <PageComponent />
            ) : (
              <div className="py-12 text-center text-sm text-muted-foreground">
                {zh ? "暂无可用设置项" : "No settings available"}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function WorkbenchSidebar({
  open,
  setOpen,
  showActivityBar,
  side,
  activeTabPath,
  onOpenTab,
  onOpenSettings,
  isSettingsTabActive,
  hasSettings,
  homePath,
}: {
  open: boolean
  setOpen: (next: boolean) => void
  showActivityBar: boolean
  side: "left" | "right"
  activeTabPath: string
  onOpenTab: (path: string, title?: string) => void
  onOpenSettings: () => void
  isSettingsTabActive: boolean
  hasSettings: boolean
  homePath: string
}) {
  const { t, language } = useI18n()
  const [, refresh] = useState(0)
  useEffect(() => subscribeExtensions(() => refresh((v) => v + 1)), [])
  const { data: me } = useQuery<{ username?: string; email?: string; avatar_url?: string }>({
    queryKey: ["me"],
    queryFn: async () => (await api.get("/user/me")).data,
  })
  const userLabel = me?.username || me?.email || "User"
  const userInitials = userLabel.trim().slice(0, 2).toUpperCase()

  const sections = navSections("chat")
  const flatItems = sections.filter((s) => s.id === "direct").flatMap((s) => s.items)
  const submenus = sections.filter((s) => s.id !== "direct" && s.items.length > 0)

  const [activeView, setActiveView] = useState<string>("home")
  const [width, setWidth] = useState<number>(readStoredLeftWidth)
  const [resizing, setResizing] = useState(false)
  const activeSection = submenus.find((s) => s.id === activeView)
  const compact = !open

  useEffect(() => {
    try {
      window.localStorage.setItem(LEFT_SIDEBAR_WIDTH_KEY, String(width))
    } catch {
      // ignore
    }
  }, [width])

  const startResize = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!open) return
    event.preventDefault()
    const startX = event.clientX
    const startW = width
    setResizing(true)
    const onMove = (moveEvent: MouseEvent) => {
      const next = Math.min(MAX_LEFT_WIDTH, Math.max(MIN_LEFT_WIDTH, startW + (moveEvent.clientX - startX)))
      setWidth(next)
    }
    const onUp = () => {
      setResizing(false)
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  const toggleOrSelectView = (viewId: string) => {
    if (activeView === viewId) {
      setOpen(!open)
    } else {
      setActiveView(viewId)
      if (!open) setOpen(true)
    }
  }

  const sectionLabel = (section: { id: string; label?: string; labelKey?: string }) => {
    if (section.label) return section.label
    if (section.labelKey) {
      const translated = t(section.labelKey)
      if (translated !== section.labelKey) return translated
    }
    return section.id
  }

  const activeFlatItem = flatItems.find((item) => item.id === activeView)
  const headerTitle = activeFlatItem
    ? navItemLabel(activeFlatItem, t)
    : activeSection
      ? sectionLabel(activeSection)
      : language === "zh"
        ? "工作区"
        : "Explorer"

  const renderNavItem = (item: DashboardNavItem) => {
    const Icon = item.icon || Bot
    const active = !isSettingsTabActive && (activeTabPath === item.path || activeTabPath.startsWith(`${item.path}/`))
    return (
      <button
        key={item.path}
        type="button"
        onClick={() => onOpenTab(item.path, navItemLabel(item, t))}
        className={cn(
          "relative flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
          active
            ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-primary"
            : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
        )}
      >
        <Icon size={15} className={cn("shrink-0", active ? "text-primary" : "opacity-80")} />
        <span className="flex-1 truncate">{navItemLabel(item, t)}</span>
      </button>
    )
  }

  if (!open && !showActivityBar) return null

  return (
    <aside
      style={{ width: open ? width : 48 }}
      className={cn(
        "relative flex h-full min-h-0 shrink-0 overflow-hidden bg-sidebar text-sidebar-foreground select-none",
        side === "right" ? "flex-row-reverse border-l border-sidebar-border" : "flex-row border-r border-sidebar-border",
        !resizing && "transition-[width] duration-150 ease-out motion-reduce:transition-none",
      )}
    >
      {/* VS Code Activity Bar (48px) */}
      {showActivityBar && (
      <div className={cn("flex w-12 shrink-0 flex-col items-center bg-sidebar py-1.5", side === "right" ? "border-l border-sidebar-border/80" : "border-r border-sidebar-border/80")}>
        <div className="flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
          <button
            type="button"
            title={language === "zh" ? "工作区" : "Explorer"}
            aria-label={language === "zh" ? "工作区" : "Explorer"}
            aria-pressed={!compact && activeView === "home"}
            onClick={() => toggleOrSelectView("home")}
            className={cn(
              "relative flex h-11 w-full items-center justify-center transition-colors",
              !compact && activeView === "home"
                ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
            )}
          >
            <Home size={20} strokeWidth={1.75} />
          </button>

          {flatItems.map((item) => {
            const Icon = item.icon || Bot
            const label = navItemLabel(item, t)
            const isActive = !compact && activeView === item.id
            return (
              <button
                key={item.path}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={isActive}
                onClick={() => toggleOrSelectView(item.id)}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors",
                  isActive
                    ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                    : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
                )}
              >
                <Icon size={20} strokeWidth={1.75} />
              </button>
            )
          })}

          {submenus.map((section) => {
            const firstItem = section.items[0]
            const Icon = firstItem?.icon || Bot
            const label = sectionLabel(section)
            const isActive = !compact && activeView === section.id
            return (
              <button
                key={section.id}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={isActive}
                onClick={() => toggleOrSelectView(section.id)}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors",
                  isActive
                    ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                    : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
                )}
              >
                <Icon size={20} strokeWidth={1.75} />
              </button>
            )
          })}
        </div>

        <div className="mt-auto flex w-full shrink-0 flex-col items-center gap-1 border-t border-sidebar-border/60 pt-1.5">
          <button
            type="button"
            onClick={hasSettings ? onOpenSettings : undefined}
            title={userLabel}
            aria-label={userLabel}
            className="flex h-10 w-full items-center justify-center transition-colors hover:text-sidebar-foreground"
          >
            <span className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border border-sidebar-border bg-muted text-[11px] font-semibold text-foreground">
              {me?.avatar_url ? (
                <img src={apiURL(me.avatar_url)} alt="" className="h-full w-full object-cover" />
              ) : userInitials ? (
                userInitials
              ) : (
                <UserCircle size={18} />
              )}
            </span>
          </button>
          {hasSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label={language === "zh" ? "设置" : "Settings"}
              title={language === "zh" ? "设置" : "Settings"}
              className={cn(
                "relative flex h-10 w-full items-center justify-center transition-colors",
                isSettingsTabActive
                  ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                  : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
              )}
            >
              <SettingsIcon size={19} strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-label={language === "zh" ? (open ? "收起侧边栏" : "展开侧边栏") : open ? "Collapse sidebar" : "Expand sidebar"}
            title={language === "zh" ? (open ? "收起侧边栏" : "展开侧边栏") : open ? "Collapse sidebar" : "Expand sidebar"}
            className="flex h-9 w-full items-center justify-center text-sidebar-foreground/55 transition-colors hover:text-sidebar-foreground"
          >
            {open ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </button>
        </div>
      </div>
      )}

      {/* VS Code Primary Side Bar */}
      <div inert={compact || undefined} className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", compact ? "hidden" : "flex")}>
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-sidebar-border/70 px-3">
          <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-sidebar-foreground/70">
            {headerTitle}
          </span>
        </div>

        {activeFlatItem ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <DashboardSlot
              name="framework.sidebar.view"
              data={{ activeView, item: activeFlatItem, onOpenTab }}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            />
          </div>
        ) : activeSection ? (
          <nav className="min-h-0 flex-1 overflow-y-auto py-1.5">
            <div className="space-y-0.5">{activeSection.items.map((item) => renderNavItem(item))}</div>
            <div className="mt-2 px-2">
              <DashboardSlot name="sidebar.navigation.after" scope="/chat" />
            </div>
          </nav>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {homePath && (
              <div className="shrink-0 p-2.5">
                <button
                  type="button"
                  onClick={() => onOpenTab(`${homePath}?new_session=1`, language === "zh" ? "新建" : "New")}
                  className="flex h-8 w-full items-center justify-center gap-1.5 rounded bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <Plus size={14} />
                  <span className="truncate">{language === "zh" ? "新建" : "New"}</span>
                </button>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
              <DashboardSlot name="sidebar.navigation.before" scope="/chat" />
              <div id="chat-sessions-sidebar-slot" className="min-h-0 flex-1 overflow-hidden" />
              <DashboardSlot name="framework.sidebar.home" data={{ onOpenTab }} />
              <DashboardSlot name="sidebar.navigation.after" scope="/chat" />
            </div>
          </div>
        )}
      </div>

      {open && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={language === "zh" ? "调整左侧栏宽度" : "Resize left sidebar"}
          onMouseDown={startResize}
          className="absolute inset-y-0 right-0 z-20 w-[3px] cursor-col-resize bg-transparent transition-colors hover:bg-primary/50"
        />
      )}
    </aside>
  )
}

function WorkbenchFramework() {
  const location = useLocation()
  const { t, language } = useI18n()
  const [, refresh] = useState(0)
  useEffect(() => subscribeExtensions(() => refresh((v) => v + 1)), [])
  const { data: me } = useQuery<{ username?: string; email?: string; avatar_url?: string }>({
    queryKey: ["me"],
    queryFn: async () => (await api.get("/user/me")).data,
  })
  const userLabel = me?.username || me?.email || "User"
  const userInitials = userLabel.trim().slice(0, 2).toUpperCase()

  const isDesktop = isDesktopTarget()
  const homePath = frameHome("chat", "")
  const hasSettings = navSections("settings").length > 0
  const viewportHeightClass = "h-dvh"
  const [detachedInitialTab] = useState<EditorTab | null>(() => {
    const winName = typeof window !== "undefined" ? window.name || "" : ""
    if (winName.startsWith("veloce_detached_")) {
      try {
        const raw = window.localStorage.getItem(`veloce-detached-tab:${winName}`)
        if (raw) {
          window.localStorage.removeItem(`veloce-detached-tab:${winName}`)
          const parsed = JSON.parse(raw) as EditorTab
          if (parsed && parsed.id && parsed.path) return parsed
        }
      } catch {
        // ignore
      }
      return { id: winName, kind: "home", path: homePath || "/", title: language === "zh" ? "独立窗口" : "Detached" }
    }
    const candidates = [window.location.search, location.search]
    const hashQueryIdx = window.location.hash.indexOf("?")
    if (hashQueryIdx !== -1) candidates.push(window.location.hash.slice(hashQueryIdx))
    for (const search of candidates) {
      const params = new URLSearchParams(search)
      if (params.get("detached") === "1") {
        const tabPath = params.get("tab_path") || homePath || "/"
        const tabKindRaw = params.get("tab_kind")
        const tabKind: EditorTab["kind"] =
          tabKindRaw === "settings" || tabKindRaw === "home" || tabKindRaw === "page" ? tabKindRaw : "page"
        const tabId = params.get("tab_id") || `detached:${tabPath}`
        const tabTitle = params.get("tab_title") || tabPath
        return { id: tabId, kind: tabKind, path: tabPath, title: tabTitle }
      }
    }
    return null
  })
  const isDetachedWindow = Boolean(detachedInitialTab)

  const [editorTabs, setEditorTabs] = useState<EditorTab[]>(() => {
    if (detachedInitialTab) return [detachedInitialTab]
    const stored = readStoredTabs()
    if (stored.length > 0) return stored
    const initialPath = location.pathname === "/" ? homePath : `${location.pathname}${location.search || ""}`
    if (initialPath.startsWith("/settings") && hasSettings) {
      return [{ id: "settings", kind: "settings", path: initialPath, title: language === "zh" ? "设置" : "Settings" }]
    }
    if (initialPath) {
      return [{ id: "home", kind: "home", path: initialPath, title: language === "zh" ? "新建" : "New" }]
    }
    return []
  })
  const [activeEditorTabID, setActiveEditorTabID] = useState<string>(() => {
    if (detachedInitialTab) return detachedInitialTab.id
    const stored = readStoredTabs()
    if (location.pathname.startsWith("/settings") && hasSettings) return "settings"
    try {
      const savedActive = window.sessionStorage.getItem(ACTIVE_TAB_KEY) || ""
      if (savedActive && stored.some((t) => t.id === savedActive)) return savedActive
    } catch {
      // ignore
    }
    return stored[0]?.id || "home"
  })

  useEffect(() => {
    if (isDetachedWindow) return
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_KEY, activeEditorTabID)
    } catch {
      // ignore
    }
  }, [activeEditorTabID, isDetachedWindow])

  // On initial mount, sync restored session tab into Chat so refresh stays on the exact session
  useEffect(() => {
    const initial = editorTabs.find((t) => t.id === activeEditorTabID)
    if (!initial || !homePath || initial.kind === "settings") return
    const cleanPath = initial.path.split("?")[0]
    if (cleanPath.startsWith(`${homePath}/session/`)) {
      const sid = decodeURIComponent(cleanPath.slice(`${homePath}/session/`.length).split("/")[0] || "")
      if (sid) {
        window.dispatchEvent(new CustomEvent("veloce:framework-select-session", { detail: { sessionId: sid } }))
      }
    }
  }, [])

  useEffect(() => {
    if (isDetachedWindow) return
    try {
      window.sessionStorage.setItem(EDITOR_TABS_KEY, JSON.stringify(editorTabs))
    } catch {
      // ignore
    }
  }, [editorTabs, isDetachedWindow])

  const openEditorTab = (path: string, title?: string) => {
    const cleanPath = path.split("?")[0]
    const isHomePath = Boolean(homePath) && (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`))
    const isNewSession = isHomePath && path.includes("new_session=1")
    const tabId = isNewSession
      ? `home:new:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`
      : cleanPath.startsWith(`${homePath}/session/`)
        ? `chat:${cleanPath}`
        : cleanPath === homePath
          ? "home"
          : `page:${path}`
    setEditorTabs((prev) => {
      const existing = prev.find((tab) => tab.id === tabId)
      if (existing) {
        return title && existing.title !== title
          ? prev.map((tab) => (tab.id === tabId ? { ...tab, title, path } : tab))
          : prev
      }
      const item = navItemForPath("chat", cleanPath)
      const fallbackTitle = title || (item ? navItemLabel(item, t) : language === "zh" ? "标签页" : "Tab")
      return [...prev, { id: tabId, kind: isHomePath ? "home" : "page", path, title: fallbackTitle }]
    })
    setActiveEditorTabID(tabId)
    if (isHomePath && homePath) {
      const sid = cleanPath.startsWith(`${homePath}/session/`)
        ? decodeURIComponent(cleanPath.slice(`${homePath}/session/`.length).split("/")[0] || "")
        : ""
      window.dispatchEvent(new CustomEvent("veloce:framework-select-session", { detail: { sessionId: sid } }))
    }
  }

  useEffect(() => {
    const onFrameworkOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; title?: string; sessionId?: string }>).detail
      if (!detail?.path) return
      const path = detail.path
      const cleanPath = path.split("?")[0]
      const isHomePath = Boolean(homePath) && (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`))
      const tabId = cleanPath.startsWith(`${homePath}/session/`)
        ? `chat:${cleanPath}`
        : cleanPath === homePath
          ? "home"
          : `page:${path}`
      setEditorTabs((prev) => {
        const existing = prev.find((tab) => tab.id === tabId)
        if (existing) return existing.path === path ? prev : prev.map((tab) => (tab.id === tabId ? { ...tab, path } : tab))
        const title = detail.title || (detail.sessionId ? `${language === "zh" ? "对话" : "Chat"} ${detail.sessionId.slice(0, 6)}` : language === "zh" ? "新建" : "New")
        return [...prev, { id: tabId, kind: isHomePath ? "home" : "page", path, title }]
      })
      setActiveEditorTabID(tabId)
    }
    const onUpdateTabTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; title?: string }>).detail
      const title = detail?.title?.trim()
      if (!detail?.sessionId || !title || !homePath) return
      const targetId = `chat:${homePath}/session/${encodeURIComponent(detail.sessionId)}`
      setEditorTabs((prev) => {
        let changed = false
        const next = prev.map((tab) => {
          if (tab.id === targetId && tab.title !== title) {
            changed = true
            return { ...tab, title }
          }
          return tab
        })
        return changed ? next : prev
      })
    }
    window.addEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
    window.addEventListener("veloce:framework-update-tab-title", onUpdateTabTitle)
    return () => {
      window.removeEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
      window.removeEventListener("veloce:framework-update-tab-title", onUpdateTabTitle)
    }
  }, [homePath, language])

  const openSettingsTab = () => {
    if (!hasSettings) return
    const title = language === "zh" ? "设置" : "Settings"
    setEditorTabs((prev) => (prev.some((tab) => tab.id === "settings") ? prev : [...prev, { id: "settings", kind: "settings", path: "/settings", title }]))
    setActiveEditorTabID("settings")
  }

  const selectEditorTab = (tab: EditorTab) => {
    setActiveEditorTabID(tab.id)
    if (homePath && tab.kind !== "settings") {
      const cleanPath = tab.path.split("?")[0]
      if (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`)) {
        const sid = cleanPath.startsWith(`${homePath}/session/`)
          ? decodeURIComponent(cleanPath.slice(`${homePath}/session/`.length).split("/")[0] || "")
          : ""
        window.dispatchEvent(new CustomEvent("veloce:framework-select-session", { detail: { sessionId: sid } }))
      }
    }
  }

  const windowIdRef = useRef(`win_${Math.random().toString(36).slice(2)}_${Date.now()}`)
  const tabBarRef = useRef<HTMLDivElement | null>(null)
  const draggedTabRef = useRef<EditorTab | null>(null)
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [dockDropHighlight, setDockDropHighlight] = useState(false)

  const removeTabLocal = (tabId: string) => {
    setEditorTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId)
      const next = prev.filter((t) => t.id !== tabId)
      if (activeEditorTabID === tabId) {
        const fallback = next[idx] ?? next[idx - 1]
        setActiveEditorTabID(fallback?.id || "")
      }
      if (isDetachedWindow && next.length === 0) {
        window.setTimeout(() => window.close(), 30)
      }
      return next
    })
  }

  const buildDetachedTabURL = (tab: EditorTab) => {
    const params = new URLSearchParams({
      detached: "1",
      tab_id: tab.id,
      tab_kind: tab.kind,
      tab_path: tab.path,
      tab_title: tab.title,
    })
    if (isDesktop) {
      return `${window.location.origin}${window.location.pathname}#/?${params.toString()}`
    }
    return `${window.location.origin}/?${params.toString()}`
  }

  const detachTabToWindow = (tab: EditorTab, screenX?: number, screenY?: number) => {
    const width = 960
    const height = 680
    const left = Math.max(0, Math.round((screenX ?? window.screenX + 120) - width / 2))
    const top = Math.max(0, Math.round((screenY ?? window.screenY + 80) - 24))
    const winName = `veloce_detached_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    try {
      window.localStorage.setItem(`veloce-detached-tab:${winName}`, JSON.stringify(tab))
    } catch {
      // ignore
    }
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes`
    const popup = window.open(buildDetachedTabURL(tab), winName, features)
    if (popup) {
      removeTabLocal(tab.id)
    }
  }

  const dockTabToMain = (tab: EditorTab) => {
    if (typeof BroadcastChannel === "undefined") return
    const ch = new BroadcastChannel(TAB_CHANNEL_NAME)
    ch.postMessage({
      type: "dock-tab-to-main",
      sourceWindowId: windowIdRef.current,
      tab,
    })
    ch.close()
    removeTabLocal(tab.id)
  }

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return
    const channel = new BroadcastChannel(TAB_CHANNEL_NAME)
    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type: "tab-transferred"; sourceWindowId: string; tabId: string }
        | { type: "dock-tab-to-main"; sourceWindowId: string; tab: EditorTab }
        | undefined
      if (!msg) return
      if (msg.type === "tab-transferred" && msg.sourceWindowId === windowIdRef.current) {
        removeTabLocal(msg.tabId)
      } else if (msg.type === "dock-tab-to-main" && !isDetachedWindow && msg.tab) {
        setEditorTabs((prev) => (prev.some((t) => t.id === msg.tab.id) ? prev : [...prev, msg.tab]))
        setActiveEditorTabID(msg.tab.id)
        try {
          window.focus()
        } catch {
          // ignore
        }
      }
    }
    return () => channel.close()
  }, [isDetachedWindow, activeEditorTabID])

  const handleTabDragStart = (event: React.DragEvent, tab: EditorTab) => {
    draggedTabRef.current = tab
    setDraggingTabId(tab.id)
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData(
      TAB_DND_MIME,
      JSON.stringify({ sourceWindowId: windowIdRef.current, tab }),
    )
    event.dataTransfer.setData("text/plain", tab.title)
  }

  const handleTabDragOver = (event: React.DragEvent, targetTabId?: string) => {
    if (!event.dataTransfer.types.includes(TAB_DND_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    setDockDropHighlight(true)
    const dragged = draggedTabRef.current
    if (dragged && targetTabId && dragged.id !== targetTabId) {
      setEditorTabs((prev) => {
        const fromIdx = prev.findIndex((t) => t.id === dragged.id)
        const toIdx = prev.findIndex((t) => t.id === targetTabId)
        if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return prev
        const next = [...prev]
        const [moved] = next.splice(fromIdx, 1)
        next.splice(toIdx, 0, moved)
        return next
      })
    }
  }

  const handleTabBarDrop = (event: React.DragEvent) => {
    setDockDropHighlight(false)
    const raw = event.dataTransfer.getData(TAB_DND_MIME)
    if (!raw) return
    event.preventDefault()
    try {
      const payload = JSON.parse(raw) as { sourceWindowId: string; tab: EditorTab }
      if (!payload?.tab || payload.sourceWindowId === windowIdRef.current) return
      setEditorTabs((prev) => (prev.some((t) => t.id === payload.tab.id) ? prev : [...prev, payload.tab]))
      setActiveEditorTabID(payload.tab.id)
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(TAB_CHANNEL_NAME)
        ch.postMessage({
          type: "tab-transferred",
          sourceWindowId: payload.sourceWindowId,
          tabId: payload.tab.id,
        })
        ch.close()
      }
    } catch {
      // ignore
    }
  }

  const handleTabDragEnd = (event: React.DragEvent, tab: EditorTab) => {
    draggedTabRef.current = null
    setDraggingTabId(null)
    setDockDropHighlight(false)
    if (event.dataTransfer.dropEffect !== "none") return
    const barRect = tabBarRef.current?.getBoundingClientRect()
    const outsideBar =
      !barRect ||
      event.clientY > barRect.bottom + 36 ||
      event.clientY < barRect.top - 36 ||
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX > window.innerWidth ||
      event.clientY > window.innerHeight
    if (outsideBar) {
      detachTabToWindow(tab, event.screenX, event.screenY)
    }
  }

  const runDesktopWindowControl = (action: "minimize" | "toggle-maximize" | "close") => {
    const bridge = (window as unknown as {
      veloceDesktop?: { windowControl?: (a: string) => Promise<unknown> }
    }).veloceDesktop
    void bridge?.windowControl?.(action)
  }

  const closeEditorTab = (tabId: string) => {
    setEditorTabs((prev) => {
      const idx = prev.findIndex((tab) => tab.id === tabId)
      const next = prev.filter((tab) => tab.id !== tabId)
      if (activeEditorTabID === tabId) {
        const fallback = next[idx] ?? next[idx - 1]
        if (fallback) {
          setActiveEditorTabID(fallback.id)
          if (homePath && fallback.kind !== "settings") {
            const cleanPath = fallback.path.split("?")[0]
            if (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`)) {
              const sid = cleanPath.startsWith(`${homePath}/session/`)
                ? decodeURIComponent(cleanPath.slice(`${homePath}/session/`.length).split("/")[0] || "")
                : ""
              window.dispatchEvent(new CustomEvent("veloce:framework-select-session", { detail: { sessionId: sid } }))
            }
          }
        } else {
          setActiveEditorTabID("")
        }
      }
      return next
    })
  }

  const activeTab = editorTabs.find((tab) => tab.id === activeEditorTabID) || editorTabs[0]
  const activeTabPath = activeTab ? activeTab.path.split("?")[0] : ""
  const isSettingsTabActive = activeTab?.kind === "settings" && hasSettings
  const isHomeTabActive =
    Boolean(activeTab) &&
    !isSettingsTabActive &&
    Boolean(homePath) &&
    (activeTabPath === homePath || activeTabPath.startsWith(`${homePath}/session/`))

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [layoutPrefs, setLayoutPrefs] = useState<WorkbenchLayoutPrefs>(readLayoutPrefs)
  const [layoutDialogOpen, setLayoutDialogOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const commandTerm = searchQuery.trim().replace(/^>\s*/, "").toLowerCase()

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_PREFS_KEY, JSON.stringify(layoutPrefs))
    } catch {
      // ignore
    }
  }, [layoutPrefs])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (mod && (key === "k" || (event.shiftKey && key === "p"))) {
        event.preventDefault()
        setSearchOpen(true)
      } else if (mod && !event.altKey && !event.shiftKey && key === "b") {
        event.preventDefault()
        setSidebarOpen((v) => !v)
      } else if (mod && event.altKey && key === "b") {
        event.preventDefault()
        const cmd = paletteCommands().find((c) => c.id === "sidebar.toggle")
        void cmd?.run?.({ language, pathname: activeTabPath, navigate: openEditorTab, close: () => undefined })
      } else if (mod && !event.altKey && !event.shiftKey && key === "j") {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent("veloce:bottombar-toggle"))
      } else if (mod && !event.altKey && !event.shiftKey && key === ",") {
        event.preventDefault()
        openSettingsTab()
      } else if (mod && !event.altKey && !event.shiftKey && key === "n" && homePath) {
        event.preventDefault()
        openEditorTab(`${homePath}?new_session=1`, language === "zh" ? "新对话" : "New Chat")
      }
    }
    const onToggleLeft = () => setSidebarOpen((v) => !v)
    const onOpenSearch = () => setSearchOpen(true)
    const onOpenSettingsEvent = () => openSettingsTab()
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("veloce:framework-toggle-left-sidebar", onToggleLeft)
    window.addEventListener("veloce:framework-open-search", onOpenSearch)
    window.addEventListener("veloce:framework-open-settings", onOpenSettingsEvent)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("veloce:framework-toggle-left-sidebar", onToggleLeft)
      window.removeEventListener("veloce:framework-open-search", onOpenSearch)
      window.removeEventListener("veloce:framework-open-settings", onOpenSettingsEvent)
    }
  }, [])

  const filteredCommands = useMemo(() => {
    const resolve = (v: string | ((lang: string) => string) | undefined) =>
      typeof v === "function" ? v(language) : v || ""
    const registered = paletteCommands().map((cmd) => ({
      id: cmd.id,
      title: resolve(cmd.title),
      category: resolve(cmd.category),
      run: () => {
        if (cmd.run) {
          void cmd.run({
            language,
            pathname: activeTabPath,
            navigate: (p) => openEditorTab(p),
            close: () => setSearchOpen(false),
          })
        }
        if (cmd.path) openEditorTab(cmd.path, resolve(cmd.title))
      },
    }))
    const navCmds = nav("chat").map((item) => ({
      id: `nav:${item.path}`,
      title: navItemLabel(item, t),
      category: language === "zh" ? "页面" : "Page",
      run: () => openEditorTab(item.path, navItemLabel(item, t)),
    }))
    const all = [...registered, ...navCmds]
    if (!commandTerm) return all
    return all.filter((c) => `${c.category} ${c.title}`.toLowerCase().includes(commandTerm))
  }, [commandTerm, language, activeTabPath, t])

  const homePage = useMemo(() => (homePath ? pageForPath("chat", homePath) : undefined), [homePath])
  const HomePageComponent = homePage?.component
  const activePage = useMemo(() => {
    if (isSettingsTabActive || isHomeTabActive || !activeTabPath) return undefined
    return pageForPath("chat", activeTabPath)
  }, [isSettingsTabActive, isHomeTabActive, activeTabPath])
  const ActivePageComponent = activePage?.component
  const fullHeight = isSettingsTabActive || isHomeTabActive || activePage?.layout === "full"

  return (
    <div className={cn("flex flex-col overflow-hidden", isDesktop ? "desktop-acrylic-window" : "bg-background", viewportHeightClass)}>
      {/* Persistent full-width Top Bar (hidden in detached windows) */}
      {!isDetachedWindow && (
      <div className={cn("z-30 w-full shrink-0 border-b border-border", !layoutPrefs.showMenuBar && "[&_nav]:hidden")}>
      <DashboardSlot
        name="frame.topbar"
        className="w-full"
        data={{
          frame: "framework",
          leading: (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 md:hidden"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={language === "zh" ? "打开菜单" : "Open menu"}
            >
              {sidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            </Button>
          ),
          center: (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label={language === "zh" ? "命令面板与搜索" : "Command palette & search"}
              title={language === "zh" ? "命令面板与搜索 (Ctrl+K)" : "Command palette & search (Ctrl+K)"}
              className="hidden h-7 w-72 items-center gap-2 rounded-md border border-border/80 bg-muted/40 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-muted/70 hover:text-foreground sm:flex md:w-96"
            >
              <Search size={13} className="shrink-0 opacity-75" />
              <span className="flex-1 truncate text-left">
                {language === "zh" ? "搜索页面与命令..." : "Search pages & commands..."}
              </span>
              <kbd className="rounded border border-border/70 bg-background/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                Ctrl+K
              </kbd>
            </button>
          ),
          actions: (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 sm:hidden"
                onClick={() => setSearchOpen(true)}
                aria-label={language === "zh" ? "搜索" : "Search"}
                title={language === "zh" ? "搜索" : "Search"}
              >
                <Search size={17} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => setLayoutDialogOpen(true)}
                aria-label={language === "zh" ? "自定义布局" : "Customize Layout"}
                title={language === "zh" ? "自定义布局" : "Customize Layout"}
              >
                <LayoutTemplate size={15} />
              </Button>
              <DashboardSlot name="topbar.actions" className="flex items-center gap-3" />
              <div id="chat-header-actions-slot" className="flex items-center gap-1" />
            </>
          ),
        }}
      />
      </div>
      )}

      {/* Persistent Workbench Middle Row */}
      <div className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", layoutPrefs.primarySidebarSide === "right" && "flex-row-reverse")}>
        {!isDetachedWindow && (
        <WorkbenchSidebar
          open={sidebarOpen}
          setOpen={setSidebarOpen}
          showActivityBar={layoutPrefs.showActivityBar}
          side={layoutPrefs.primarySidebarSide}
          activeTabPath={activeTabPath}
          onOpenTab={openEditorTab}
          onOpenSettings={openSettingsTab}
          isSettingsTabActive={isSettingsTabActive}
          hasSettings={hasSettings}
          homePath={homePath}
        />
        )}

        <div data-slot="sidebar-inset" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* VS Code Editor Tab Bar */}
          <div
            ref={tabBarRef}
            onDragOver={(e) => handleTabDragOver(e)}
            onDragLeave={() => setDockDropHighlight(false)}
            onDrop={handleTabBarDrop}
            className={cn(
              "flex h-9 shrink-0 items-center border-b border-border bg-sidebar/60 select-none transition-colors",
              isDetachedWindow && isDesktop && "[-webkit-app-region:drag]",
              dockDropHighlight && "bg-primary/15 ring-1 ring-inset ring-primary/50",
            )}
            role="tablist"
          >
            <div className={cn("flex h-full min-w-0 flex-1 items-center overflow-x-auto", isDetachedWindow && isDesktop && "[-webkit-app-region:no-drag]")}>
            {editorTabs.map((tab) => {
              const isActive = activeEditorTabID === tab.id
              const isBeingDragged = draggingTabId === tab.id
              return (
                <div
                  key={tab.id}
                  data-tab-id={tab.id}
                  draggable
                  onDragStart={(e) => handleTabDragStart(e, tab)}
                  onDragOver={(e) => handleTabDragOver(e, tab.id)}
                  onDragEnd={(e) => handleTabDragEnd(e, tab)}
                  className={cn(
                    "group relative flex h-9 shrink-0 cursor-grab items-center gap-1.5 border-r border-border/60 pl-3 pr-2 text-xs transition-colors active:cursor-grabbing",
                    isActive
                      ? "bg-background font-medium text-foreground before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-primary"
                      : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                    isBeingDragged && "opacity-40",
                  )}
                >
                  <button type="button" role="tab" aria-selected={isActive} onClick={() => selectEditorTab(tab)} className="max-w-[160px] truncate">
                    {tab.title}
                  </button>
                  <button
                    type="button"
                    aria-label={language === "zh" ? "关闭标签页" : "Close tab"}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (isDetachedWindow) {
                        removeTabLocal(tab.id)
                      } else {
                        closeEditorTab(tab.id)
                      }
                    }}
                    className={cn("rounded p-0.5 transition-opacity hover:bg-muted", isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100")}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
            {!isDetachedWindow && homePath && (
              <button
                type="button"
                onClick={() => openEditorTab(`${homePath}?new_session=1`, language === "zh" ? "新建" : "New")}
                title={language === "zh" ? "新建标签" : "New tab"}
                aria-label={language === "zh" ? "新建标签" : "New tab"}
                className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              >
                <Plus size={14} />
              </button>
            )}
            </div>
            {isDetachedWindow && (
              <div className={cn("flex h-full shrink-0 items-center", isDesktop && "[-webkit-app-region:no-drag]")}>
                {activeTab && (
                  <button
                    type="button"
                    onClick={() => dockTabToMain(activeTab)}
                    title={language === "zh" ? "停靠回主窗口" : "Dock back to main window"}
                    aria-label={language === "zh" ? "停靠回主窗口" : "Dock back to main window"}
                    className="flex h-7 items-center gap-1 rounded px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <PanelTop size={13} />
                    <span className="hidden sm:inline">{language === "zh" ? "回到主窗口" : "Dock"}</span>
                  </button>
                )}
                {isDesktop && (
                  <div className="ml-1 flex h-full items-stretch border-l border-border/60">
                    <button
                      type="button"
                      onClick={() => runDesktopWindowControl("minimize")}
                      aria-label={language === "zh" ? "最小化" : "Minimize"}
                      className="flex h-full w-10 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <span className="h-[1px] w-3 bg-current" />
                    </button>
                    <button
                      type="button"
                      onClick={() => runDesktopWindowControl("toggle-maximize")}
                      aria-label={language === "zh" ? "最大化" : "Maximize"}
                      className="flex h-full w-10 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Maximize size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => runDesktopWindowControl("close")}
                      aria-label={language === "zh" ? "关闭" : "Close"}
                      className="flex h-full w-10 items-center justify-center text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground"
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Main Editor Content: keep every open tab mounted (hidden when inactive) so state is preserved */}
          <main className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", fullHeight ? "overflow-hidden bg-background" : "overflow-y-auto bg-muted/20")}>
            {HomePageComponent && (
              <div className={cn("h-full min-h-0 w-full flex-1 overflow-hidden", (!isHomeTabActive || isSettingsTabActive) && "hidden")}>
                <HomePageComponent />
              </div>
            )}
            {editorTabs.map((tab) => {
              const isTabActive = activeTab?.id === tab.id
              if (tab.kind === "settings") {
                if (!hasSettings) return null
                return (
                  <div key={tab.id} className={cn("h-full min-h-0 w-full flex-1 overflow-hidden", !isTabActive && "hidden")}>
                    <EmbeddedSettingsView initialPath={tab.path} />
                  </div>
                )
              }
              const cleanPath = tab.path.split("?")[0]
              const isTabHome = Boolean(homePath) && (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`))
              if (isTabHome) return null
              const page = pageForPath("chat", cleanPath)
              const Comp = page?.component as React.ComponentType<{ tabPath?: string; tabId?: string }> | undefined
              if (!Comp) return null
              const isTabFull = page?.layout === "full"
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "w-full flex-1",
                    isTabFull ? "h-full min-h-0 overflow-hidden" : "min-h-full overflow-y-auto p-4 sm:p-6 lg:p-8",
                    !isTabActive && "hidden",
                  )}
                >
                  <Comp tabPath={tab.path} tabId={tab.id} />
                </div>
              )
            })}
            {editorTabs.length === 0 && (
              <div className="flex flex-1 select-none flex-col items-center justify-center gap-8 p-6 text-muted-foreground">
                <div className="flex flex-col items-center gap-3 opacity-20">
                  <svg width="112" height="112" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                    <path d="M12 16L32 48L52 16" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M24 16L32 30L40 16" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="text-sm font-medium tracking-widest uppercase">Veloce Lab</span>
                </div>
                <div className="grid w-full max-w-xs gap-2 text-xs">
                  {homePath && (
                    <button
                      type="button"
                      onClick={() => openEditorTab(`${homePath}?new_session=1`, language === "zh" ? "新建" : "New")}
                      className="flex items-center justify-between rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Plus size={14} />
                        <span>{language === "zh" ? "新建对话" : "New Chat"}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">Ctrl</kbd>
                        <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">N</kbd>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSearchOpen(true)}
                    className="flex items-center justify-between rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Search size={14} />
                      <span>{language === "zh" ? "显示所有命令" : "Show All Commands"}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">Ctrl</kbd>
                      <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">K</kbd>
                    </span>
                  </button>
                  {hasSettings && (
                    <button
                      type="button"
                      onClick={openSettingsTab}
                      className="flex items-center justify-between rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <SettingsIcon size={14} />
                        <span>{language === "zh" ? "打开设置" : "Open Settings"}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">Ctrl</kbd>
                        <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">,</kbd>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSidebarOpen((open) => !open)}
                    className="flex items-center justify-between rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <PanelLeft size={14} />
                      <span>{language === "zh" ? "切换侧边栏" : "Toggle Sidebar"}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">Ctrl</kbd>
                      <kbd className="rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px]">B</kbd>
                    </span>
                  </button>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>

      {/* Persistent full-width Status Bar (hidden in detached windows) */}
      {!isDetachedWindow && layoutPrefs.showStatusBar && (
        <DashboardSlot name="frame.statusbar" className="w-full shrink-0" data={{ pathname: activeTabPath }} />
      )}

      {/* VS Code Customize Layout Dialog */}
      <Dialog open={layoutDialogOpen} onOpenChange={setLayoutDialogOpen}>
        <DialogContent className="max-w-md overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5 pr-10">
            <span className="text-sm font-medium">{language === "zh" ? "自定义布局" : "Customize Layout"}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title={language === "zh" ? "重置为默认布局" : "Reset layout"}
              onClick={() => {
                setLayoutPrefs(DEFAULT_LAYOUT_PREFS)
                setSidebarOpen(true)
              }}
            >
              <RotateCcw size={14} />
            </Button>
          </div>
          <div className="divide-y divide-border/70 p-2 text-xs">
            {/* Visibility */}
            <div className="space-y-0.5 pb-2">
              <div className="flex items-center justify-between px-2 py-1 text-[11px] text-muted-foreground">
                <span>{language === "zh" ? "可见性" : "Visibility"}</span>
              </div>
              <button
                type="button"
                onClick={() => setLayoutPrefs((p) => ({ ...p, showMenuBar: !p.showMenuBar }))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <LayoutTemplate size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "菜单栏" : "Menu Bar"}</span>
                {layoutPrefs.showMenuBar ? <Eye size={14} className="text-primary" /> : <EyeOff size={14} className="text-muted-foreground/60" />}
              </button>
              <button
                type="button"
                onClick={() => setLayoutPrefs((p) => ({ ...p, showActivityBar: !p.showActivityBar }))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelLeft size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "活动栏" : "Activity Bar"}</span>
                {layoutPrefs.showActivityBar ? <Eye size={14} className="text-primary" /> : <EyeOff size={14} className="text-muted-foreground/60" />}
              </button>
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelLeft size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "主侧栏" : "Primary Side Bar"}</span>
                <kbd className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">Ctrl+B</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  const cmd = paletteCommands().find((c) => c.id === "sidebar.toggle")
                  void cmd?.run?.({ language, pathname: activeTabPath, navigate: openEditorTab, close: () => undefined })
                }}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelRight size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "辅助侧边栏" : "Secondary Side Bar"}</span>
                <kbd className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">Ctrl+Alt+B</kbd>
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("veloce:bottombar-toggle"))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelBottom size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "面板" : "Panel"}</span>
                <kbd className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">Ctrl+J</kbd>
              </button>
              <button
                type="button"
                onClick={() => setLayoutPrefs((p) => ({ ...p, showStatusBar: !p.showStatusBar }))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelBottom size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "状态栏" : "Status Bar"}</span>
                {layoutPrefs.showStatusBar ? <Eye size={14} className="text-primary" /> : <EyeOff size={14} className="text-muted-foreground/60" />}
              </button>
            </div>

            {/* Primary Side Bar Position */}
            <div className="space-y-0.5 py-2">
              <div className="px-2 py-1 text-[11px] text-muted-foreground">
                {language === "zh" ? "主侧栏位置" : "Primary Side Bar Position"}
              </div>
              <button
                type="button"
                onClick={() => setLayoutPrefs((p) => ({ ...p, primarySidebarSide: "left" }))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelLeft size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "左对齐" : "Left"}</span>
                {layoutPrefs.primarySidebarSide === "left" && <Check size={14} className="text-primary" />}
              </button>
              <button
                type="button"
                onClick={() => setLayoutPrefs((p) => ({ ...p, primarySidebarSide: "right" }))}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <PanelRight size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "右对齐" : "Right"}</span>
                {layoutPrefs.primarySidebarSide === "right" && <Check size={14} className="text-primary" />}
              </button>
            </div>

            {/* Mode */}
            <div className="space-y-0.5 pt-2">
              <div className="px-2 py-1 text-[11px] text-muted-foreground">
                {language === "zh" ? "模式" : "Mode"}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (document.fullscreenElement) {
                    void document.exitFullscreen().catch(() => undefined)
                  } else {
                    void document.documentElement.requestFullscreen?.().catch(() => undefined)
                  }
                  setLayoutDialogOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-muted"
              >
                <Maximize size={14} className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{language === "zh" ? "全屏" : "Full Screen"}</span>
                <kbd className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">F11</kbd>
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Lightweight Command Palette (zero plugin-specific API calls) */}
      <Dialog
        open={searchOpen}
        onOpenChange={(next) => {
          setSearchOpen(next)
          if (!next) setSearchQuery("")
        }}
      >
        <DialogContent className="max-h-[75vh] max-w-lg overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-3.5 pr-12">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Terminal size={15} className="text-primary" />
              <span>{language === "zh" ? "命令面板" : "Command Palette"}</span>
              <span className="ml-auto font-mono text-[11px] font-normal text-muted-foreground">Ctrl+K</span>
            </DialogTitle>
          </DialogHeader>
          <div className="p-4">
            <Input
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={language === "zh" ? "搜索页面或命令..." : "Search pages or commands..."}
            />
            <div className="mt-3 max-h-72 space-y-1 overflow-y-auto">
              {filteredCommands.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {language === "zh" ? "无匹配结果" : "No matching results"}
                </div>
              ) : (
                filteredCommands.map((cmd) => (
                  <button
                    key={cmd.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false)
                      setSearchQuery("")
                      cmd.run()
                    }}
                    className="flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-sm hover:bg-muted"
                  >
                    <span className="truncate font-medium">{cmd.title}</span>
                    {cmd.category && (
                      <span className="ml-2 shrink-0 text-xs text-muted-foreground">{cmd.category}</span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.frame({
    id: "framework",
    path: "/",
    component: WorkbenchFramework,
  })
}
