import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Cpu,
  FolderOpen,
  GitBranch,
  PanelBottom,
  RefreshCw,
  Shield,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react"
import { api, cn, DashboardSlot, useI18n, useQuery, type DashboardContext } from "@velocelab/dashboard/frontend"

type StatusBarAction =
  | { kind: "navigate"; path: string }
  | { kind: "sidebar-tab"; tabType: string; label?: string }
  | { kind: "command"; commandId: string }

interface StatusBarItem {
  id: string
  align: "left" | "right"
  order?: number
  icon?: string
  text: string
  tooltip?: string
  tone?: "default" | "accent" | "warning" | "error" | "success"
  action?: StatusBarAction
}

interface StatusBarPayload {
  accent: "blue" | "surface"
  platform: string
  items: StatusBarItem[]
}

const VISIBILITY_KEY = "veloce.statusbar.visible"

function StatusIcon({ name }: { name?: string }) {
  switch (name) {
    case "git-branch": return <GitBranch size={12} className="shrink-0" />
    case "activity": return <Activity size={12} className="shrink-0" />
    case "bell": return <Bell size={12} className="shrink-0" />
    case "wrench": return <Wrench size={12} className="shrink-0" />
    case "folder": return <FolderOpen size={12} className="shrink-0" />
    case "terminal": return <Terminal size={12} className="shrink-0" />
    case "cpu": return <Cpu size={12} className="shrink-0" />
    case "clock": return <Clock size={12} className="shrink-0" />
    case "shield": return <Shield size={12} className="shrink-0" />
    case "check": return <CheckCircle2 size={12} className="shrink-0" />
    case "warning": return <AlertTriangle size={12} className="shrink-0" />
    case "error": return <XCircle size={12} className="shrink-0" />
    case "refresh": return <RefreshCw size={12} className="shrink-0" />
    default: return null
  }
}

function StatusBar(props: Record<string, unknown>) {
  const navigate = useNavigate()
  const { language } = useI18n()
  const zh = language === "zh"
  const [visible, setVisible] = useState(() => {
    if (typeof window === "undefined") return true
    return localStorage.getItem(VISIBILITY_KEY) !== "false"
  })

  useEffect(() => {
    const onToggle = () => {
      setVisible((prev) => {
        const next = !prev
        try { localStorage.setItem(VISIBILITY_KEY, String(next)) } catch { /* ignore */ }
        return next
      })
    }
    window.addEventListener("veloce:statusbar-toggle", onToggle)
    return () => window.removeEventListener("veloce:statusbar-toggle", onToggle)
  }, [])

  const query = useQuery<StatusBarPayload>({
    queryKey: ["statusbar", "items"],
    enabled: visible,
    refetchInterval: 15_000,
    queryFn: async () => (await api.get("/statusbar/items")).data,
  })

  if (!visible) return null

  const accent = query.data?.accent ?? "blue"
  const isBlue = accent === "blue"
  const items = query.data?.items ?? []
  const leftItems = items.filter((item) => item.align === "left")
  const rightItems = items.filter((item) => item.align === "right")
  const platform = query.data?.platform || "Linux"

  const runAction = (action?: StatusBarAction) => {
    if (!action) return
    if (action.kind === "navigate") {
      navigate(action.path)
    } else if (action.kind === "sidebar-tab") {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
        detail: { type: action.tabType, label: action.label },
      }))
    }
  }

  const renderItem = (item: StatusBarItem) => {
    const clickable = Boolean(item.action)
    const toneClass = !isBlue
      ? item.tone === "error"
        ? "text-rose-500"
        : item.tone === "warning"
          ? "text-amber-500"
          : item.tone === "success"
            ? "text-emerald-500"
            : ""
      : ""
    return (
      <button
        key={item.id}
        type="button"
        disabled={!clickable}
        onClick={() => runAction(item.action)}
        title={item.tooltip || item.text}
        className={cn(
          "inline-flex h-[26px] items-center gap-1 px-2 font-mono text-[11px] leading-normal transition-colors",
          clickable
            ? isBlue
              ? "cursor-pointer hover:bg-white/15"
              : "cursor-pointer hover:bg-muted"
            : "cursor-default",
          toneClass,
        )}
      >
        <StatusIcon name={item.icon} />
        <span className="max-w-[180px] truncate">{item.text}</span>
      </button>
    )
  }

  return (
    <footer
      role="status"
      aria-label={zh ? "状态栏" : "Status bar"}
      className={cn(
        "flex h-[26px] shrink-0 select-none items-center justify-between overflow-hidden px-1 text-[11px] leading-normal",
        isBlue
          ? "bg-[#007acc] text-white"
          : "border-t border-border bg-muted/60 text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 items-center overflow-hidden">
        <DashboardSlot name="statusbar.left" data={props} className="flex items-center" />
        {leftItems.map(renderItem)}
      </div>
      <div className="flex shrink-0 items-center">
        {rightItems.map(renderItem)}
        <DashboardSlot name="statusbar.right" data={props} className="flex items-center" />
        <span className="inline-flex h-[26px] items-center px-2 font-mono text-[11px] leading-normal opacity-90">{platform}</span>
      </div>
    </footer>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("frame.statusbar", StatusBar, "statusbar.bar", 0)
  ctx.paletteCommand({
    id: "statusbar.toggle",
    category: (lang) => (lang === "zh" ? "视图" : "View"),
    title: (lang) => (lang === "zh" ? "显示/隐藏底部状态栏" : "Toggle Status Bar Visibility"),
    keywords: ["statusbar", "status bar", "footer", "状态栏"],
    icon: PanelBottom,
    run: () => window.dispatchEvent(new CustomEvent("veloce:statusbar-toggle")),
    order: 65,
  })
}
