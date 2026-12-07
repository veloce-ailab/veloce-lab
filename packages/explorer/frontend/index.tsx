import { FolderOpen } from "lucide-react"
import type { DashboardContext } from "@velocelab/dashboard/frontend"
import Explorer from "./pages/Explorer"
import FileEditorPage from "./pages/FileEditorPage"

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/explorer/edit",
    component: FileEditorPage,
    layout: "full",
  })
  ctx.slot("chat.sidebar.tab-types", (props) => {
    const data = props as { onCreateTab?: (type: string, label: string) => void }
    return <button type="button" className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted" onClick={() => data.onCreateTab?.("explorer", "文件浏览")}><FolderOpen size={16} />文件浏览</button>
  }, "explorer.tab-type", 20, "/chat")
  ctx.slot("chat.sidebar.tab-content", Explorer, "explorer.tab-content", 20, "/chat")
  ctx.paletteCommand({
    id: "explorer.open",
    category: (lang) => (lang === "zh" ? "文件" : "Files"),
    title: (lang) => (lang === "zh" ? "打开文件浏览标签页" : "Open File Explorer tab"),
    keywords: ["explorer", "files", "workspace", "文件浏览", "目录"],
    icon: FolderOpen,
    run: ({ language }) => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-open-tab", {
        detail: { type: "explorer", label: language === "zh" ? "文件浏览" : "Explorer" },
      }))
    },
    order: 37,
  })
}
