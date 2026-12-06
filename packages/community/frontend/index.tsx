import { useQuery } from "@tanstack/react-query"
import { BookOpen, Sparkles, UserRound, Users } from "lucide-react"
import { api, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import Community from "./pages/Community"

interface CommunitySkillItem {
  id: string
  name: string
  description?: string
}

function CommunitySidebarView(props: Record<string, unknown>) {
  const { language } = useI18n()
  const zh = language === "zh"
  const activeView = String(props.activeView ?? "")
  const onOpenTab = props.onOpenTab as ((path: string, title?: string) => void) | undefined

  const { data: skills = [], isLoading } = useQuery<CommunitySkillItem[]>({
    queryKey: ["community-sidebar-skills"],
    enabled: activeView === "chat-community",
    queryFn: async () => {
      const res = await api.get("/community/skills")
      const items = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.items) ? res.data.items : []
      return items.slice(0, 25)
    },
  })

  if (activeView !== "chat-community") return null

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 space-y-0.5 border-b border-sidebar-border/70 p-2">
        <button
          type="button"
          onClick={() => onOpenTab?.("/chat/community", zh ? "社区广场" : "Community")}
          className="flex h-8 w-full items-center gap-2 rounded px-2.5 text-left text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
        >
          <UserRound size={14} className="shrink-0 opacity-75" />
          <span className="truncate">{zh ? "浏览社区全部内容" : "Browse Community"}</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenTab?.("/chat/community?tab=knowledge-bases", zh ? "社区知识库" : "Community Knowledge")}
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
                onClick={() => onOpenTab?.(`/chat/community/skills/${encodeURIComponent(skill.id)}`, skill.name || "Skill")}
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

export function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/community",
    component: Community,
    nav: { id: "chat-community", label: "社区", icon: Users, order: 10, scope: "chat", group: "direct" },
  })
  ctx.page({ frame: "chat", path: "/chat/community/characters/:id", component: Community })
  ctx.page({ frame: "chat", path: "/chat/community/knowledge-bases/:knowledgeBaseID", component: Community })
  ctx.page({ frame: "chat", path: "/chat/community/skills/:skillID", component: Community })
  ctx.slot("framework.sidebar.view", CommunitySidebarView, "community.sidebar", 10)
}

export default apply
