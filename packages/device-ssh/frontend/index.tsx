import type { DashboardContext } from "@velocelab/dashboard/frontend"
import SshDeviceAddCard from "./SshDeviceAddCard"

export default function apply(ctx: DashboardContext) {
  ctx.slot("connector.devices.add", SshDeviceAddCard, "device-ssh.add-card", 20, "/settings/devices")
}
