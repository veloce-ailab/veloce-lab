import { Wrench } from "lucide-react"
import type { DashboardContext } from "@velocelab/dashboard/frontend"
import ToolsSettings from "./pages/ToolsSettings"

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "settings",
    path: "/settings/tools",
    component: ToolsSettings,
    nav: { id: "settings-tools", labelKey: "tools.title", icon: Wrench, order: 40, scope: "settings", group: { id: "extensions", labelKey: "settings.group.extensions", order: 50 } },
  })
  ctx.paletteCommand({
    id: "tools.manage",
    category: (lang) => (lang === "zh" ? "工具" : "Tools"),
    title: (lang) => (lang === "zh" ? "管理已注册聊天工具" : "Manage registered chat tools"),
    keywords: ["tools", "plugins", "enable", "disable", "工具管理"],
    icon: Wrench,
    path: "/settings/tools",
    order: 45,
  })
}
