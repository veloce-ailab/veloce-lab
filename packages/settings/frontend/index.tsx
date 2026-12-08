import { Palette, Puzzle, Settings as SettingsIcon, Shield } from "lucide-react";
import type { DashboardContext } from "@velocelab/dashboard/frontend";
import PluginsSettings from "./pages/PluginsSettings";
import SettingsWorkspace from "./pages/SettingsWorkspace";
import SystemSettings from "./pages/SystemSettings";
import ThemeSettings from "./pages/ThemeSettings";

const ProxySettings = () => <SystemSettings section="proxy" />;
const AboutSettings = () => <SystemSettings section="about" />;
// The pages in this package declare their own section, like every other
// contributor does: the shell renders what it is given and keeps no registry of
// other packages' headings.
const SCOPE = { scope: "settings", group: { id: "system", labelKey: "settings.group.system", order: 60 } } as const;
const GENERAL = { scope: "settings", group: { id: "general", labelKey: "settings.group.general", order: 20 } } as const;
const EXTENSIONS = { scope: "settings", group: { id: "extensions", labelKey: "settings.group.extensions", order: 50 } } as const;

/**
 * The settings plugin owns the settings shell and the platform-level settings
 * pages. Capability plugins contribute their own pages and navigation items to
 * the same frame instead of being rendered by this package.
 */
export default function apply(ctx: DashboardContext) {
  ctx.frame({
    id: "settings",
    path: "/settings",
    component: SettingsWorkspace,
  });
  // Plugin management is a platform concern, so its entry is registered by the
  // shell's own plugin rather than contributed by a capability package.
  ctx.page({
    frame: "settings",
    path: "/settings/plugins",
    component: PluginsSettings,
    layout: "full",
    nav: { id: "settings-plugins", labelKey: "settings.plugins.title", icon: Puzzle, order: 10, minimumPermissionLevel: 100, ...EXTENSIONS },
  });
  ctx.page({
    frame: "settings",
    path: "/settings/system",
    component: ProxySettings,
    nav: { id: "settings-system", labelKey: "settings.proxy", icon: SettingsIcon, order: 20, minimumPermissionLevel: 100, ...SCOPE },
  });
  ctx.page({
    frame: "settings",
    path: "/settings/theme",
    component: ThemeSettings,
    nav: { id: "settings-theme", labelKey: "settings.theme", icon: Palette, order: 10, minimumPermissionLevel: 10, ...GENERAL },
  });
  ctx.page({
    frame: "settings",
    path: "/settings/about",
    component: AboutSettings,
    nav: { id: "settings-about", labelKey: "settings.about", icon: Shield, order: 30, minimumPermissionLevel: 100, ...SCOPE },
  });
}
