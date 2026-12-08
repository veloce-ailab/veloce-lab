import { Users } from "lucide-react";
import type { DashboardContext } from "@velocelab/dashboard/frontend";
import UsersSettings from "./pages/UsersSettings";

const SYSTEM = { scope: "settings", group: { id: "system", labelKey: "settings.group.system", order: 60 } } as const;

/**
 * Authentication owns the accounts, so the page that manages them lives here
 * and takes its place in the settings frame alongside other system administration pages.
 */
export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "settings",
    path: "/settings/users",
    component: UsersSettings,
    nav: { id: "auth.users", labelKey: "auth.users.title", icon: Users, order: 10, ...SYSTEM },
  });
}
