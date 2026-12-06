import { useEffect, useMemo, useState } from "react"
import { useLocation } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import {
  BookOpen,
  Bot,
  Home,
  MessageSquare,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  UserRound,
  X,
} from "lucide-react"
import {
  api,
  Button,
  cn,
  DashboardSlot,
  frameHome,
  isDesktopTarget,
  navItemForPath,
  navItemLabel,
  navSections,
  pageForPath,
  subscribeExtensions,
  useI18n,
  type DashboardContext,
  type DashboardNavItem,
} from "@velocelab/dashboard/frontend"

interface EditorTab {
  id: string
  kind: "chat" | "settings" | "page"
  path: string
  title: string
}

interface SidebarSessionRow {
  id: string
  title?: string
  updated_at?: string
  created_at?: string
  archived?: boolean | number
}

interface ChatGroupRow {
  id: string
  name: string
  description?: string
}

interface CommunitySkillRow {
  id: string
  name: string
  description?: string
}

const EDITOR_TABS_KEY = "veloce-framework-editor-tabs"
const LEFT_SIDEBAR_WIDTH_KEY = "veloce-framework-left-sidebar-width"
const DEFAULT_LEFT_WIDTH = 264
const MIN_LEFT_WIDTH = 200
const MAX_LEFT_WIDTH = 520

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

function readStoredTabs(): EditorTab[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.sessionStorage.getItem(EDITOR_TABS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item.id === "string" && typeof item.path === "string")
      : []
  } catch {
    return []
  }
}

function SidebarSessionsFallback({ onOpenTab }: { onOpenTab: (path: string, title: string) => void }) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: sessions = [], isLoading } = useQuery<SidebarSessionRow[]>({
    queryKey: ["framework-fallback-sessions"],
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/sessions")
      const list: SidebarSessionRow[] = Array.isArray(res.data) ? res.data : []
      return list
        .filter((s) => s.archived !== true && Number(s.archived) !== 1)
        .sort((a, b) => Date.parse(b.updated_at || b.created_at || "") - Date.parse(a.updated_at || a.created_at || ""))
    },
  })

  if (isLoading) return <div className="px-2 py-6 text-center text-xs text-muted-foreground">{zh ? "加载中..." : "Loading..."}</div>
  if (sessions.length === 0) return <div className="px-2 py-6 text-center text-xs text-muted-foreground">{zh ? "暂无会话" : "No sessions"}</div>

  return (
    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
      {sessions.map((session) => {
        const title = session.title || (zh ? "未命名会话" : "Untitled session")
        return (
          <button
            key={session.id}
            type="button"
            onClick={() => onOpenTab(`/chat/session/${encodeURIComponent(session.id)}`, title)}
            className="flex h-8 w-full min-w-0 items-center gap-2 rounded px-2 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
            title={title}
          >
            <MessageSquare size={13} className="shrink-0 opacity-70" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
          </button>
        )
      })}
    </div>
  )
}

