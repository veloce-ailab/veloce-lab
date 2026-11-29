import { MessageSquareMore } from "lucide-react"
import { useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"
import SideAskPanel, { type SideAskChatMessage } from "./SideAskPanel"

type SidebarTab = { id: string; type: string; label: string; state?: Record<string, unknown> }
type SidebarTabSlotProps = ChatSlotData & {
  activeTab?: string
  tabs?: SidebarTab[]
  activeTabState?: Record<string, unknown>
  onSelectTab?: (id: string) => void
  onCreateTab?: (type: string, label: string, state?: Record<string, unknown>) => Promise<string> | void
  onUpdateTab?: (id: string, state: Record<string, unknown>, label?: string) => Promise<void> | void
}

function SideAskTabType(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const label = language === "zh" ? "侧边问话" : "Side Ask"
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted"
      onClick={() => { void data.onCreateTab?.("side-ask", label, { messages: [] }) }}
    >
      <MessageSquareMore size={16} />
      {label}
    </button>
  )
}

function SideAskTabContent(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const active = data.tabs?.find((tab) => tab.id === data.activeTab)
  if (active?.type !== "side-ask") return null
  const initialMessages = Array.isArray(active.state?.messages)
    ? (active.state.messages as SideAskChatMessage[])
    : []
  const fallbackModel = String((data.session as Record<string, unknown> | undefined)?.model_name ?? "")
  return (
    <SideAskPanel
      sessionId={data.session?.id}
      tabId={active.id}
      fallbackModel={fallbackModel}
      initialMessages={initialMessages}
      onPersistMessages={(messages) => {
        void data.onUpdateTab?.(active.id, { ...(active.state ?? {}), messages })
      }}
    />
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("chat.sidebar.tab-types", SideAskTabType, "chat-side-ask.tab-type", 22, "/chat")
  ctx.slot("chat.sidebar.tab-content", SideAskTabContent, "chat-side-ask.tab-content", 22, "/chat")
  ctx.paletteCommand({
    id: "chat-side-ask.open",
    category: (lang) => (lang === "zh" ? "侧边问话" : "Side Ask"),
    title: (lang) => (lang === "zh" ? "打开侧边问话标签页" : "Open Side Ask tab"),
    keywords: ["side", "ask", "chat", "question", "status", "侧边", "问话", "副对话", "状态"],
    icon: MessageSquareMore,
    run: ({ language }) => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
        detail: { type: "side-ask", label: language === "zh" ? "侧边问话" : "Side Ask" },
      }))
    },
    order: 35,
  })
}
