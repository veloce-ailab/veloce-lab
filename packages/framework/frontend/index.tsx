import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react"
import { createPortal } from "react-dom"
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
import { EditorGroupView, type DraggedDockPayload, type DraggedTabPayload } from "./editor-layout/EditorGroupView"
import { SplitContainer } from "./editor-layout/SplitContainer"
import { createEmptyLayout, editorLayoutReducer } from "./editor-layout/reducer.ts"
import {
  createInitialLayoutForSingleTab,
  readStoredEditorLayout,
  writeStoredEditorLayout,
} from "./editor-layout/storage.ts"
import { findGroup, listAllTabs, listGroups } from "./editor-layout/tree.ts"
import type { DropZone, EditorTab, OpenTabOptions, WorkbenchEditorLayout } from "./editor-layout/types.ts"

const TAB_CHANNEL_NAME = "veloce-framework-tabs"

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

function readStoredLeftWidth(key: string, fallback: number): number {
  if (typeof window === "undefined") return fallback
  try {
    const raw = Number(window.localStorage.getItem(key))
    if (Number.isFinite(raw) && raw >= MIN_LEFT_WIDTH && raw <= MAX_LEFT_WIDTH) return raw
  } catch {
    // ignore
  }
  return fallback
}

/**
 * Renders whatever plugins registered under the "settings" frame without
 * knowing about any specific settings plugin.
 */
