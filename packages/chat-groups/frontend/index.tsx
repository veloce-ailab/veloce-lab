import type { DashboardContext } from "@velocelab/dashboard/frontend";
import { LayoutGrid, MessagesSquare } from "lucide-react";
import AgentGroupsPage from "./pages/AgentGroupsPage";
import ChatGroups from "./pages/ChatGroups";

export function apply(ctx: DashboardContext) {
  ctx.page({
    frame: "chat",
    path: "/chat/groups",
    component: ChatGroups,
    nav: {
      id: "chat-groups",
      label: "聊天群组",
      icon: MessagesSquare,
      order: 20,
      scope: "chat",
      group: "direct",
    },
  });
  ctx.page({ frame: "chat", path: "/chat/groups/:groupID", component: ChatGroups });
  ctx.page({
    frame: "chat",
    path: "/chat/agent-groups/*",
    component: AgentGroupsPage,
    nav: {
      id: "chat-agent-groups",
      label: "工作室",
      icon: LayoutGrid,
      order: 40,
      scope: "chat",
      group: "agents",
    },
  });
}

export default apply;