function SidebarGroupsPanel({ onOpenTab }: { onOpenTab: (path: string, title: string) => void }) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: groups = [], isLoading } = useQuery<ChatGroupRow[]>({
    queryKey: ["framework-sidebar-groups"],
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/chat-groups")
      return Array.isArray(res.data) ? res.data : []
    },
  })

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 p-2.5">
        <button
          type="button"
          onClick={() => onOpenTab("/chat/groups", zh ? "聊天群组" : "Chat Groups")}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          <Plus size={14} />
          <span className="truncate">{zh ? "管理 / 新建群组" : "Manage / New Group"}</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {isLoading ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">{zh ? "加载中..." : "Loading..."}</div>
        ) : groups.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">{zh ? "暂无群组" : "No groups yet."}</div>
        ) : (
          <div className="space-y-0.5">
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() => onOpenTab(`/chat/groups?group=${encodeURIComponent(group.id)}`, group.name || (zh ? "聊天群组" : "Group"))}
                className="flex w-full min-w-0 items-center gap-2 rounded px-2.5 py-2 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
              >
                <MessagesSquare size={14} className="shrink-0 opacity-75" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{group.name}</div>
                  {group.description && <div className="truncate text-[11px] text-muted-foreground">{group.description}</div>}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function SidebarCommunityPanel({ onOpenTab }: { onOpenTab: (path: string, title: string) => void }) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: skills = [], isLoading } = useQuery<CommunitySkillRow[]>({
    queryKey: ["framework-sidebar-community-skills"],
    queryFn: async () => {
      const res = await api.get("/community/skills")
      const items = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.items) ? res.data.items : []
      return items.slice(0, 25)
    },
  })

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 space-y-0.5 border-b border-sidebar-border/70 p-2">
        <button
          type="button"
          onClick={() => onOpenTab("/chat/community", zh ? "社区广场" : "Community")}
          className="flex h-8 w-full items-center gap-2 rounded px-2.5 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
        >
          <UserRound size={14} className="shrink-0 opacity-75" />
          <span className="truncate">{zh ? "浏览社区全部内容" : "Browse Community"}</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenTab("/chat/community?tab=knowledge-bases", zh ? "社区知识库" : "Community Knowledge")}
          className="flex h-8 w-full items-center gap-2 rounded px-2.5 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
        >
          <BookOpen size={14} className="shrink-0 opacity-75" />
          <span className="truncate">{zh ? "社区知识库" : "Knowledge Bases"}</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <div className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {zh ? "精选 Skills" : "Featured Skills"}
        </div>
        {isLoading ? (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">{zh ? "加载中..." : "Loading..."}</div>
        ) : skills.length === 0 ? (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">{zh ? "暂无社区 Skill" : "No community skills."}</div>
        ) : (
          <div className="space-y-0.5">
            {skills.map((skill) => (
              <button
                key={skill.id}
                type="button"
                onClick={() => onOpenTab(`/chat/community/skills/${encodeURIComponent(skill.id)}`, skill.name || "Skill")}
                className="flex w-full min-w-0 items-center gap-2 rounded px-2.5 py-1.5 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
              >
                <Sparkles size={13} className="shrink-0 opacity-75" />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{skill.name}</div>
                  {skill.description && <div className="truncate text-[11px] text-muted-foreground">{skill.description}</div>}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function EmbeddedSettingsView({ initialPath }: { initialPath?: string }) {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const sections = useMemo(() => navSections("settings"), [])
  const fallbackPath = sections[0]?.items[0]?.path || "/settings/theme"
  const [activePath, setActivePath] = useState(
    initialPath && initialPath.startsWith("/settings/") ? initialPath : fallbackPath,
  )

  const currentPage = useMemo(() => pageForPath("settings", activePath), [activePath])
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
                {zh ? "请选择左侧设置项" : "Select a settings section"}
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
  activeTabPath,
  onOpenTab,
  onOpenSettings,
  isSettingsTabActive,
  isHomeTabActive,
}: {
  open: boolean
  setOpen: (next: boolean) => void
  activeTabPath: string
  onOpenTab: (path: string, title?: string) => void
  onOpenSettings: () => void
  isSettingsTabActive: boolean
  isHomeTabActive: boolean
}) {
  const { t, language } = useI18n()
  const [, refresh] = useState(0)
  useEffect(() => subscribeExtensions(() => refresh((v) => v + 1)), [])

  const chatHomePath = frameHome("chat", "/chat")
  const sections = navSections("chat")
  const flatItems = sections.filter((s) => s.id === "direct").flatMap((s) => s.items)
  const submenus = sections.filter((s) => s.id !== "direct" && s.items.length > 0)

  const [activeView, setActiveView] = useState<string>("chat")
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

  const headerTitle =
    activeView === "groups"
      ? language === "zh"
        ? "聊天群组"
        : "Chat Groups"
      : activeView === "community"
        ? language === "zh"
          ? "社区"
          : "Community"
        : activeSection
          ? sectionLabel(activeSection)
          : language === "zh"
            ? "对话"
            : "Chat"

  const renderNavItem = (item: DashboardNavItem) => {
    const Icon = item.icon || Bot
    const active = !isSettingsTabActive && (activeTabPath === item.path || activeTabPath.startsWith(`${item.path}/`))
    return (
      <button
        key={item.path}
        type="button"
        onClick={() => {
          onOpenTab(item.path, navItemLabel(item, t))
        }}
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

  return (
    <aside
      style={{ width: open ? width : 48 }}
      className={cn(
        "relative flex h-full min-h-0 shrink-0 flex-row overflow-hidden border-r border-sidebar-border bg-sidebar text-sidebar-foreground select-none",
        !resizing && "transition-[width] duration-150 ease-out motion-reduce:transition-none",
      )}
    >
        {/* VS Code Activity Bar (48px) */}
        <div className="flex w-12 shrink-0 flex-col items-center border-r border-sidebar-border/80 bg-sidebar py-1.5">
          <div className="flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
            <button
              type="button"
              title={language === "zh" ? "对话" : "Chat"}
              aria-label={language === "zh" ? "对话" : "Chat"}
              aria-pressed={!compact && activeView === "chat"}
              onClick={() => toggleOrSelectView("chat")}
              className={cn(
                "relative flex h-11 w-full items-center justify-center transition-colors",
                !compact && activeView === "chat"
                  ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                  : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
              )}
            >
              <Home size={20} strokeWidth={1.75} />
            </button>

            {flatItems.map((item) => {
              const Icon = item.icon || Bot
              const isGroups = item.path === "/chat/groups"
              const isCommunity = item.path === "/chat/community"
              const label = navItemLabel(item, t)
              if (isGroups || isCommunity) {
                const viewId = isGroups ? "groups" : "community"
                const isActive = !compact && activeView === viewId
                return (
                  <button
                    key={item.path}
                    type="button"
                    title={label}
                    aria-label={label}
                    aria-pressed={isActive}
                    onClick={() => toggleOrSelectView(viewId)}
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
              }
              const active = !isSettingsTabActive && (activeTabPath === item.path || activeTabPath.startsWith(`${item.path}/`))
              return (
                <button
                  key={item.path}
                  type="button"
                  title={label}
                  aria-label={label}
                  onClick={() => {
                    onOpenTab(item.path, label)
                  }}
                  className={cn(
                    "relative flex h-11 w-full items-center justify-center transition-colors",
                    active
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
              onClick={() => {
                onOpenSettings()
              }}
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

        {/* VS Code Primary Side Bar */}
        <div inert={compact || undefined} className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", compact ? "hidden" : "flex")}>
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-sidebar-border/70 px-3">
            <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-sidebar-foreground/70">
              {headerTitle}
            </span>
          </div>

          {activeView === "groups" ? (
            <SidebarGroupsPanel onOpenTab={(p, title) => onOpenTab(p, title)} />
          ) : activeView === "community" ? (
            <SidebarCommunityPanel onOpenTab={(p, title) => onOpenTab(p, title)} />
          ) : activeSection ? (
            <nav className="min-h-0 flex-1 overflow-y-auto py-1.5">
              <div className="space-y-0.5">{activeSection.items.map((item) => renderNavItem(item))}</div>
              <div className="mt-2 px-2">
                <DashboardSlot name="sidebar.navigation.after" scope="/chat" />
              </div>
            </nav>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="shrink-0 p-2.5">
                <button
                  type="button"
                  onClick={() => onOpenTab(`${chatHomePath}?new_session=1`, language === "zh" ? "新对话" : "New Chat")}
                  className="flex h-8 w-full items-center justify-center gap-1.5 rounded bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <Home size={14} />
                  <span className="truncate">{language === "zh" ? "新建对话" : "New chat"}</span>
                </button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
                <DashboardSlot name="sidebar.navigation.before" scope="/chat" />
                <div id="chat-sessions-sidebar-slot" className="min-h-0 flex-1 overflow-hidden" />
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
  const isDesktop = isDesktopTarget()
  const chatHomePath = frameHome("chat", "/chat")
  const viewportHeightClass = isDesktop ? "h-full" : "h-dvh"

  const [editorTabs, setEditorTabs] = useState<EditorTab[]>(() => {
    const stored = readStoredTabs()
    if (stored.length > 0) return stored
    const initialPath = location.pathname === "/" ? chatHomePath : `${location.pathname}${location.search || ""}`
    if (initialPath.startsWith("/settings")) {
      return [{ id: "settings", kind: "settings", path: initialPath, title: language === "zh" ? "设置" : "Settings" }]
    }
    return [{ id: "chat:home", kind: "chat", path: initialPath, title: language === "zh" ? "对话" : "Chat" }]
  })
  const [activeEditorTabID, setActiveEditorTabID] = useState<string>(() => {
    const stored = readStoredTabs()
    if (location.pathname.startsWith("/settings")) return "settings"
    return stored[0]?.id || "chat:home"
  })

  useEffect(() => {
    try {
      window.sessionStorage.setItem(EDITOR_TABS_KEY, JSON.stringify(editorTabs))
    } catch {
      // ignore
    }
  }, [editorTabs])

  const openEditorTab = (path: string, title?: string) => {
    const cleanPath = path.split("?")[0]
    const isChatPath = cleanPath === chatHomePath || cleanPath.startsWith(`${chatHomePath}/session/`)
    const tabId = cleanPath.startsWith(`${chatHomePath}/session/`)
      ? `chat:${cleanPath}`
      : cleanPath === chatHomePath
        ? "chat:home"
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
      return [...prev, { id: tabId, kind: isChatPath ? "chat" : "page", path, title: fallbackTitle }]
    })
    setActiveEditorTabID(tabId)
    if (isChatPath) {
      const sid = cleanPath.startsWith(`${chatHomePath}/session/`)
        ? decodeURIComponent(cleanPath.slice(`${chatHomePath}/session/`.length).split("/")[0] || "")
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
      const isChatPath = cleanPath === chatHomePath || cleanPath.startsWith(`${chatHomePath}/session/`)
      const tabId = cleanPath.startsWith(`${chatHomePath}/session/`)
        ? `chat:${cleanPath}`
        : cleanPath === chatHomePath
          ? "chat:home"
          : `page:${path}`
      setEditorTabs((prev) => {
        const existing = prev.find((tab) => tab.id === tabId)
        if (existing) return existing.path === path ? prev : prev.map((t) => (t.id === tabId ? { ...t, path } : t))
        const title = detail.title || (detail.sessionId ? `${language === "zh" ? "对话" : "Chat"} ${detail.sessionId.slice(0, 6)}` : language === "zh" ? "新对话" : "New Chat")
        return [...prev, { id: tabId, kind: isChatPath ? "chat" : "page", path, title }]
      })
      setActiveEditorTabID(tabId)
    }
    window.addEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
    return () => window.removeEventListener("veloce:framework-open-tab", onFrameworkOpenTab)
  }, [chatHomePath, language])

  const openSettingsTab = () => {
    const title = language === "zh" ? "设置" : "Settings"
    setEditorTabs((prev) => (prev.some((tab) => tab.id === "settings") ? prev : [...prev, { id: "settings", kind: "settings", path: "/settings", title }]))
    setActiveEditorTabID("settings")
  }

  const selectEditorTab = (tab: EditorTab) => {
    setActiveEditorTabID(tab.id)
    if (tab.kind === "chat") {
      const cleanPath = tab.path.split("?")[0]
      const sid = cleanPath.startsWith(`${chatHomePath}/session/`)
        ? decodeURIComponent(cleanPath.slice(`${chatHomePath}/session/`.length).split("/")[0] || "")
        : ""
      window.dispatchEvent(new CustomEvent("veloce:framework-select-session", { detail: { sessionId: sid } }))
    }
  }

  const closeEditorTab = (tabId: string) => {
    setEditorTabs((prev) => {
      const idx = prev.findIndex((tab) => tab.id === tabId)
      const next = prev.filter((tab) => tab.id !== tabId)
      if (activeEditorTabID === tabId) {
        const fallback = next[idx - 1] ?? next[idx]
        if (fallback) {
          setActiveEditorTabID(fallback.id)
        } else {
          const homeTab: EditorTab = { id: "chat:home", kind: "chat", path: chatHomePath, title: language === "zh" ? "新对话" : "New Chat" }
          setActiveEditorTabID(homeTab.id)
          return [homeTab]
        }
      }
      return next
    })
  }

  const activeTab = editorTabs.find((tab) => tab.id === activeEditorTabID) || editorTabs[0]
  const activeTabPath = (activeTab?.path || chatHomePath).split("?")[0]
  const isSettingsTabActive = activeTab?.kind === "settings"
  const isHomeTabActive = !isSettingsTabActive && (activeTabPath === chatHomePath || activeTabPath.startsWith(`${chatHomePath}/session/`))

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const chatHomePage = useMemo(() => pageForPath("chat", chatHomePath), [chatHomePath])
  const ChatHomeComponent = chatHomePage?.component
  const activePage = useMemo(() => {
    if (isSettingsTabActive || isHomeTabActive) return undefined
    return pageForPath("chat", activeTabPath)
  }, [isSettingsTabActive, isHomeTabActive, activeTabPath])
  const ActivePageComponent = activePage?.component
  const fullHeight = isSettingsTabActive || isHomeTabActive || activePage?.layout === "full"

  return (
    <div className={cn("flex flex-col overflow-hidden", isDesktop ? "desktop-acrylic-window" : "bg-background", viewportHeightClass)}>
      {/* Persistent full-width Top Bar */}
      <DashboardSlot
        name="frame.topbar"
        className="z-30 w-full shrink-0 border-b border-border"
        data={{
          frame: "chat",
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
          actions: (
            <>
              <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))} aria-label={language === "zh" ? "搜索" : "Search"} title={language === "zh" ? "搜索" : "Search"}>
                <Search size={17} />
              </Button>
              <DashboardSlot name="topbar.actions" className="flex items-center gap-3" />
              <div id="chat-header-actions-slot" className="flex items-center gap-1" />
            </>
          ),
        }}
      />

      {/* Persistent Workbench Middle Row */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <WorkbenchSidebar
          open={sidebarOpen}
          setOpen={setSidebarOpen}
          activeTabPath={activeTabPath}
          onOpenTab={openEditorTab}
          onOpenSettings={openSettingsTab}
          isSettingsTabActive={isSettingsTabActive}
          isHomeTabActive={isHomeTabActive}
        />

        <div data-slot="sidebar-inset" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* VS Code Editor Tab Bar */}
          <div className="flex h-9 shrink-0 items-center overflow-x-auto border-b border-border bg-sidebar/60 select-none" role="tablist">
            {editorTabs.map((tab) => {
              const isActive = activeEditorTabID === tab.id
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "group relative flex h-9 shrink-0 items-center gap-1.5 border-r border-border/60 pl-3 pr-2 text-xs transition-colors",
                    isActive
                      ? "bg-background font-medium text-foreground before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-primary"
                      : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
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
                      closeEditorTab(tab.id)
                    }}
                    className={cn("rounded p-0.5 transition-opacity hover:bg-muted", isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100")}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
            <button
              type="button"
              onClick={() => openEditorTab(`${chatHomePath}?new_session=1`, language === "zh" ? "新对话" : "New Chat")}
              title={language === "zh" ? "新建对话标签" : "New chat tab"}
              aria-label={language === "zh" ? "新建对话标签" : "New chat tab"}
              className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Plus size={14} />
            </button>
          </div>

          {/* Main Editor Content: Chat stays mounted so topbar tools & session list never flicker or change */}
          <main className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", fullHeight ? "overflow-hidden bg-background" : "overflow-y-auto bg-muted/20")}>
            {ChatHomeComponent && (
              <div className={cn("h-full min-h-0 w-full flex-1 overflow-hidden", (!isHomeTabActive || isSettingsTabActive) && "hidden")}>
                <ChatHomeComponent />
              </div>
            )}
            {isSettingsTabActive ? (
              <EmbeddedSettingsView initialPath={activeTab?.path} />
            ) : !isHomeTabActive && ActivePageComponent ? (
              <div className={cn("w-full flex-1", fullHeight ? "h-full min-h-0 overflow-hidden" : "min-h-full p-4 sm:p-6 lg:p-8")}>
                <ActivePageComponent />
              </div>
            ) : null}
          </main>
        </div>
      </div>

      {/* Persistent full-width Status Bar */}
      <DashboardSlot name="frame.statusbar" className="w-full shrink-0" data={{ pathname: location.pathname }} />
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
