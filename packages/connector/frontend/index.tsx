import { Navigate, type DashboardContext } from "@velocelab/dashboard/frontend";
import { KeyRound, Laptop } from "lucide-react";
import AdvancedChatDevices, { AdvancedChatDeviceDetail } from "./pages/AdvancedChatDevices";
import ConnectorCredentials from "./pages/ConnectorCredentials";

const DevicesRedirect = () => <Navigate to="/settings/devices" replace />;

export function apply(ctx: DashboardContext) {
  ctx.page({ frame: "chat", path: "/chat/devices", component: DevicesRedirect });
  ctx.page({
    frame: "chat",
    path: "/chat/devices/detail",
    component: AdvancedChatDeviceDetail,
    minimumPermissionLevel: 10,
  });
  ctx.page({
    frame: "chat",
    path: "/chat/devices/:id",
    component: AdvancedChatDeviceDetail,
    minimumPermissionLevel: 10,
  });
  ctx.page({
    frame: "settings",
    path: "/settings/devices",
    component: AdvancedChatDevices,
    minimumPermissionLevel: 10,
    nav: {
      id: "connector-devices",
      labelKey: "connector.settings",
      icon: Laptop,
      order: 30,
      minimumPermissionLevel: 10,
      scope: "settings",
      group: "chat",
    },
  });
  ctx.page({
    frame: "settings",
    path: "/settings/devices/:id",
    component: AdvancedChatDeviceDetail,
    minimumPermissionLevel: 10,
  });
  ctx.page({
    frame: "settings",
    path: "/settings/credentials",
    component: ConnectorCredentials,
    minimumPermissionLevel: 10,
    nav: {
      id: "advanced-chat-credentials",
      labelKey: "advancedChat.credentials",
      icon: KeyRound,
      order: 20,
      minimumPermissionLevel: 10,
      scope: "settings",
      group: "chat",
    },
  });
}

export default apply;
