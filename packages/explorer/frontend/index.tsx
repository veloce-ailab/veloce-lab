import { FolderOpen } from "lucide-react"
import type { DashboardContext } from "@velocelab/dashboard/frontend"
import Explorer from "./pages/Explorer"
import FileEditorPage from "./pages/FileEditorPage"

function ExplorerActivityView(props: Record<string, unknown>) {
  if (props.activeView !== "workbench-explorer") return null
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Explorer {...props} standalone />
    </div>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/explorer",
    component: () => null,
    nav: { id: "workbench-explorer", label: "文件", icon: FolderOpen, order: 2, scope: "chat", group: "direct" },
  })
  ctx.page({
    frame: "chat",
    path: "/chat/explorer/edit",
    component: FileEditorPage,
    layout: "full",
  })
  ctx.slot("framework.sidebar.view", ExplorerActivityView, "explorer.activity-view", 5)
  ctx.slot("chat.sidebar.tab-content", Explorer, "explorer.tab-content", 20, "/chat")
  ctx.paletteCommand({
    id: "explorer.open",
    category: (lang) => (lang === "zh" ? "文件" : "Files"),
    title: (lang) => (lang === "zh" ? "打开文件浏览" : "Open File Explorer"),
    keywords: ["explorer", "files", "workspace", "文件浏览", "目录"],
    icon: FolderOpen,
    run: () => {
      window.dispatchEvent(new CustomEvent("veloce:framework-select-activity-view", {
        detail: { viewId: "workbench-explorer" },
      }))
    },
    order: 37,
  })
}
