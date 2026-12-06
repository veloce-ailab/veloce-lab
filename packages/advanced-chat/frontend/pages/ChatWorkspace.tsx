import { ArrowRight, Bot, Home, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings as SettingsIcon, Terminal, X } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { EmbeddedSettingsTab, SidebarCommunityPanel, SidebarGroupsPanel, SidebarSessionsFallback } from "../components/WorkspaceWorkbench"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { PageTransition } from "@/components/layout/PageTransition"
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar"
import { api, isDesktopTarget } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { withPublicSettingsDefaults, type PublicSettings } from "@/lib/public-settings"
import { cn } from "@/lib/utils"
import { DashboardSlot } from "@/lib/slots"
import {
  DashboardFrameOutlet,
  frameHome,
  nav,
  navItemForPath,
  navItemLabel,
  navSections,
  pageForPath,
  paletteCommands,
  paletteCommandsRevision,
  subscribeExtensions,
  subscribePaletteCommands,
  type DashboardNavItem,
  type DashboardNavSection,
  type DashboardPaletteCommand,
} from "@velocelab/dashboard/frontend"

interface GlobalChatSession {
  id: string
  title?: string
  updated_at?: string
  created_at?: string
  archived?: boolean
}

interface ChatSidebarItem {
  href: string
  label: string
  icon: LucideIcon
  active: boolean
}

type Translate = (key: string) => string

const chatHomePath = "/chat"
const EMPTY_GLOBAL_SESSIONS: GlobalChatSession[] = []

/**
 * The chat frame. It owns the chrome around every `/chat/*` page and nothing
 * else: the pages themselves — including this plugin's own chat page — are
 * contributions, so a package that adds a chat capability only registers a page
 * and appears in the menu below.
 *
 * The menu has two levels. Items in the `direct` section are listed flat;
 * every other section is a heading that opens its own list of pages, which is
 * how a package introduces a new submenu without editing this file.
 */
interface EditorTab {
  id: string
  kind: "chat" | "settings" | "page"
  path: string
  title: string
}

const EDITOR_TABS_KEY = "veloce-workbench-editor-tabs"

