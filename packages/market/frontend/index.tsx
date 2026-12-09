import { Store, type DashboardContext } from "@velocelab/dashboard/frontend";
import Market from "./page";
import "./market.css";

function MarketActivity({ activeView, onOpenTab }: Record<string, unknown>) {
  if (activeView !== "chat-market" || typeof onOpenTab !== "function") return null;
  return <Market onOpenTab={(path, title) => onOpenTab(path, title)} />;
}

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
      sidebarWidth: 340,
      minimumPermissionLevel: 10,
    },
  });
  ctx.slot("framework.sidebar.view", MarketActivity, "market.activity-view", 20);
  ctx.page({
    frame: "settings",
    path: "/settings/market",
    component: Market,
    layout: "full",
    minimumPermissionLevel: 10,
  });
}
