import { UserCircle } from "lucide-react"
import { Navigate } from "react-router-dom"
import type { DashboardContext } from "@velocelab/dashboard/frontend"
import ProfileSettings from "./pages/ProfileSettings"

const SecurityRedirect = () => <Navigate to="/settings/profile" replace />

export function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "settings",
    path: "/settings/profile",
    component: ProfileSettings,
    // Landing page of the settings frame: the shell sends `/settings` here.
    home: true,
    minimumPermissionLevel: 10,
    nav: { id: "settings-profile", labelKey: "user.settings", icon: UserCircle, order: 5, minimumPermissionLevel: 10, scope: "settings", group: "general" },
  })
  ctx.page({
    frame: "settings",
    path: "/settings/security",
    component: SecurityRedirect,
    minimumPermissionLevel: 10,
  })
}

export default apply
