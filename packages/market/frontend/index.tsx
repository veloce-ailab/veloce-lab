import { Store, type DashboardContext } from "@velocelab/dashboard/frontend";
import Market from "./page";
import "./market.css";

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "settings",
    path: "/settings/market",
    component: Market,
    layout: "full",
    minimumPermissionLevel: 10,
    nav: {
      id: "settings-market",
      labelKey: "market.title",
      icon: Store,
      order: 20,
      scope: "settings",
      group: { id: "extensions", labelKey: "settings.group.extensions", order: 50 },
      minimumPermissionLevel: 10,
    },
  });
}
