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
      order: 52,
      scope: "settings",
      group: "general",
      minimumPermissionLevel: 10,
    },
  });
}
