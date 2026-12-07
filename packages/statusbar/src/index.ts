import { Context, Schema, Session } from "yumeri";
import "@velocelab/dashboard";

export const depend = ["dashboard"];
export const provide = ["statusbar"];

export const config = Schema.object({
  accent: Schema.enum(["blue", "surface"] as const)
    .key("statusbar.config.accent")
    .default("blue"),
});

export type StatusBarAction =
  | { kind: "navigate"; path: string }
  | { kind: "sidebar-tab"; tabType: string; label?: string }
  | { kind: "command"; commandId: string };

export interface StatusBarItem {
  id: string;
  align: "left" | "right";
  order?: number;
  icon?: string;
  text: string;
  tooltip?: string;
  tone?: "default" | "accent" | "warning" | "error" | "success";
  action?: StatusBarAction;
}

export interface StatusBarService {
  register(item: StatusBarItem): () => void;
  update(id: string, patch: Partial<StatusBarItem>): void;
  remove(id: string): void;
  list(): StatusBarItem[];
}

declare module "yumeri" {
  interface Components {
    statusbar: StatusBarService;
  }
}

export function apply(ctx: Context, pluginConfig: { accent?: "blue" | "surface" } = {}) {
  ctx.i18n({
    statusbar: {
      config: {
        accent: {
          zh: "状态栏配色（blue 使用主题主色，surface 使用主题背景色）",
          en: "Status bar color (blue uses the theme primary color, surface uses the theme surface)",
          ja: "ステータスバーの配色（blue はテーマのメインカラー、surface はテーマの背景色）",
        },
      },
    },
  });

  const items = new Map<string, StatusBarItem>();

  const service: StatusBarService = {
    register(item) {
      items.set(item.id, { ...item });
      return () => {
        if (items.get(item.id)?.id === item.id) items.delete(item.id);
      };
    },
    update(id, patch) {
      const current = items.get(id);
      if (!current) return;
      items.set(id, { ...current, ...patch, id });
    },
    remove(id) {
      items.delete(id);
    },
    list() {
      return [...items.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
    },
  };

  ctx.registerComponent("statusbar", service);

  ctx.component.dashboard.addEntry({
    id: "statusbar",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/statusbar.js", import.meta.url).pathname,
    plugin: "statusbar",
  });

  const accent = pluginConfig.accent === "surface" ? "surface" : "blue";

  ctx.route("/api/statusbar/items").methods("GET").action(async (session: Session) => {
    session.respond({
      accent,
      platform: process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux",
      items: service.list(),
    }, "json");
  });
}
