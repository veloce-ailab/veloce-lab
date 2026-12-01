import { useQuery } from "@tanstack/react-query"
import { Bot } from "lucide-react"
import { api, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"
import SubagentPanel, { type SubagentTask } from "./SubagentPanel"

type SidebarTab = { id: string; type: string; label: string; state?: Record<string, unknown> }
type SidebarTabSlotProps = ChatSlotData & {
  activeTab?: string
  tabs?: SidebarTab[]
  onSelectTab?: (id: string) => void
  onCreateTab?: (type: string, label: string, state?: Record<string, unknown>) => Promise<string> | void
}

function openSubagentTab(language: string) {
  window.dispatchEvent(
    new CustomEvent("veloce:sidebar-open-tab", {
      detail: { type: "subagent", label: language === "zh" ? "子代理" : "Sub-agents" },
    }),
  )
}

function SubagentToolbarButton(props: Record<string, unknown>) {
  const data = props as ChatSlotData
  const { language } = useI18n()
  const sessionId = data.session?.id

  const tasksQuery = useQuery<SubagentTask[]>({
    queryKey: ["chat-subagents", sessionId ?? ""],
    enabled: Boolean(sessionId),
    refetchInterval: (query) => {
      const list = Array.isArray(query.state.data) ? query.state.data : []
      const hasActive = list.some((t) => t.status === "queued" || t.status === "running")
      return hasActive ? 2000 : 10000
    },
    queryFn: async () => {
      if (!sessionId) return []
      const res = await api.get(`/user/chat-subagents?session_id=${encodeURIComponent(sessionId)}`)
      return Array.isArray(res.data) ? (res.data as SubagentTask[]) : []
    },
  })

  if (!sessionId) return null

  const tasks = tasksQuery.data ?? []
  const activeCount = tasks.filter((t) => t.status === "queued" || t.status === "running").length
  const title =
    language === "zh"
      ? activeCount > 0
        ? `子代理（${activeCount} 运行中 / 共 ${tasks.length}）`
        : `子代理（${tasks.length}）`
      : activeCount > 0
        ? `Sub-agents (${activeCount} active / ${tasks.length} total)`
        : `Sub-agents (${tasks.length})`

  return (
    <button
      type="button"
      onClick={() => openSubagentTab(language)}
      title={title}
      aria-label={title}
      className="relative inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      <Bot size={16} className={activeCount > 0 ? "animate-pulse text-primary" : ""} />
      {tasks.length > 0 && (
        <span
          className={`absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-medium leading-none ${
            activeCount > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
          }`}
        >
          {activeCount > 0 ? activeCount : tasks.length}
        </span>
      )}
    </button>
  )
}

function SubagentTabType(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const label = language === "zh" ? "子代理" : "Sub-agents"
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted"
      onClick={() => {
        void data.onCreateTab?.("subagent", label)
      }}
    >
      <Bot size={16} />
      {label}
    </button>
  )
}

function SubagentTabContent(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const active = data.tabs?.find((tab) => tab.id === data.activeTab)
  if (active?.type !== "subagent") return null
  return <SubagentPanel sessionId={data.session?.id} onSendToChat={data.sendMessage} />
}

export function apply(ctx: DashboardContext) {
  ctx.slot("chat.toolbar.sidebar", SubagentToolbarButton, "chat-subagent.toolbar", 18, "/chat")
  ctx.slot("chat.sidebar.tab-types", SubagentTabType, "chat-subagent.tab-type", 24, "/chat")
  ctx.slot("chat.sidebar.tab-content", SubagentTabContent, "chat-subagent.tab-content", 24, "/chat")
  ctx.paletteCommand({
    id: "chat-subagent.open",
    category: (lang) => (lang === "zh" ? "子代理" : "Sub-agents"),
    title: (lang) => (lang === "zh" ? "打开子代理面板" : "Open Sub-agents tab"),
    keywords: ["subagent", "sub-agent", "delegate", "agent", "task", "子代理", "委派", "并行"],
    icon: Bot,
    run: ({ language }) => openSubagentTab(language),
    order: 37,
  })
}

export default apply