function readStoredEditorTabs(): EditorTab[] {
  if (typeof window === "undefined") return []
  try {
    const raw = window.sessionStorage.getItem(EDITOR_TABS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string" && typeof item.path === "string") : []
  } catch {
    return []
  }
}

export default function ChatWorkspace() {
  const location = useLocation()
  const navigate = useNavigate()
  const { language, t } = useI18n()
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false)
  const [globalSearch, setGlobalSearch] = useState("")
  const [selectedPaletteIndex, setSelectedPaletteIndex] = useState(0)
  const paletteRevision = useSyncExternalStore(subscribePaletteCommands, paletteCommandsRevision, paletteCommandsRevision)
  const isCommandMode = globalSearch.trimStart().startsWith(">")
  const commandQuery = isCommandMode ? globalSearch.trimStart().slice(1).trim().toLowerCase() : ""

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setIsGlobalSearchOpen(true)
      } else if (mod && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault()
        setGlobalSearch(">")
        setIsGlobalSearchOpen(true)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const { data: globalSessions = EMPTY_GLOBAL_SESSIONS } = useQuery<GlobalChatSession[]>({
    queryKey: ["advanced-chat-global-session-search"],
    enabled: isGlobalSearchOpen && !isCommandMode,
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/sessions")
      return Array.isArray(res.data) ? res.data : []
    },
  })
  const filteredGlobalSessions = useMemo(() => {
    if (isCommandMode) return []
    const query = globalSearch.trim().toLowerCase()
    return globalSessions.slice()
      .filter((session) => session.archived !== true && Number(session.archived) !== 1)
      .filter((session) => !query || (session.title || "").toLowerCase().includes(query))
      .sort((a, b) => Date.parse(b.updated_at || b.created_at || "") - Date.parse(a.updated_at || a.created_at || ""))
      .slice(0, 50)
  }, [globalSearch, globalSessions, isCommandMode])

  const resolvedCommands = useMemo(() => {
    const resolveText = (value: string | ((lang: string) => string) | undefined) =>
      typeof value === "function" ? value(language) : (value || "")
    const registered = paletteCommands().filter((cmd) => !cmd.when || cmd.when({ pathname: location.pathname }))
    const registeredPaths = new Set(registered.map((cmd) => cmd.path).filter(Boolean))
    // Automatically expose every registered nav page as a navigation command too.
    const navItems = [...nav("chat"), ...nav("settings")]
    const autoNavCommands: DashboardPaletteCommand[] = []
    for (const item of navItems) {
      if (!item.path || registeredPaths.has(item.path)) continue
      registeredPaths.add(item.path)
      autoNavCommands.push({
        id: `nav.${item.id}`,
        category: language === "zh" ? "页面跳转" : "Navigate",
        title: navItemLabel(item, t),
        description: item.path,
        icon: item.icon,
        path: item.path,
        order: 200,
      })
    }
    const all = [...registered, ...autoNavCommands].map((cmd) => ({
      command: cmd,
      title: resolveText(cmd.title),
      category: resolveText(cmd.category),
      description: resolveText(cmd.description),
    }))
    if (!commandQuery) return all
    return all.filter(({ command, title, category, description }) => {
      const haystack = `${category} ${title} ${description} ${command.id} ${command.path || ""} ${(command.keywords || []).join(" ")}`.toLowerCase()
      return haystack.includes(commandQuery)
    })
  }, [paletteRevision, language, location.pathname, t, commandQuery])

  useEffect(() => {
    setSelectedPaletteIndex(0)
  }, [globalSearch, isGlobalSearchOpen])

  const closeGlobalSearch = () => {
    setIsGlobalSearchOpen(false)
    setGlobalSearch("")
  }

  const executePaletteCommand = (cmd: DashboardPaletteCommand) => {
    closeGlobalSearch()
    if (cmd.run) {
      void cmd.run({
        language,
        pathname: location.pathname,
        navigate: (path) => navigate(path),
        close: closeGlobalSearch,
      })
    }
    if (cmd.path) {
      navigate(cmd.path)
    }
  }
  const { data: settings, isLoading: isSettingsLoading } = useQuery<PublicSettings>({
    queryKey: ["public-settings"],
    queryFn: async () => {
      const res = await api.get("/public/settings")
      return res.data
    },
  })
  const publicSettings = withPublicSettingsDefaults(settings)
  const isDesktop = isDesktopTarget()
  const isHome = location.pathname === chatHomePath || location.pathname.startsWith(`${chatHomePath}/session/`)
  const [editorTabs, setEditorTabs] = useState<EditorTab[]>(readStoredEditorTabs)
  const [activeEditorTabID, setActiveEditorTabID] = useState<string>("")
  const isSettingsTabActive = activeEditorTabID === "settings"

  const fullHeight = isSettingsTabActive || pageForPath("chat", location.pathname)?.layout === "full"
  const transitionKey = isHome ? chatHomePath : location.pathname
  const viewportHeightClass = isDesktopTarget() ? "h-full" : "h-dvh"

  // Sync current route into editor tabs automatically
  useEffect(() => {
    const fullPath = `${location.pathname}${location.search || ""}`
    const tabId = location.pathname.startsWith(`${chatHomePath}/session/`)
      ? `chat:${location.pathname}`
      : location.pathname === chatHomePath
        ? "chat:home"
        : `page:${fullPath}`
    const item = navItemForPath("chat", location.pathname)
    const defaultTitle = location.pathname.startsWith(`${chatHomePath}/session/`)
      ? (language === "zh" ? "对话" : "Chat")
      : location.pathname === chatHomePath
        ? (language === "zh" ? "新对话" : "New Chat")
        : item
          ? navItemLabel(item, t)
          : location.pathname.split("/").filter(Boolean).at(-1) || "Page"
    setEditorTabs((prev) => {
      if (prev.some((tab) => tab.id === tabId)) return prev
      return [
        ...prev,
        {
          id: tabId,
          kind: isHome ? "chat" : "page",
          path: fullPath,
          title: defaultTitle,
        },
      ]
    })
    setActiveEditorTabID((current) => (current === "settings" ? current : tabId))
  }, [location.pathname, location.search, chatHomePath, isHome, language, t])

  useEffect(() => {
    try {
      window.sessionStorage.setItem(EDITOR_TABS_KEY, JSON.stringify(editorTabs))
    } catch {
      // ignore storage errors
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
          ? prev.map((tab) => (tab.id === tabId ? { ...tab, title } : tab))
          : prev
      }
      return [
        ...prev,
        {
          id: tabId,
          kind: isChatPath ? "chat" : "page",
          path,
          title: title || (language === "zh" ? "标签页" : "Tab"),
        },
      ]
    })
    setActiveEditorTabID(tabId)
    navigate(path)
  }

  const openSettingsTab = () => {
    const title = language === "zh" ? "设置" : language === "ja" ? "設定" : "Settings"
    setEditorTabs((prev) =>
      prev.some((tab) => tab.id === "settings")
        ? prev
        : [...prev, { id: "settings", kind: "settings", path: "/settings", title }],
    )
    setActiveEditorTabID("settings")
  }

  const selectEditorTab = (tab: EditorTab) => {
    setActiveEditorTabID(tab.id)
    if (tab.kind !== "settings") {
      navigate(tab.path)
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
          if (fallback.kind !== "settings") navigate(fallback.path)
        } else {
          setActiveEditorTabID("chat:home")
          navigate(`${chatHomePath}?new_session=1`)
        }
      }
      return next
    })
  }

  useEffect(() => {
    if (!isDesktopTarget()) {
      return
    }
    const item = navItemForPath("chat", location.pathname)
    const title = item ? navItemLabel(item, t) : t("nav.chat")
    window.parent?.postMessage({ type: "veloce-desktop-tab-title", title, path: location.pathname }, "*")
  }, [location.pathname, t])

  if (isSettingsLoading) {
    return (
      <div className={cn("flex items-center justify-center bg-background text-sm text-muted-foreground", viewportHeightClass)}>
        {t("common.loading")}
      </div>
    )
  }

  return (
    <SidebarProvider className={cn("flex flex-col overflow-hidden", isDesktop ? "desktop-acrylic-window" : "bg-background", viewportHeightClass)}>
      {/* Full-width persistent VS Code Top Bar */}
      <DashboardSlot
        name="frame.topbar"
        className="z-30 w-full shrink-0 border-b border-border"
        data={{
          frame: "chat",
          leading: <SidebarTrigger className="h-8 w-8 md:hidden" aria-label={t("advancedChat.openMenu")} />,
          actions: (
            <>
              <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setIsGlobalSearchOpen(true)} aria-label={language === "zh" ? "搜索会话" : "Search sessions"} title={language === "zh" ? "搜索会话" : "Search sessions"}><Search size={17} /></Button>
              <DashboardSlot name="topbar.actions" className="flex items-center gap-3" />
              <div id="chat-header-actions-slot" className="flex items-center gap-1" />
            </>
          ),
        }}
      />

      {/* Workbench Middle Row: Left Sidebar + Editor Area */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <ChatWorkspaceSidebar
        onOpenTab={openEditorTab}
        onOpenSettings={openSettingsTab}
        isSettingsTabActive={isSettingsTabActive}
      />
      <SidebarInset className="h-full min-h-0 min-w-0 flex-1 overflow-hidden">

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
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => selectEditorTab(tab)}
                className="max-w-[160px] truncate"
              >
                {tab.title}
              </button>
              <button
                type="button"
                aria-label={language === "zh" ? "关闭标签页" : "Close tab"}
                onClick={(e) => {
                  e.stopPropagation()
                  closeEditorTab(tab.id)
                }}
                className={cn(
                  "rounded p-0.5 transition-opacity hover:bg-muted",
                  isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100",
                )}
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

      <div className={cn("flex min-h-0 flex-1 overflow-hidden", fullHeight && "bg-background")}>
        <main className={cn("flex min-h-0 min-w-0 flex-1 flex-col", fullHeight ? "overflow-hidden" : "overflow-y-auto bg-muted/20")}>
          {isSettingsTabActive ? (
            <EmbeddedSettingsTab />
          ) : (
            <>
              <div className={cn("w-full flex-1", fullHeight ? "h-full min-h-0 overflow-hidden" : "min-h-full p-4 sm:p-6 lg:p-8")}>
                <PageTransition transitionKey={transitionKey} className={cn("page-shell-transition", fullHeight && "h-full min-h-0")}>
                  <div className={cn(fullHeight ? "h-full min-h-0" : "space-y-6")}>
                    <DashboardFrameOutlet frame="chat" fallback={chatHomePath} />
                  </div>
                </PageTransition>
              </div>
              {!fullHeight && publicSettings.footer_text && (
                <footer className="border-t px-4 py-4 text-center text-sm text-muted-foreground sm:px-6 lg:px-8">
                  {publicSettings.footer_text}
                </footer>
              )}
            </>
          )}
        </main>
      </div>
      </SidebarInset>
      </div>
      {/* Full-width persistent VS Code Status Bar */}
      <DashboardSlot name="frame.statusbar" className="w-full shrink-0" data={{ pathname: location.pathname }} />
      <Dialog open={isGlobalSearchOpen} onOpenChange={(open) => { setIsGlobalSearchOpen(open); if (!open) setGlobalSearch("") }}>
        <DialogContent className="max-h-[75vh] max-w-lg overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-3.5 pr-12">
            <DialogTitle className="flex items-center gap-2 text-sm">
              {isCommandMode ? <Terminal size={15} className="text-primary" /> : <Search size={15} className="text-muted-foreground" />}
              <span>
                {isCommandMode
                  ? (language === "zh" ? "命令面板" : "Command Palette")
                  : (language === "zh" ? "搜索会话与命令" : "Search sessions & commands")}
              </span>
              <span className="ml-auto font-mono text-[11px] font-normal text-muted-foreground">
                {isCommandMode ? "Enter" : "Ctrl+K · >"}
              </span>
            </DialogTitle>
          </DialogHeader>
          <div className="p-4">
            <Input
              autoFocus
              value={globalSearch}
              onChange={(event) => setGlobalSearch(event.target.value)}
              onKeyDown={(event) => {
                const count = isCommandMode ? resolvedCommands.length : filteredGlobalSessions.length
                if (count === 0) return
                if (event.key === "ArrowDown") {
                  event.preventDefault()
                  setSelectedPaletteIndex((prev) => (prev + 1) % count)
                } else if (event.key === "ArrowUp") {
                  event.preventDefault()
                  setSelectedPaletteIndex((prev) => (prev - 1 + count) % count)
                } else if (event.key === "Enter") {
                  event.preventDefault()
                  if (isCommandMode) {
                    const item = resolvedCommands[selectedPaletteIndex]
                    if (item) executePaletteCommand(item.command)
                  } else {
                    const session = filteredGlobalSessions[selectedPaletteIndex]
                    if (session) {
                      navigate(`/chat/session/${encodeURIComponent(session.id)}`)
                      closeGlobalSearch()
                    }
                  }
                }
              }}
              placeholder={language === "zh" ? "搜索会话标题，或输入 > 执行命令" : "Search sessions, or type > for commands"}
              aria-label={language === "zh" ? "搜索会话标题，或输入 > 执行命令" : "Search sessions, or type > for commands"}
              className="h-10 font-mono text-sm"
            />
            <div className="mt-3 max-h-[48vh] overflow-y-auto rounded-md border p-1">
              {isCommandMode ? (
                resolvedCommands.length === 0 ? (
                  <div className="px-3 py-10 text-center text-sm text-muted-foreground">
                    {language === "zh" ? "没有匹配的命令" : "No matching commands"}
                  </div>
                ) : resolvedCommands.map(({ command, title, category, description }, idx) => {
                  const Icon = command.icon || (command.path && !command.run ? ArrowRight : Terminal)
                  const active = idx === selectedPaletteIndex
                  return (
                    <button
                      key={command.id}
                      type="button"
                      onMouseEnter={() => setSelectedPaletteIndex(idx)}
                      className={cn(
                        "flex min-h-10 w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left transition-colors",
                        active ? "bg-muted text-foreground" : "hover:bg-muted/60",
                      )}
                      onClick={() => executePaletteCommand(command)}
                    >
                      <Icon size={15} className="shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 truncate text-sm font-medium">
                          {category && <span className="text-muted-foreground">{category}:</span>}
                          <span className="truncate">{title}</span>
                        </div>
                        {description && <div className="truncate text-xs text-muted-foreground">{description}</div>}
                      </div>
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {command.shortcut || (command.run ? (language === "zh" ? "执行" : "Run") : (language === "zh" ? "页面" : "Go"))}
                      </span>
                    </button>
                  )
                })
              ) : filteredGlobalSessions.length === 0 ? (
                <div className="px-3 py-10 text-center text-sm text-muted-foreground">{language === "zh" ? "没有找到会话" : "No sessions found"}</div>
              ) : filteredGlobalSessions.map((session, idx) => (
                <button
                  key={session.id}
                  type="button"
                  onMouseEnter={() => setSelectedPaletteIndex(idx)}
                  className={cn(
                    "flex min-h-10 w-full items-center rounded px-2 text-left transition-colors",
                    idx === selectedPaletteIndex ? "bg-muted text-foreground" : "hover:bg-muted/60",
                  )}
                  onClick={() => { navigate(`/chat/session/${encodeURIComponent(session.id)}`); closeGlobalSearch() }}
                >
                  <span className="truncate text-sm font-medium">{session.title || (language === "zh" ? "未命名会话" : "Untitled session")}</span>
                </button>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </SidebarProvider>
  )
}

function ChatWorkspaceSidebar({
  onOpenTab,
  onOpenSettings,
  isSettingsTabActive,
}: {
  onOpenTab: (path: string, title?: string) => void
  onOpenSettings: () => void
  isSettingsTabActive: boolean
}) {
  const { isMobile, open } = useSidebar()

  return (
    <Sidebar
      variant="sidebar"
      collapsible={isMobile ? "offcanvas" : "icon"}
      className="motion-reduce:transition-none [&>[data-slot=sidebar-inner]]:overflow-hidden"
    >
      <ChatSidebar
        compact={!isMobile && !open}
        sessionSlotID="chat-sessions-sidebar-slot"
        onOpenTab={onOpenTab}
        onOpenSettings={onOpenSettings}
        isSettingsTabActive={isSettingsTabActive}
      />
    </Sidebar>
  )
}

function ChatSidebar({
  className,
  onNavigate,
  sessionSlotID,
  compact = false,
  onOpenTab,
  onOpenSettings,
  isSettingsTabActive,
}: {
  className?: string
  onNavigate?: () => void
  sessionSlotID?: string
  compact?: boolean
  onOpenTab: (path: string, title?: string) => void
  onOpenSettings: () => void
  isSettingsTabActive: boolean
}) {
  const location = useLocation()
  const { isMobile, open, setOpen, setOpenMobile } = useSidebar()
  const { language, t } = useI18n()
  const [, refreshNavigation] = useState(0)
  const settingsPath = frameHome("settings")
  useEffect(() => subscribeExtensions(() => refreshNavigation((value) => value + 1)), [])
  const homeItem: ChatSidebarItem = {
    href: `${chatHomePath}?new_session=1`,
    label: language === "zh" ? "对话" : language === "ja" ? "チャット" : "Chat",
    icon: Home,
    active: location.pathname === chatHomePath || location.pathname.startsWith(`${chatHomePath}/session/`),
  }
  const sections = chatSections(location.pathname, t, language)
  const flatItems = sections.filter((section) => section.id === "direct").flatMap((section) => section.items)
  const submenus = sections.filter((section) => section.id !== "direct" && section.items.length > 0)
  const [activeView, setActiveView] = useState<string>("chat")
  const activeSection = submenus.find((section) => section.id === activeView)

  const handleNavigation = () => {
    onNavigate?.()
    if (isMobile) {
      setOpenMobile(false)
    }
  }

  const toggleOrSelectView = (viewId: string) => {
    if (activeView === viewId && !isMobile) {
      setOpen(!open)
    } else {
      setActiveView(viewId)
      if (!open && !isMobile) setOpen(true)
    }
  }

  const headerTitle =
    activeView === "groups"
      ? (language === "zh" ? "聊天群组" : "Chat Groups")
      : activeView === "community"
        ? (language === "zh" ? "社区" : "Community")
        : activeSection
          ? activeSection.label
          : homeItem.label

  const renderSidebarLink = (item: ChatSidebarItem) => (
    <button
      key={item.href}
      type="button"
      onClick={() => {
        onOpenTab(item.href, item.label)
        handleNavigation()
      }}
      className={cn(
        "relative flex h-8 w-full min-w-0 items-center gap-2.5 px-3 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
        item.active && !isSettingsTabActive
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-primary"
          : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      <item.icon size={15} className={cn("shrink-0", item.active && !isSettingsTabActive ? "text-primary" : "opacity-80")} />
      <span className="flex-1 truncate">{item.label}</span>
    </button>
  )

  return (
    <div className={cn("relative flex h-full min-h-0 w-full flex-row overflow-hidden bg-sidebar text-sidebar-foreground select-none", className)}>
      {/* VS Code Activity Bar (left 48px icon rail) */}
      <div className="flex w-12 shrink-0 flex-col items-center border-r border-sidebar-border/80 bg-sidebar py-1.5">
        <div className="flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
          <button
            type="button"
            title={homeItem.label}
            aria-label={homeItem.label}
            aria-pressed={!compact && activeView === "chat"}
            onClick={() => toggleOrSelectView("chat")}
            className={cn(
              "relative flex h-11 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
              !compact && activeView === "chat"
                ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
            )}
          >
            <Home size={20} strokeWidth={1.75} />
          </button>

          {flatItems.map((item) => {
            const isGroups = item.href === "/chat/groups"
            const isCommunity = item.href === "/chat/community"
            if (isGroups || isCommunity) {
              const viewId = isGroups ? "groups" : "community"
              const isActive = !compact && activeView === viewId
              return (
                <button
                  key={item.href}
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  aria-pressed={isActive}
                  onClick={() => toggleOrSelectView(viewId)}
                  className={cn(
                    "relative flex h-11 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
                    isActive
                      ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                      : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
                  )}
                >
                  <item.icon size={20} strokeWidth={1.75} />
                </button>
              )
            }
            return (
              <button
                key={item.href}
                type="button"
                onClick={() => {
                  onOpenTab(item.href, item.label)
                  handleNavigation()
                }}
                title={item.label}
                aria-label={item.label}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
                  item.active && !isSettingsTabActive
                    ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                    : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
                )}
              >
                <item.icon size={20} strokeWidth={1.75} />
              </button>
            )
          })}

          {submenus.map((section) => {
            const firstItem = section.items[0]
            const Icon = firstItem.icon
            const isActive = !compact && activeView === section.id
            return (
              <button
                key={section.id}
                type="button"
                title={section.label}
                aria-label={section.label}
                aria-pressed={isActive}
                onClick={() => toggleOrSelectView(section.id)}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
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
          {settingsPath && (
            <button
              type="button"
              onClick={() => {
                onOpenSettings()
                handleNavigation()
              }}
              aria-label={language === "zh" ? "设置" : language === "ja" ? "設定" : "Settings"}
              title={language === "zh" ? "设置" : language === "ja" ? "設定" : "Settings"}
              className={cn(
                "relative flex h-10 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
                isSettingsTabActive
                  ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                  : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
              )}
            >
              <SettingsIcon size={19} strokeWidth={1.75} />
            </button>
          )}
          {!isMobile && (
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              aria-label={language === "zh" ? (open ? "收起侧边栏" : "展开侧边栏") : language === "ja" ? (open ? "サイドバーを閉じる" : "サイドバーを開く") : (open ? "Collapse sidebar" : "Expand sidebar")}
              title={language === "zh" ? (open ? "收起侧边栏" : "展开侧边栏") : language === "ja" ? (open ? "サイドバーを閉じる" : "サイドバーを開く") : (open ? "Collapse sidebar" : "Expand sidebar")}
              className="flex h-9 w-full items-center justify-center text-sidebar-foreground/55 transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring"
            >
              {open ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            </button>
          )}
        </div>
      </div>

      {/* VS Code Primary Side Bar (panel content) */}
      <div
        inert={compact || undefined}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden transition-opacity duration-150 motion-reduce:transition-none",
          compact ? "hidden" : "flex",
        )}
      >
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-sidebar-border/70 px-3">
          <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-sidebar-foreground/70">
            {headerTitle}
          </span>
        </div>

        {activeView === "groups" ? (
          <SidebarGroupsPanel onOpenTab={(p, title) => { onOpenTab(p, title); handleNavigation() }} />
        ) : activeView === "community" ? (
          <SidebarCommunityPanel onOpenTab={(p, title) => { onOpenTab(p, title); handleNavigation() }} />
        ) : activeSection ? (
          <nav className="min-h-0 flex-1 overflow-y-auto py-1.5">
            <div className="space-y-0.5">
              {activeSection.items.map((item) => renderSidebarLink(item))}
            </div>
            <div className="mt-2 px-2">
              <DashboardSlot name="sidebar.navigation.after" scope="/chat" />
            </div>
          </nav>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="shrink-0 p-2.5">
              <button
                type="button"
                onClick={() => {
                  onOpenTab(homeItem.href, language === "zh" ? "新对话" : "New Chat")
                  handleNavigation()
                }}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring"
              >
                <Home size={14} />
                <span className="truncate">{language === "zh" ? "新建对话" : language === "ja" ? "新しい会話" : "New chat"}</span>
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-2">
              <DashboardSlot name="sidebar.navigation.before" scope="/chat" />
              {homeItem.active && !isSettingsTabActive ? (
                <div id={sessionSlotID} className="min-h-0 flex-1 overflow-hidden" />
              ) : (
                <SidebarSessionsFallback
                  onOpenTab={(p, title) => {
                    onOpenTab(p, title)
                    handleNavigation()
                  }}
                />
              )}
              <DashboardSlot name="sidebar.navigation.after" scope="/chat" />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

interface ChatSidebarSection {
  id: string
  label: string
  items: ChatSidebarItem[]
}

/**
 * Sections come from the contributions: a package may declare one
 * (`group: { id, labelKey, order }`) or join an existing one by id. This frame
 * only backstops the buckets nobody owns, so a new submenu needs no edit here.
 */
function chatSections(pathname: string, t: Translate, language: string): ChatSidebarSection[] {
  return navSections("chat").map((section) => ({
    id: section.id,
    label: chatSectionLabel(section, t, language),
    items: section.items.map((item) => chatSidebarItem(item, pathname, t)),
  }))
}

function chatSidebarItem(item: DashboardNavItem, pathname: string, t: Translate): ChatSidebarItem {
  const active = pathname === item.path || pathname.startsWith(`${item.path}/`)
  return { href: item.path, label: navItemLabel(item, t), icon: (item.icon as LucideIcon | undefined) || Bot, active }
}

function chatSectionLabel(section: DashboardNavSection, t: Translate, language: string) {
  if (section.label) {
    return section.label
  }
  if (section.labelKey) {
    const label = t(section.labelKey)
    if (label !== section.labelKey) {
      return label
    }
  }
  return chatFallbackSectionLabel(section.id, language)
}

function chatFallbackSectionLabel(id: string, language: string) {
  const labels: Record<string, [string, string, string]> = {
    direct: ["直接访问", "Direct", "直接アクセス"],
    library: ["库", "Library", "ライブラリ"],
    workflow: ["工作流", "Workflows", "ワークフロー"],
    agents: ["代理", "Agents", "エージェント"],
  }
  const value = labels[id] || [id, id, id]
  return language === "zh" ? value[0] : language === "ja" ? value[2] : value[1]
}
