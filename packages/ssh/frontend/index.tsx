import { TerminalSquare } from "lucide-react"
import { useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"
import SshSidebarPanel from "./SshSidebarPanel"

type SidebarTab = { id: string; type: string; label: string; state?: Record<string, unknown> }
type SidebarTabSlotProps = ChatSlotData & {
  activeTab?: string
  tabs?: SidebarTab[]
  onSelectTab?: (id: string) => void
  onCreateTab?: (type: string, label: string, state?: Record<string, unknown>) => Promise<string> | void
}

function SshTabType(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const { language } = useI18n()
  const label = language === "zh" ? "SSH 连接" : "SSH"
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted"
      onClick={() => { void data.onCreateTab?.("ssh", label) }}
    >
      <TerminalSquare size={16} />
      {label}
    </button>
  )
}

function SshTabContent(props: Record<string, unknown>) {
  const data = props as SidebarTabSlotProps
  const active = data.tabs?.find((tab) => tab.id === data.activeTab)
  if (active?.type !== "ssh") return null
  return <SshSidebarPanel />
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("chat.sidebar.tab-types", SshTabType, "ssh.tab-type", 28, "/chat")
  ctx.slot("chat.sidebar.tab-content", SshTabContent, "ssh.tab-content", 28, "/chat")
  ctx.paletteCommand({
    id: "ssh.open",
    category: (lang) => (lang === "zh" ? "SSH 连接" : "SSH"),
    title: (lang) => (lang === "zh" ? "打开 SSH 活跃连接标签页" : "Open SSH Connections tab"),
    keywords: ["ssh", "remote", "server", "sftp", "terminal", "远程", "服务器", "连接"],
    icon: TerminalSquare,
    run: ({ language }) => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
        detail: { type: "ssh", label: language === "zh" ? "SSH 连接" : "SSH" },
      }))
    },
    order: 38,
  })
}
