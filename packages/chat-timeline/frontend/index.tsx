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

function TimelineQuickPanel(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const zh = language === "zh"
  if (!data.session?.id) return null
  const openTimeline = () => {
    const existing = data.tabs?.find((tab) => tab.type === "timeline")
    if (existing) data.onSelectTab?.(existing.id)
    else void data.onCreateTab?.("timeline", zh ? "时间线" : "Timeline")
  }
  return (
    <section className="rounded-md border border-border bg-card shadow-sm">
      <button
        type="button"
        onClick={openTimeline}
        className="flex h-11 w-full items-center justify-between px-3 text-left text-sm font-medium hover:bg-muted/60"
      >
        <span className="flex items-center gap-2">
          <Activity size={16} className="text-primary" />
          <span>{zh ? "时间线" : "Timeline"}</span>
        </span>
        <span className="text-xs text-muted-foreground">{zh ? "打开标签页 →" : "Open tab →"}</span>
      </button>
    </section>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("chat.sidebar.tab-types", TimelineTabType, "chat-timeline.tab-type", 25, "/chat")
  ctx.slot("chat.sidebar.tab-content", TimelineTabContent, "chat-timeline.tab-content", 25, "/chat")
  ctx.slot("chat.sidebar.panels", TimelineQuickPanel, "chat-timeline.quick-panel", 35, "/chat")
}
