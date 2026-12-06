import { Context, Session } from "yumeri";
import "@velocelab/dashboard";

export const depend = ["dashboard"];
export const provide = ["bottombar"];

export interface BottomBarPanelItem {
  id: string;
  label: string;
  labelZh?: string;
  icon?: string;
  order?: number;
  badge?: string | number;
}

export interface BottomBarService {
  register(panel: BottomBarPanelItem): () => void;
  update(id: string, patch: Partial<BottomBarPanelItem>): void;
  remove(id: string): void;
  list(): BottomBarPanelItem[];
}

declare module "yumeri" {
  interface Components {
    bottombar: BottomBarService;
  }
}

export function apply(ctx: Context) {
  const panels = new Map<string, BottomBarPanelItem>();

  const service: BottomBarService = {
    register(panel) {
      panels.set(panel.id, { ...panel });
      return () => {
        if (panels.get(panel.id)?.id === panel.id) panels.delete(panel.id);
      };
    },
    update(id, patch) {
      const current = panels.get(id);
      if (!current) return;
      panels.set(id, { ...current, ...patch, id });
    },
    remove(id) {
      panels.delete(id);
    },
    list() {
      return [...panels.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
    },
  };

  ctx.registerComponent("bottombar", service);

  ctx.component.dashboard.addEntry({
    id: "bottombar",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/bottombar.js", import.meta.url).pathname,
    plugin: "bottombar",
  });

  ctx.route("/api/bottombar/panels").methods("GET").action(async (session: Session) => {
    session.respond({ panels: service.list() }, "json");
  });
}
