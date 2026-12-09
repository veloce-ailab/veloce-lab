import { Store, type DashboardContext } from "@velocelab/dashboard/frontend";
import Market from "./page";
import "./market.css";

export default function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/market",
    component: Market,
    layout: "full",
    minimumPermissionLevel: 10,
    nav: {
      id: "chat-market",
      labelKey: "market.title",
      icon: Store,
      order: 20,
      scope: "chat",
      group: "direct",
      openAsTab: true,
      minimumPermissionLevel: 10,
    },
  });
  ctx.page({
    frame: "settings",
    path: "/settings/market",
    component: Market,
    layout: "full",
    minimumPermissionLevel: 10,
  });
}