const EmbeddedSettingsView = memo(function EmbeddedSettingsView({ initialPath, tabId }: { initialPath?: string; tabId?: string }) {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const { data: user } = useQuery<{ is_admin?: boolean; permission_level?: number }>({
    queryKey: ["me"],
    queryFn: async () => (await api.get("/user/me")).data,
  })
  const permissionLevel = Number(user?.permission_level) || (user?.is_admin ? 100 : 10)
  const sections = useMemo(
    () =>
      navSections("settings")
        .map((section) => ({
          ...section,
          items: section.items.filter((item) => Number(item.minimumPermissionLevel ?? 100) <= permissionLevel),
        }))
        .filter((section) => section.items.length > 0),
    [permissionLevel],
  )
  const fallbackPath = sections[0]?.items[0]?.path || ""
  const [activePath, setActivePath] = useState(
    initialPath && initialPath.startsWith("/settings/") ? initialPath : fallbackPath,
  )

  useEffect(() => {
    if (initialPath && initialPath.startsWith("/settings/")) {
      setActivePath(initialPath)
    } else if (!activePath && fallbackPath) {
      setActivePath(fallbackPath)
    }
  }, [initialPath, fallbackPath])

  const currentPage = useMemo(
    () => (activePath ? pageForPath("settings", activePath.split(/[?#]/)[0]) : undefined),
    [activePath],
  )
  const PageComponent = currentPage?.component as React.ComponentType<{ tabPath?: string; tabId?: string }> | undefined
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
              <PageComponent tabPath={activePath} tabId={tabId} />
            </div>
          ) : null
        ) : (
          <div className="mx-auto w-full max-w-4xl">
            {PageComponent ? (
              <PageComponent tabPath={activePath} tabId={tabId} />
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
})

/**
 * Portals each tab into its own permanent DOM container (`tabContainer`) whose
 * reference NEVER changes for the lifetime of the tab. Moving a tab between
 * groups or splitting/collapsing branches reparents `tabContainer` via native
 * DOM `appendChild` in `useLayoutEffect` — zero React unmount/remount!
 */
const MemoTabPortal = memo(function MemoTabPortal({
  tabId,
  tabKind,
  tabPath,
  tabContainer,
  isPrimaryHome,
  hasSettings,
  HomePageComponent,
}: {
  tabId: string
  tabKind: EditorTab["kind"]
  tabPath: string
  tabContainer: HTMLDivElement
  isPrimaryHome: boolean
  hasSettings: boolean
  HomePageComponent?: React.ComponentType<{
    tabPath?: string
    tabId?: string
    isPrimaryPane?: boolean
  }>
}) {
  if (tabKind === "home") {
    if (!HomePageComponent) return null
    return createPortal(
      <div className="h-full min-h-0 w-full flex-1 overflow-hidden">
        <HomePageComponent
          tabPath={tabPath}
          tabId={tabId}
          isPrimaryPane={isPrimaryHome}
        />
      </div>,
      tabContainer,
      tabId,
    )
  }
  if (tabKind === "settings") {
    if (!hasSettings) return null
    return createPortal(
      <div className="h-full min-h-0 w-full flex-1 overflow-hidden">
        <EmbeddedSettingsView initialPath={tabPath} tabId={tabId} />
      </div>,
      tabContainer,
      tabId,
    )
  }
  const cleanPath = tabPath.split("?")[0]
  const page = pageForPath("chat", cleanPath)
  const Comp = page?.component as
    | React.ComponentType<{ tabPath?: string; tabId?: string }>
    | undefined
  if (!Comp) return null
  const isTabFull = page?.layout === "full"
  return createPortal(
    <div
      className={cn(
        "h-full min-h-0 w-full flex-1",
        isTabFull ? "overflow-hidden" : "overflow-y-auto p-4 sm:p-6 lg:p-8",
      )}
    >
      <Comp tabPath={tabPath} tabId={tabId} />
    </div>,
    tabContainer,
    tabId,
  )
})

const WorkbenchSidebar = memo(function WorkbenchSidebar({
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
  const [workspaceCtx, setWorkspaceCtx] = useState<Record<string, unknown>>(
    () => (typeof window !== "undefined" ? ((window as unknown as { __veloceActiveWorkspaceContext?: Record<string, unknown> }).__veloceActiveWorkspaceContext || {}) : {}),
  )
  useEffect(() => {
    const onWorkspaceChange = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail
      if (detail && typeof detail === "object") {
        setWorkspaceCtx(detail)
      }
    }
    const onSelectActivityView = (event: Event) => {
      const viewId = (event as CustomEvent<{ viewId?: string }>).detail?.viewId
      if (!viewId) return
      setActiveView(viewId)
      setOpen(true)
    }
    window.addEventListener("veloce:active-workspace-change", onWorkspaceChange)
    window.addEventListener("veloce:framework-select-activity-view", onSelectActivityView)
    return () => {
      window.removeEventListener("veloce:active-workspace-change", onWorkspaceChange)
      window.removeEventListener("veloce:framework-select-activity-view", onSelectActivityView)
    }
  }, [setOpen])
  const activeFlatItem = flatItems.find((item) => item.id === activeView)
  const panelWidth = activeFlatItem?.sidebarWidth
  const widthKey = panelWidth ? `${LEFT_SIDEBAR_WIDTH_KEY}:${activeView}` : LEFT_SIDEBAR_WIDTH_KEY
  const fallbackWidth = panelWidth ? panelWidth + (showActivityBar ? 48 : 0) : DEFAULT_LEFT_WIDTH
  const savedWidth = useMemo(() => readStoredLeftWidth(widthKey, fallbackWidth), [widthKey, fallbackWidth])
  const [widths, setWidths] = useState<Record<string, number>>({})
  const width = widths[widthKey] ?? savedWidth
  const [resizing, setResizing] = useState(false)
  const activeSection = submenus.find((s) => s.id === activeView)
  const compact = !open
  const activityListRef = useRef<HTMLDivElement | null>(null)
  const [activityIndicator, setActivityIndicator] = useState<{ top: number; height: number; visible: boolean }>({
    top: 6,
    height: 32,
    visible: false,
  })

  useLayoutEffect(() => {
    const container = activityListRef.current
    if (!container || compact) {
      setActivityIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }
    const target = container.querySelector<HTMLElement>(`[data-activity-id="${CSS.escape(activeView)}"]`)
    if (!target) {
      setActivityIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }
    const top = target.offsetTop + 6
    const height = Math.max(16, target.offsetHeight - 12)
    setActivityIndicator({ top, height, visible: true })
  }, [activeView, compact, flatItems.length, submenus.length])

  const startResize = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!open) return
    event.preventDefault()
    const startX = event.clientX
    const startW = width
    let next = startW
    setResizing(true)
    const onMove = (moveEvent: MouseEvent) => {
      next = Math.min(MAX_LEFT_WIDTH, Math.max(MIN_LEFT_WIDTH, startW + (moveEvent.clientX - startX)))
      setWidths(current => ({ ...current, [widthKey]: next }))
    }
    const onUp = () => {
      try { window.localStorage.setItem(widthKey, String(next)) } catch { /* Storage can be unavailable. */ }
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
        <div ref={activityListRef} className="relative flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
          <span
            aria-hidden="true"
            style={{
              transform: `translate3d(0, ${activityIndicator.top}px, 0)`,
              height: activityIndicator.height,
              opacity: activityIndicator.visible ? 1 : 0,
              transition:
                "transform 340ms cubic-bezier(0.34, 1.56, 0.64, 1), height 240ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 180ms ease",
            }}
            className="pointer-events-none absolute left-0 top-0 w-[2px] rounded-r bg-primary motion-reduce:transition-none"
          />
          <button
            type="button"
            data-activity-id="home"
            title={language === "zh" ? "工作区" : "Explorer"}
            aria-label={language === "zh" ? "工作区" : "Explorer"}
            aria-pressed={!compact && activeView === "home"}
            onClick={() => toggleOrSelectView("home")}
            className={cn(
              "relative flex h-11 w-full items-center justify-center transition-colors",
              !compact && activeView === "home"
                ? "text-sidebar-foreground"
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
                data-activity-id={item.id}
                title={label}
                aria-label={label}
                aria-pressed={isActive}
                onClick={() => toggleOrSelectView(item.id)}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors",
                  isActive
                    ? "text-sidebar-foreground"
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
                data-activity-id={section.id}
                title={label}
                aria-label={label}
                aria-pressed={isActive}
                onClick={() => toggleOrSelectView(section.id)}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors",
                  isActive
                    ? "text-sidebar-foreground"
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
              data={{ ...workspaceCtx, activeView, item: activeFlatItem, onOpenTab }}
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
})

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
          if (parsed && parsed.id && parsed.path) {
            return { ...parsed, resourceKey: parsed.resourceKey || parsed.id }
          }
        }
      } catch {
        // ignore
      }
      return {
        id: winName,
        resourceKey: winName,
        kind: "home",
        path: homePath || "/",
        title: language === "zh" ? "独立窗口" : "Detached",
      }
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
        return { id: tabId, resourceKey: tabId, kind: tabKind, path: tabPath, title: tabTitle }
      }
    }
    return null
  })
  const isDetachedWindow = Boolean(detachedInitialTab)

  const [layout, dispatchLayout] = useReducer(
    editorLayoutReducer,
    undefined,
    (): WorkbenchEditorLayout => {
      if (detachedInitialTab) return createInitialLayoutForSingleTab(detachedInitialTab)
      const stored = readStoredEditorLayout()
      const initialPath = location.pathname === "/" ? homePath : `${location.pathname}${location.search || ""}`
      if (stored && (location.pathname === "/" || location.pathname === homePath) && !location.search) return stored
      if (initialPath) {
        const item = navItemForPath("chat", location.pathname)
        return editorLayoutReducer(stored ?? createEmptyLayout(), {
          type: "OPEN_TAB",
          options: {
            path: initialPath,
            homePath,
            hasSettings,
            defaultTitle: item ? navItemLabel(item, t) : initialPath.startsWith("/settings")
              ? language === "zh" ? "设置" : "Settings"
              : language === "zh" ? "新建" : "New",
          },
        })
      }
      return createEmptyLayout()
    },
  )

  const layoutRef = useRef(layout)
  layoutRef.current = layout

  const groups = useMemo(() => listGroups(layout.root), [layout.root])
  const allTabEntries = useMemo(() => listAllTabs(layout.root), [layout.root])
  const activeGroup = useMemo(
    () => findGroup(layout.root, layout.activeGroupId) || groups[0],
    [layout.root, layout.activeGroupId, groups],
  )
  const activeTab = useMemo(
    () => activeGroup?.tabs.find((tab) => tab.id === activeGroup.activeTabId) || activeGroup?.tabs[0],
    [activeGroup],
  )
  const activeTabPath = activeTab ? activeTab.path.split("?")[0] : ""
  const isSettingsTabActive = activeTab?.kind === "settings" && hasSettings

  // Debounce persisting editor layout tree in localStorage (main window only)
  useEffect(() => {
    if (isDetachedWindow) return
    const timer = window.setTimeout(() => writeStoredEditorLayout(layout), 250)
    return () => window.clearTimeout(timer)
  }, [layout, isDetachedWindow])

  // Close detached window automatically when all its tabs are removed
  useEffect(() => {
    if (isDetachedWindow && allTabEntries.length === 0) {
      const timer = window.setTimeout(() => window.close(), 30)
      return () => window.clearTimeout(timer)
    }
  }, [isDetachedWindow, allTabEntries.length])

  // Designate exactly one mounted Chat pane as sticky primary owner of global workbench chrome
  // so clicking between split Chat panes never unmounts/remounts Sidebar, BottomBar, or Terminal.
  const homeTabEntries = useMemo(
    () => allTabEntries.filter((entry) => entry.tab.kind === "home"),
    [allTabEntries],
  )
  const stickyPrimaryHomeRef = useRef("")
  const primaryHomeTabId = useMemo(() => {
    const currentSticky = stickyPrimaryHomeRef.current
    if (currentSticky && homeTabEntries.some((entry) => entry.tab.id === currentSticky)) {
      return currentSticky
    }
    const nextPrimary =
      (activeTab?.kind === "home" ? activeTab.id : "") ||
      homeTabEntries[0]?.tab.id ||
      ""
    stickyPrimaryHomeRef.current = nextPrimary
    return nextPrimary
  }, [activeTab?.id, activeTab?.kind, homeTabEntries])

  const openEditorTab = useCallback(
    (path: string, title?: string, extra?: Partial<OpenTabOptions>) => {
      const cleanPath = path.split("?")[0]
      const item = navItemForPath("chat", cleanPath)
      const fallbackTitle = title || (item ? navItemLabel(item, t) : language === "zh" ? "新建" : "New")
      dispatchLayout({
        type: "OPEN_TAB",
        options: {
          ...extra,
          path,
          title: title || undefined,
          defaultTitle: fallbackTitle,
          homePath,
          hasSettings,
        },
      })
    },
    [homePath, hasSettings, language, t],
  )

  const openSettingsTab = useCallback(
    (path?: unknown, extra?: Partial<OpenTabOptions>) => {
      if (!hasSettings) return
      const safePath = typeof path === "string" && path.startsWith("/settings") ? path : "/settings"
      dispatchLayout({
        type: "OPEN_TAB",
        options: {
          ...extra,
          kind: "settings",
          path: safePath,
          title: language === "zh" ? "设置" : "Settings",
          homePath,
          hasSettings,
        },
      })
    },
    [hasSettings, homePath, language],
  )

  // Listen for cross-plugin tab open / title / dirty events
  useEffect(() => {
    const onFrameworkOpenTab = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          path?: string
          title?: string
          sessionId?: string
          targetGroup?: "active" | "beside" | string
          splitDirection?: "right" | "down" | "left" | "up"
          preview?: boolean
          pinned?: boolean
          forceNew?: boolean
        }>
      ).detail
      if (!detail?.path) return
      const fallbackTitle =
        detail.title ||
        (detail.sessionId
          ? `${language === "zh" ? "对话" : "Chat"} ${detail.sessionId.slice(0, 6)}`
          : language === "zh"
            ? "新建"
            : "New")
      dispatchLayout({
        type: "OPEN_TAB",
        options: {
          path: detail.path,
          title: detail.title,
          defaultTitle: fallbackTitle,
          targetGroup: detail.targetGroup,
          splitDirection: detail.splitDirection,
          preview: detail.preview,
          pinned: detail.pinned,
          forceNew: detail.forceNew,
          homePath,
          hasSettings,
        },
      })
    }
    const onUpdateTabTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string; sessionId?: string; title?: string }>).detail
      const title = detail?.title?.trim()
      if (!title) return
      dispatchLayout({
        type: "UPDATE_TAB_TITLE",
        match: { tabId: detail?.tabId, sessionId: detail?.sessionId, homePath },
        title,
      })
    }
    const onTabDirty = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string; dirty?: boolean }>).detail
      if (!detail?.tabId) return
      dispatchLayout({
        type: "SET_TAB_DIRTY",
        tabId: detail.tabId,
        dirty: Boolean(detail.dirty),
      })
    }
    const onUpdateTabPath = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string; path?: string; sessionId?: string }>).detail
      if (!detail?.tabId || !detail?.path) return
      const cleanPath = detail.path.split("?")[0]
      const resourceKey =
        detail.sessionId && homePath
          ? `chat:${homePath}/session/${encodeURIComponent(detail.sessionId)}`
          : cleanPath.startsWith(`${homePath}/session/`)
            ? `chat:${cleanPath}`
            : undefined
      dispatchLayout({
        type: "UPDATE_TAB_PATH",
        tabId: detail.tabId,
        path: detail.path,
        resourceKey,
      })
    }
    const onCloseTabEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string }>).detail
      if (!detail?.tabId) return
      dispatchLayout({ type: "CLOSE_TAB_BY_ID", tabId: detail.tabId, recordHistory: false })
    }
    window.addEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
    window.addEventListener("veloce:framework-update-tab-title", onUpdateTabTitle)
    window.addEventListener("veloce:framework-tab-dirty", onTabDirty)
    window.addEventListener("veloce:framework-update-tab-path", onUpdateTabPath)
    window.addEventListener("veloce:framework-close-tab", onCloseTabEvent)
    return () => {
      window.removeEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
      window.removeEventListener("veloce:framework-update-tab-title", onUpdateTabTitle)
      window.removeEventListener("veloce:framework-tab-dirty", onTabDirty)
      window.removeEventListener("veloce:framework-update-tab-path", onUpdateTabPath)
      window.removeEventListener("veloce:framework-close-tab", onCloseTabEvent)
    }
  }, [homePath, hasSettings, language])

  const windowIdRef = useRef(`win_${Math.random().toString(36).slice(2)}_${Date.now()}`)
  const activeDragRef = useRef<DraggedTabPayload | null>(null)
  const groupHostsRef = useRef(new Map<string, HTMLDivElement>())
  const tabContainersRef = useRef(new Map<string, HTMLDivElement>())
  const [hostVersion, setHostVersion] = useState(0)

  const getTabContainer = useCallback((tabId: string): HTMLDivElement | null => {
    if (typeof document === "undefined") return null
    let el = tabContainersRef.current.get(tabId)
    if (!el) {
      el = document.createElement("div")
      el.className = "h-full min-h-0 w-full flex-1 flex-col overflow-hidden"
      el.style.display = "none"
      tabContainersRef.current.set(tabId, el)
    }
    return el
  }, [])

  const registerGroupHost = useCallback((groupId: string, element: HTMLDivElement | null) => {
    const current = groupHostsRef.current.get(groupId) ?? null
    if (current === element) return
    if (element) {
      groupHostsRef.current.set(groupId, element)
    } else {
      groupHostsRef.current.delete(groupId)
    }
    setHostVersion((v) => v + 1)
  }, [])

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

  const detachTabToWindow = useCallback(
    (tab: EditorTab, screenX?: number, screenY?: number) => {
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
        dispatchLayout({ type: "CLOSE_TAB_BY_ID", tabId: tab.id, recordHistory: false })
      }
    },
    [isDesktop],
  )

  const dockTabToMain = useCallback((tab: EditorTab) => {
    if (typeof BroadcastChannel === "undefined") return
    const ch = new BroadcastChannel(TAB_CHANNEL_NAME)
    ch.postMessage({
      type: "dock-tab-to-main",
      sourceWindowId: windowIdRef.current,
      tab,
    })
    ch.close()
    dispatchLayout({ type: "CLOSE_TAB_BY_ID", tabId: tab.id, recordHistory: false })
  }, [])

  const handleDockTabDrop = useCallback(
    (payload: DraggedDockPayload, targetGroupId: string, targetIndex?: number, dropZone?: DropZone) => {
      const dockTab = payload.tab
      // If this docked tab was originally an embedded editor/settings tab, restore it natively
      if (dockTab?.type === "editor-embed" && typeof dockTab.state?.path === "string" && dockTab.state.path) {
        const restoredPath = dockTab.state.path
        const restoredKind =
          dockTab.state.kind === "home" || dockTab.state.kind === "settings" || dockTab.state.kind === "page"
            ? dockTab.state.kind
            : "page"
        const restoredResourceKey =
          typeof dockTab.state.resourceKey === "string" && dockTab.state.resourceKey
            ? dockTab.state.resourceKey
            : `${restoredKind}:${restoredPath}`
        dispatchLayout({
          type: "DROP_EXTERNAL_TAB",
          tab: {
            id: `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            resourceKey: restoredResourceKey,
            kind: restoredKind,
            path: restoredPath,
            title: dockTab.label || restoredPath,
          },
          targetGroupId,
          targetIndex,
          dropZone,
        })
        window.dispatchEvent(new CustomEvent("veloce:dock-close-tab", { detail: { id: payload.id } }))
        return
      }

      const dockType = dockTab?.type || "panel"
      const dockTitle = dockTab?.label || dockType
      const dockPath = `/chat/dock-panel?dock_id=${encodeURIComponent(payload.id)}&type=${encodeURIComponent(dockType)}`
      window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", { detail: { id: payload.id, target: "editor" } }))
      dispatchLayout({
        type: "DROP_EXTERNAL_TAB",
        tab: {
          id: `dock:${payload.id}`,
          resourceKey: `page:${dockPath}`,
          kind: "page",
          path: dockPath,
          title: dockTitle,
        },
        targetGroupId,
        targetIndex,
        dropZone,
      })
    },
    [],
  )

  const handleCloseTabInGroup = useCallback((groupId: string, tabId: string) => {
    const group = findGroup(layoutRef.current.root, groupId)
    const tab = group?.tabs.find((t) => t.id === tabId)
    if (tab) {
      const [cleanPath, query] = tab.path.split("?")
      if (cleanPath === "/chat/dock-panel" && query) {
        const dockId = new URLSearchParams(query).get("dock_id")
        if (dockId) {
          window.dispatchEvent(new CustomEvent("veloce:dock-move-tab", { detail: { id: dockId, target: "right" } }))
        }
      }
    }
    dispatchLayout({ type: "CLOSE_TAB", groupId, tabId })
  }, [])

  const handleExternalTabDrop = useCallback(
    (payload: DraggedTabPayload, targetGroupId: string, targetIndex?: number, dropZone?: DropZone) => {
      dispatchLayout({
        type: "DROP_EXTERNAL_TAB",
        tab: payload.tab,
        targetGroupId,
        targetIndex,
        dropZone,
      })
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(TAB_CHANNEL_NAME)
        ch.postMessage({
          type: "tab-transferred",
          sourceWindowId: payload.sourceWindowId,
          tabId: payload.tab.id,
        })
        ch.close()
      }
    },
    [],
  )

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
        dispatchLayout({ type: "CLOSE_TAB_BY_ID", tabId: msg.tabId, recordHistory: false })
      } else if (msg.type === "dock-tab-to-main" && !isDetachedWindow && msg.tab) {
        dispatchLayout({
          type: "DROP_EXTERNAL_TAB",
          tab: msg.tab,
          targetGroupId: layoutRef.current.activeGroupId || undefined,
          dropZone: "center",
        })
        try {
          window.focus()
        } catch {
          // ignore
        }
      }
    }
    return () => channel.close()
  }, [isDetachedWindow])

  const runDesktopWindowControl = (action: "minimize" | "toggle-maximize" | "close") => {
    const bridge = (window as unknown as {
      veloceDesktop?: { windowControl?: (a: string) => Promise<unknown> }
    }).veloceDesktop
    void bridge?.windowControl?.(action)
  }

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

  const activeTabPathRef = useRef(activeTabPath)
  activeTabPathRef.current = activeTabPath
  if (typeof window !== "undefined") {
    ;(window as unknown as { __veloceActiveTabId?: string }).__veloceActiveTabId = activeTab?.id || ""
  }

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("veloce:active-tab-change", { detail: { tabId: activeTab?.id || "" } }))
  }, [activeTab?.id])

  const [globalWorkspaceCtx, setGlobalWorkspaceCtx] = useState<Record<string, unknown>>(
    () => (typeof window !== "undefined" ? ((window as unknown as { __veloceActiveWorkspaceContext?: Record<string, unknown> }).__veloceActiveWorkspaceContext || {}) : {}),
  )
  useEffect(() => {
    const onWorkspaceChange = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail
      if (detail && typeof detail === "object") {
        setGlobalWorkspaceCtx(detail)
      }
    }
    window.addEventListener("veloce:active-workspace-change", onWorkspaceChange)
    return () => window.removeEventListener("veloce:active-workspace-change", onWorkspaceChange)
  }, [])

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
        void cmd?.run?.({ language, pathname: activeTabPathRef.current, navigate: openEditorTab, close: () => undefined })
      } else if (mod && !event.altKey && !event.shiftKey && key === "j") {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent("veloce:bottombar-toggle"))
      } else if (mod && !event.altKey && !event.shiftKey && key === ",") {
        event.preventDefault()
        openSettingsTab()
      } else if (mod && !event.altKey && !event.shiftKey && key === "n" && homePath) {
        event.preventDefault()
        openEditorTab(`${homePath}?new_session=1`, language === "zh" ? "新建" : "New")
      } else if (mod && !event.altKey && !event.shiftKey && key === "\\") {
        const curGroup = findGroup(layoutRef.current.root, layoutRef.current.activeGroupId)
        if (curGroup) {
          event.preventDefault()
          dispatchLayout({ type: "SPLIT_GROUP", groupId: curGroup.id, direction: "right" })
        }
      } else if (mod && !event.altKey && !event.shiftKey && key === "w") {
        const curGroup = findGroup(layoutRef.current.root, layoutRef.current.activeGroupId)
        if (curGroup?.activeTabId) {
          event.preventDefault()
          dispatchLayout({ type: "CLOSE_TAB", groupId: curGroup.id, tabId: curGroup.activeTabId })
        }
      } else if (mod && !event.altKey && event.shiftKey && key === "t") {
        if (layoutRef.current.recentlyClosed.length > 0) {
          event.preventDefault()
          dispatchLayout({ type: "REOPEN_CLOSED_TAB" })
        }
      } else if (mod && !event.altKey && !event.shiftKey && key >= "1" && key <= "9") {
        const idx = Number(key) - 1
        if (idx < listGroups(layoutRef.current.root).length) {
          event.preventDefault()
          dispatchLayout({ type: "FOCUS_GROUP_INDEX", index: idx })
        }
      } else if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        event.preventDefault()
        dispatchLayout({ type: "CYCLE_MRU", reverse: event.shiftKey })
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
  }, [language, homePath, openEditorTab, openSettingsTab])

  const filteredCommands = useMemo(() => {
    if (!searchOpen) return []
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
            pathname: activeTabPathRef.current,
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
  }, [searchOpen, commandTerm, language, t, openEditorTab])

  const homePage = useMemo(() => (homePath ? pageForPath("chat", homePath) : undefined), [homePath])
  const HomePageComponent = homePage?.component as
    | React.ComponentType<{ tabPath?: string; tabId?: string; isPrimaryPane?: boolean }>
    | undefined

  // Track which tab IDs have ever been visible so restored background tabs stay lazy until clicked
  const mountedTabIdsRef = useRef(new Set<string>())
  for (const grp of groups) {
    if (grp.activeTabId) mountedTabIdsRef.current.add(grp.activeTabId)
  }
  if (primaryHomeTabId) mountedTabIdsRef.current.add(primaryHomeTabId)

  // Reparent permanent tab DOM containers into their group's live host div via native appendChild.
  // Because each tab's createPortal target never changes, React NEVER unmounts/remounts tabs on move or split!
  useLayoutEffect(() => {
    const liveIds = new Set(allTabEntries.map((entry) => entry.tab.id))
    for (const [tabId, el] of tabContainersRef.current.entries()) {
      if (!liveIds.has(tabId)) {
        el.remove()
        tabContainersRef.current.delete(tabId)
        mountedTabIdsRef.current.delete(tabId)
      }
    }
    for (const { groupId, tab } of allTabEntries) {
      if (!mountedTabIdsRef.current.has(tab.id)) continue
      const host = groupHostsRef.current.get(groupId)
      const container = tabContainersRef.current.get(tab.id)
      if (!host || !container) continue
      const group = findGroup(layout.root, groupId)
      const isVisible = group?.activeTabId === tab.id
      if (container.parentElement !== host) {
        host.appendChild(container)
      }
      container.style.display = isVisible ? "flex" : "none"
    }
  }, [allTabEntries, layout.root, hostVersion])

  // Stable callbacks so React.memo(EditorGroupView) skips unchanged groups on render
  const handleResizeBranch = useCallback(
    (branchId: string, sizes: number[]) => dispatchLayout({ type: "RESIZE_BRANCH", branchId, sizes }),
    [],
  )
  const handleEqualizeBranch = useCallback(
    (branchId: string) => dispatchLayout({ type: "EQUALIZE_BRANCH", branchId }),
    [],
  )
  const handleFocusGroup = useCallback((groupId: string) => dispatchLayout({ type: "FOCUS_GROUP", groupId }), [])
  const handleSelectTab = useCallback(
    (groupId: string, tabId: string) => dispatchLayout({ type: "SELECT_TAB", groupId, tabId }),
    [],
  )
  const handlePromotePreview = useCallback(
    (groupId: string, tabId: string) => dispatchLayout({ type: "PROMOTE_PREVIEW_TAB", groupId, tabId }),
    [],
  )
  const handleCloseOtherTabs = useCallback(
    (groupId: string, tabId: string) => dispatchLayout({ type: "CLOSE_OTHER_TABS", groupId, tabId }),
    [],
  )
  const handleCloseTabsToRight = useCallback(
    (groupId: string, tabId: string) => dispatchLayout({ type: "CLOSE_TABS_TO_RIGHT", groupId, tabId }),
    [],
  )
  const handleCloseAllInGroup = useCallback(
    (groupId: string) => dispatchLayout({ type: "CLOSE_ALL_IN_GROUP", groupId }),
    [],
  )
  const handleTogglePinTab = useCallback(
    (groupId: string, tabId: string) => dispatchLayout({ type: "TOGGLE_PIN_TAB", groupId, tabId }),
    [],
  )
  const handleSplitGroup = useCallback(
    (groupId: string, direction: "right" | "down" | "left" | "up", tabId?: string, move?: boolean) =>
      dispatchLayout({ type: "SPLIT_GROUP", groupId, direction, tabId, move }),
    [],
  )
  const handleToggleLockGroup = useCallback(
    (groupId: string) => dispatchLayout({ type: "TOGGLE_LOCK_GROUP", groupId }),
    [],
  )
  const handleToggleMaximizeGroup = useCallback(
    (groupId: string) => dispatchLayout({ type: "TOGGLE_MAXIMIZE_GROUP", groupId }),
    [],
  )
  const handleNewTabInGroup = useCallback(
    (groupId: string) =>
      openEditorTab(`${homePath}?new_session=1`, language === "zh" ? "新建" : "New", {
        targetGroup: groupId,
      }),
    [homePath, language, openEditorTab],
  )
  const handleMoveTab = useCallback(
    (sourceGroupId: string, tabId: string, targetGroupId: string, targetIndex?: number, dropZone?: DropZone) =>
      dispatchLayout({ type: "MOVE_TAB", sourceGroupId, tabId, targetGroupId, targetIndex, dropZone }),
    [],
  )

  const topbarData = useMemo(
    () => ({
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
          <DashboardSlot name="chat.toolbar.sidebar" scope="/chat" data={globalWorkspaceCtx} className="flex items-center gap-1" />
        </>
      ),
    }),
    [language, sidebarOpen, globalWorkspaceCtx],
  )

  return (
    <div className={cn("flex flex-col overflow-hidden", isDesktop ? "desktop-acrylic-window" : "bg-background", viewportHeightClass)}>
      {/* Persistent full-width Top Bar (hidden in detached windows) */}
      {!isDetachedWindow && (
      <div className={cn("z-30 w-full shrink-0 border-b border-border", !layoutPrefs.showMenuBar && "[&_nav]:hidden")}>
      <DashboardSlot
        name="frame.topbar"
        className="w-full"
        data={topbarData}
      />
      </div>
      )}

      {/* Persistent Workbench Middle Row */}
      <div className={cn("relative flex min-h-0 min-w-0 flex-1 overflow-hidden", layoutPrefs.primarySidebarSide === "right" && "flex-row-reverse")}>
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

        <div data-slot="sidebar-inset" className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {layout.root ? (
            <SplitContainer
              root={layout.root}
              maximizedGroupId={layout.maximizedGroupId}
              onResizeBranch={handleResizeBranch}
              onEqualizeBranch={handleEqualizeBranch}
              renderGroup={(group) => {
                const groupActiveTab = group.tabs.find((t) => t.id === group.activeTabId) || group.tabs[0]
                return (
                  <EditorGroupView
                    group={group}
                    isActiveGroup={group.id === (activeGroup?.id ?? "")}
                    groupCount={groups.length}
                    isMaximized={layout.maximizedGroupId === group.id}
                    isDetachedWindow={isDetachedWindow}
                    isDesktop={isDesktop}
                    language={language}
                    homePath={homePath}
                    windowId={windowIdRef.current}
                    activeDragRef={activeDragRef}
                    onFocusGroup={handleFocusGroup}
                    onSelectTab={handleSelectTab}
                    onPromotePreview={handlePromotePreview}
                    onCloseTab={handleCloseTabInGroup}
                    onCloseOtherTabs={handleCloseOtherTabs}
                    onCloseTabsToRight={handleCloseTabsToRight}
                    onCloseAllInGroup={handleCloseAllInGroup}
                    onTogglePinTab={handleTogglePinTab}
                    onSplitGroup={handleSplitGroup}
                    onToggleLockGroup={handleToggleLockGroup}
                    onToggleMaximizeGroup={handleToggleMaximizeGroup}
                    onNewTabInGroup={handleNewTabInGroup}
                    onDetachTab={detachTabToWindow}
                    onMoveTab={handleMoveTab}
                    onExternalTabDrop={handleExternalTabDrop}
                    onDockTabDrop={handleDockTabDrop}
                    registerHost={registerGroupHost}
                    detachedActions={
                      isDetachedWindow ? (
                        <div className={cn("flex h-full shrink-0 items-center", isDesktop && "[-webkit-app-region:no-drag]")}>
                          {groupActiveTab && (
                            <button
                              type="button"
                              onClick={() => dockTabToMain(groupActiveTab)}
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
                      ) : undefined
                    }
                  />
                )
              }}
            />
          ) : (
            <div
              onDragOver={(event) => {
                const types = Array.from(event.dataTransfer?.types || [])
                if (types.includes("application/x-veloce-dock-tab") || types.includes("application/x-veloce-tab")) {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = "move"
                }
              }}
              onDrop={(event) => {
                const rawDock = event.dataTransfer.getData("application/x-veloce-dock-tab")
                if (rawDock) {
                  event.preventDefault()
                  try {
                    const payload = JSON.parse(rawDock) as DraggedDockPayload
                    if (payload?.id) handleDockTabDrop(payload, "", undefined, "center")
                  } catch {
                    // ignore
                  }
                  return
                }
                const rawTab = event.dataTransfer.getData("application/x-veloce-tab")
                if (rawTab) {
                  event.preventDefault()
                  try {
                    const payload = JSON.parse(rawTab) as DraggedTabPayload
                    if (payload?.tab?.id && payload.sourceWindowId !== windowIdRef.current) {
                      handleExternalTabDrop(payload, "", undefined, "center")
                    }
                  } catch {
                    // ignore
                  }
                }
              }}
              className="flex flex-1 select-none flex-col items-center justify-center gap-8 p-6 text-muted-foreground"
            >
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
                    onClick={() => openSettingsTab()}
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

          {/* Permanent DOM Container Portal Host: zero unmount/remount across group moves & splits */}
          {HomePageComponent && homeTabEntries.length === 0 && (
            <div className="hidden">
              <HomePageComponent key="__sidebar_chat_controller__" isPrimaryPane />
            </div>
          )}
          {allTabEntries.map(({ tab }) => {
            if (!mountedTabIdsRef.current.has(tab.id)) return null
            const tabContainer = getTabContainer(tab.id)
            if (!tabContainer) return null
            return (
              <MemoTabPortal
                key={tab.id}
                tabId={tab.id}
                tabKind={tab.kind}
                tabPath={tab.path}
                tabContainer={tabContainer}
                isPrimaryHome={tab.id === primaryHomeTabId}
                hasSettings={hasSettings}
                HomePageComponent={HomePageComponent}
              />
            )
          })}
          </div>
          {!isDetachedWindow && (
            <DashboardSlot
              name="frame.bottom-panel"
              scope="/chat"
              data={globalWorkspaceCtx}
              className="w-full shrink-0"
            />
          )}
        </div>
        {!isDetachedWindow && (
          <DashboardSlot
            name="frame.right-sidebar"
            scope="/chat"
            data={globalWorkspaceCtx}
            className="contents"
          />
        )}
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
