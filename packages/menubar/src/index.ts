import { Context, Session } from "yumeri";
import "@velocelab/dashboard";

export const depend = ["dashboard"];
export const provide = ["menubar"];

export type MenuBarAction =
  | { kind: "open-tab"; path: string; title?: string }
  | { kind: "command"; commandId: string }
  | { kind: "event"; name: string; detail?: Record<string, unknown> }
  | { kind: "url"; url: string };

export interface MenuBarItem {
  id: string;
  label: string;
  labelZh?: string;
  group?: string;
  order?: number;
  shortcut?: string;
  action: MenuBarAction;
}

export interface MenuBarMenu {
  id: string;
  label: string;
  labelZh?: string;
  order?: number;
  items?: MenuBarItem[];
}

export interface MenuBarService {
  registerMenu(menu: MenuBarMenu): () => void;
  registerItem(menuId: string, item: MenuBarItem): () => void;
  removeMenu(id: string): void;
  removeItem(menuId: string, itemId: string): void;
  list(): Array<MenuBarMenu & { items: MenuBarItem[] }>;
}

declare module "yumeri" {
  interface Components {
    menubar: MenuBarService;
  }
}

export function apply(ctx: Context) {
  const menus = new Map<string, { meta: MenuBarMenu; items: Map<string, MenuBarItem> }>();

  const ensureMenu = (id: string, fallback?: MenuBarMenu) => {
    let entry = menus.get(id);
    if (!entry) {
      entry = {
        meta: fallback ?? { id, label: id, order: 50 },
        items: new Map(),
      };
      menus.set(id, entry);
    } else if (fallback) {
      entry.meta = { ...entry.meta, ...fallback, id };
    }
    return entry;
  };

  const service: MenuBarService = {
    registerMenu(menu) {
      const entry = ensureMenu(menu.id, menu);
      for (const item of menu.items ?? []) {
        entry.items.set(item.id, { ...item });
      }
      return () => {
        menus.delete(menu.id);
      };
    },
    registerItem(menuId, item) {
      const entry = ensureMenu(menuId);
      entry.items.set(item.id, { ...item });
      return () => {
        entry.items.delete(item.id);
      };
    },
    removeMenu(id) {
      menus.delete(id);
    },
    removeItem(menuId, itemId) {
      menus.get(menuId)?.items.delete(itemId);
    },
    list() {
      return [...menus.values()]
        .sort((a, b) => (a.meta.order ?? 50) - (b.meta.order ?? 50))
        .map((entry) => ({
          ...entry.meta,
          items: [...entry.items.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50)),
        }));
    },
  };

  ctx.registerComponent("menubar", service);

  ctx.component.dashboard.addEntry({
    id: "menubar",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/menubar.js", import.meta.url).pathname,
    plugin: "menubar",
  });

  ctx.route("/api/menubar/menus").methods("GET").action(async (session: Session) => {
    session.respond({ menus: service.list() }, "json");
  });
}
