import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BookOpen, MessageSquare, MessagesSquare, Plus, Settings as SettingsIcon, Sparkles, UserRound } from "lucide-react"
import {
  api,
  cn,
  navItemLabel,
  navSections,
  pageForPath,
  useI18n,
} from "@velocelab/dashboard/frontend"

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

interface SidebarSessionRow {
  id: string
  title?: string
  updated_at?: string
  created_at?: string
  archived?: boolean | number
}

export function SidebarSessionsFallback({
  onOpenTab,
}: {
  onOpenTab: (path: string, title: string) => void
}) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: sessions = [], isLoading } = useQuery<SidebarSessionRow[]>({
    queryKey: ["sidebar-fallback-sessions"],
    queryFn: async () => {
      const res = await api.get("/user/advanced-chat/sessions")
      const list: SidebarSessionRow[] = Array.isArray(res.data) ? res.data : []
      return list
        .filter((s) => s.archived !== true && Number(s.archived) !== 1)
        .sort(
          (a, b) =>
            Date.parse(b.updated_at || b.created_at || "") -
            Date.parse(a.updated_at || a.created_at || ""),
        )
    },
  })

  if (isLoading) {
    return (
      <div className="px-2 py-6 text-center text-xs text-muted-foreground">
        {zh ? "加载中..." : "Loading..."}
      </div>
    )
  }
  if (sessions.length === 0) {
    return (
      <div className="px-2 py-6 text-center text-xs text-muted-foreground">
        {zh ? "暂无会话" : "No sessions"}
      </div>
    )
  }
  return (
    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
      {sessions.map((session) => {
        const title = session.title || (zh ? "未命名会话" : "Untitled session")
        return (
          <button
            key={session.id}
            type="button"
            onClick={() =>
              onOpenTab(`/chat/session/${encodeURIComponent(session.id)}`, title)
            }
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

export function SidebarGroupsPanel({
  onOpenTab,
}: {
  onOpenTab: (path: string, title: string) => void
}) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: groups = [], isLoading } = useQuery<ChatGroupRow[]>({
    queryKey: ["sidebar-chat-groups"],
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
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {zh ? "加载中..." : "Loading..."}
          </div>
        ) : groups.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {zh ? "暂无群组，点击上方新建" : "No groups yet."}
          </div>
        ) : (
          <div className="space-y-0.5">
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() =>
                  onOpenTab(
                    `/chat/groups?group=${encodeURIComponent(group.id)}`,
                    group.name || (zh ? "聊天群组" : "Group"),
                  )
                }
                className="flex w-full min-w-0 items-center gap-2 rounded px-2.5 py-2 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
              >
                <MessagesSquare size={14} className="shrink-0 opacity-75" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{group.name}</div>
                  {group.description && (
                    <div className="truncate text-[11px] text-muted-foreground">
                      {group.description}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function SidebarCommunityPanel({
  onOpenTab,
}: {
  onOpenTab: (path: string, title: string) => void
}) {
  const { language } = useI18n()
  const zh = language === "zh"
  const { data: skills = [], isLoading } = useQuery<CommunitySkillRow[]>({
    queryKey: ["sidebar-community-skills"],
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
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">
            {zh ? "加载中..." : "Loading..."}
          </div>
        ) : skills.length === 0 ? (
          <div className="px-2 py-4 text-center text-xs text-muted-foreground">
            {zh ? "暂无社区 Skill" : "No community skills."}
          </div>
        ) : (
          <div className="space-y-0.5">
            {skills.map((skill) => (
              <button
                key={skill.id}
                type="button"
                onClick={() =>
                  onOpenTab(
                    `/chat/community/skills/${encodeURIComponent(skill.id)}`,
                    skill.name || "Skill",
                  )
                }
                className="flex w-full min-w-0 items-center gap-2 rounded px-2.5 py-1.5 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
              >
                <Sparkles size={13} className="shrink-0 opacity-75" />
                <div className="min-w-0 flex-1">
                  <div className="truncate">{skill.name}</div>
                  {skill.description && (
                    <div className="truncate text-[11px] text-muted-foreground">
                      {skill.description}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function EmbeddedSettingsTab() {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const sections = useMemo(() => navSections("settings"), [])
  const firstPath = sections[0]?.items[0]?.path || "/settings/theme"
  const [activePath, setActivePath] = useState(firstPath)

  const currentPage = useMemo(() => pageForPath("settings", activePath), [activePath])
  const PageComponent = currentPage?.component
  const isFullLayout = currentPage?.layout === "full"

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background">
      {/* Embedded Settings Left Nav (reuses all plugin-registered settings items without changing any API) */}
      <aside className="flex w-52 shrink-0 flex-col overflow-y-auto border-r border-border bg-sidebar/50 py-3 select-none">
        <div className="mb-2 flex items-center gap-2 px-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <SettingsIcon size={13} />
          <span>{zh ? "设置" : "Settings"}</span>
        </div>
        <div className="space-y-4 px-2">
          {sections.map((section) => {
            const sectionLabel = section.labelKey
              ? t(section.labelKey)
              : section.label || section.id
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

      {/* Embedded Settings Content Area */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          isFullLayout ? "overflow-hidden" : "overflow-y-auto p-6",
        )}
      >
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
