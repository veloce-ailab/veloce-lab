import { Activity } from "lucide-react"
import { useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"
import TimelinePage from "./pages/TimelinePage"

type SidebarTab = { id: string; type: string; label: string }
type SidebarTabSlotProps = ChatSlotData & {
  activeTab?: string
  tabs?: SidebarTab[]
  onSelectTab?: (id: string) => void
  onCreateTab?: (type: string, label: string) => Promise<string> | void
}

function TimelineTabType(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const label = language === "zh" ? "时间线" : "Timeline"
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted"
      onClick={() => { void data.onCreateTab?.("timeline", label) }}
    >
      <Activity size={16} />
      {label}
    </button>
  )
}

function TimelineTabContent(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const active = data.tabs?.find((tab) => tab.id === data.activeTab)
  if (active?.type !== "timeline") return null
  return <TimelinePage sessionId={data.session?.id} embedded />
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("chat.sidebar.tab-types", TimelineTabType, "chat-timeline.tab-type", 25, "/chat")
  ctx.slot("chat.sidebar.tab-content", TimelineTabContent, "chat-timeline.tab-content", 25, "/chat")
  ctx.paletteCommand({
    id: "chat-timeline.open",
    category: (lang) => (lang === "zh" ? "时间线" : "Timeline"),
    title: (lang) => (lang === "zh" ? "打开运行时间线标签页" : "Open Run Timeline tab"),
    keywords: ["timeline", "network", "waterfall", "operation", "llm", "时间线", "瀑布流"],
    icon: Activity,
    run: ({ language }) => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
        detail: { type: "timeline", label: language === "zh" ? "时间线" : "Timeline" },
      }))
    },
    order: 36,
  })
}
