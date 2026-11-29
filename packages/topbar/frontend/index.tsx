import { Globe, Moon, Sun } from "lucide-react";
import type { DashboardContext } from "@velocelab/dashboard/frontend";
import TopBar, { topBarComponent } from "./TopBar";

/** Slot every frame renders at the top of its layout. */
export const topBarSlot = "frame.topbar";

function applyThemeMode(mode: "dark" | "light") {
  try { localStorage.setItem("theme-mode", mode); } catch { /* ignore */ }
  document.documentElement.classList.toggle("dark", mode === "dark");
  window.dispatchEvent(new StorageEvent("storage", { key: "theme-mode", newValue: mode }));
}

export function apply(ctx: DashboardContext) {
  ctx.slot(topBarSlot, topBarComponent, "topbar", 10);
  ctx.paletteCommand({
    id: "topbar.theme.dark",
    category: (lang) => (lang === "zh" ? "外观" : "Theme"),
    title: (lang) => (lang === "zh" ? "切换为深色主题" : "Switch to Dark Theme"),
    keywords: ["theme", "dark", "night", "深色", "暗黑", "主题"],
    icon: Moon,
    run: () => applyThemeMode("dark"),
    order: 60,
  });
  ctx.paletteCommand({
    id: "topbar.theme.light",
    category: (lang) => (lang === "zh" ? "外观" : "Theme"),
    title: (lang) => (lang === "zh" ? "切换为浅色主题" : "Switch to Light Theme"),
    keywords: ["theme", "light", "day", "浅色", "亮色", "主题"],
    icon: Sun,
    run: () => applyThemeMode("light"),
    order: 61,
  });
  ctx.paletteCommand({
    id: "topbar.lang.zh",
    category: (lang) => (lang === "zh" ? "语言" : "Language"),
    title: "切换界面语言为简体中文",
    keywords: ["language", "chinese", "zh", "中文", "语言"],
    icon: Globe,
    run: () => {
      try { localStorage.setItem("language", "zh"); } catch { /* ignore */ }
      window.location.reload();
    },
    order: 70,
  });
  ctx.paletteCommand({
    id: "topbar.lang.en",
    category: (lang) => (lang === "zh" ? "语言" : "Language"),
    title: "Switch interface language to English",
    keywords: ["language", "english", "en", "英文", "语言"],
    icon: Globe,
    run: () => {
      try { localStorage.setItem("language", "en"); } catch { /* ignore */ }
      window.location.reload();
    },
    order: 71,
  });
}

export default apply;
