import { Context } from "yumeri";
import "@velocelab/dashboard";

export const depend = ["dashboard"];
export const provide = ["framework"];

declare module "yumeri" {
  interface Components {
    framework: Record<string, never>;
  }
}

export function apply(ctx: Context) {
  ctx.registerComponent("framework", {});
  ctx.component.dashboard.addEntry({
    id: "framework",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/framework.js", import.meta.url).pathname,
    plugin: "framework",
  });
}
