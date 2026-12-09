import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { config, indexData, json, loadModule, packageData } from "./harness.mjs";

const field = () => ({ key() { return this; }, default() { return this; } });
const schema = { object: (value) => value, number: field, string: field };

test("backend declares real components, guards reads and admin mutations, and attaches cleanup", async () => {
  let requests = 0;
  let allowed = false;
  const permissions = [], effects = [], entries = [], routes = [];
  const module = await loadModule("src/index.ts", {
    fetch: async () => { requests++; return json(indexData); },
    stubs: {
      yumeri: { Schema: schema }, "@velocelab/dashboard": {}, "@velocelab/user": {},
      "./package-operations.js": { createPackageOperations: () => ({
        availability: () => ({ available: true }),
        inspect: () => ({ localPackages: () => [], localPackage: () => undefined, installedDependencies: () => [], state: () => ({ installed: false, builtin: false, updateAvailable: false, canUpdate: false, canUninstall: false }) }),
        execute() { throw new Error("Unauthorized or invalid requests must not perform package operations"); },
        dispose() {},
      }) },
    },
  });
  module.apply({
    component: { user: { require(_session, level) { permissions.push(level); return allowed; }, canAccess() { return true; } }, dashboard: { addEntry(entry) { entries.push(entry); } } },
    affect(effect) { effects.push(effect); }, i18n() {},
    route(path) { const route = { path }; routes.push(route); return { methods(method) { route.method = method; return this; }, action(action) { route.action = action; } }; },
  }, config);
  assert.deepEqual([...module.depend], ["dashboard", "user"]);
  assert.deepEqual(routes.map(({ path, method }) => [path, method]), [["/api/market/packages", "GET"], ["/api/market/package", "GET"], ["/api/market/package/action", "POST"]]);
  assert.equal(entries[0].plugin, "market");
  assert.ok(entries[0].dev.endsWith("/frontend/index.tsx"));
  assert.ok(entries[0].prod.endsWith("/frontend/market.js"));
  const session = { respond(value) { this.body = value; } };
  for (const route of routes) await route.action(session, new URLSearchParams());
  assert.equal(requests, 0);
  assert.equal(session.body, undefined);
  assert.deepEqual(permissions, [10, 10, 100]);
  allowed = true;
  await routes[0].action(session);
  assert.equal(session.body.count, 1);
  await routes[1].action(session, new URLSearchParams({ name: "../bad" }));
  assert.equal(session.status, 400);
  session.parseRequestBody = async () => ({ name: "@scope/example", action: "download", version: "1.0.0" });
  await routes[2].action(session);
  assert.equal(session.status, 400);
  for (const effect of effects) effect();
  await routes[0].action(session);
  assert.equal(session.status, 503);
});

test("frontend registers the shared sidebar market and a full legacy page without a settings entry", async () => {
  const pages = [], slots = [];
  const module = await loadModule("frontend/index.tsx", { stubs: {
    "@velocelab/dashboard/frontend": { Store() {} },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "./page": { default() {} }, "./market.css": {},
  } });
  module.default({ page(page) { pages.push(page); }, slot(...args) { slots.push(args); } });
  assert.equal(pages.length, 2);
  assert.equal(pages[0].frame, "chat");
  assert.equal(pages[0].path, "/chat/market");
  assert.equal(pages[0].layout, "full");
  assert.equal(pages[0].minimumPermissionLevel, 10);
  assert.equal(pages[0].nav.scope, "chat");
  assert.equal(pages[0].nav.group, "direct");
  assert.equal(slots[0][0], "framework.sidebar.view");
  const opened = [];
  const slotProps = { activeView: "chat-market", onOpenTab: (...args) => opened.push(args) };
  assert.equal(slots[0][1]({ ...slotProps, activeView: "other" }), null);
  const view = slots[0][1](slotProps);
  assert.equal(view.type, pages[0].component);
  assert.equal(opened.length, 0);
  assert.equal(pages[0].nav.minimumPermissionLevel, 10);
  assert.equal(pages[1].path, "/settings/market");
  assert.equal(pages[1].nav, undefined);
  assert.equal(pages[1].minimumPermissionLevel, 10);
  assert.equal(pages[1].component, pages[0].component);
  assert.equal(pages[1].layout, "full");
});

test("frontend uses the shared dashboard runtime rather than bundling another React", async () => {
  const { default: config } = await loadModule("vite.config.ts", { stubs: {
    "@vitejs/plugin-react": { default: () => ({}) }, vite: { defineConfig: (value) => value },
  } });
  for (const name of ["react", "react/jsx-runtime", "react-dom", "react-router-dom", "@tanstack/react-query", "@velocelab/dashboard/frontend"]) {
    assert.equal(config.resolve.alias.find((alias) => alias.find === name)?.replacement, "/dashboard-client.js");
  }
  assert.deepEqual([...config.build.rollupOptions.external], ["/dashboard-client.js"]);
});

test("market search reads and updates its own workbench tab without changing the router", async () => {
  const source = await readFile(new URL("../frontend/page.tsx", import.meta.url), "utf8");
  const runtime = Object.fromEntries(source.match(/^import\s*\{([\s\S]+?)\}\s*from "@velocelab\/dashboard\/frontend";/)[1]
    .split(",").map(name => name.trim()).filter(Boolean).map(name => [name, () => null]));
  const events = [], routerUpdates = [];
  Object.assign(runtime, {
    useI18n: () => ({ t: key => key, language: "en" }),
    useQuery: () => ({ isLoading: true }),
    useMutation: () => ({}),
    useQueryClient: () => ({}),
    useConfirmDialog: () => ({}),
    useSearchParams: () => [new URLSearchParams("q=unrelated"), (...args) => routerUpdates.push(args)],
    useState: initial => [initial, () => {}],
  });
  const jsx = (type, props) => ({ type, props });
  const { default: Market } = await loadModule("frontend/page.tsx", { stubs: {
    "@velocelab/dashboard/frontend": runtime,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "../src/types": await loadModule("src/types.ts"),
    "./model": await loadModule("frontend/model.ts"),
  }, globals: {
    window: { dispatchEvent: event => events.push(event) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
  } });
  const findInput = value => {
    if (!value || typeof value !== "object") return;
    if (value.type === runtime.Input) return value;
    for (const child of Object.values(value)) {
      const found = findInput(child);
      if (found) return found;
    }
  };
  for (const pathname of ["/chat/market", "/settings/market"]) {
    const input = findInput(Market({ tabId: "market-tab", tabPath: `${pathname}?q=tags%3Aai&category=tool#details` }));
    assert.equal(input.props.value, "tags:ai");
    input.props.onChange({ target: { value: "tags:terminal" } });
    assert.equal(events.at(-1).type, "veloce:framework-update-tab-path");
    assert.equal(events.at(-1).detail.tabId, "market-tab");
    assert.equal(events.at(-1).detail.path, `${pathname}?q=tags%3Aterminal&category=tool#details`);
  }
  assert.equal(findInput(Market({ tabId: "empty-tab", tabPath: "/chat/market" })).props.value, "");
  assert.equal(routerUpdates.length, 0);
  const routerInput = findInput(Market());
  assert.equal(routerInput.props.value, "unrelated");
  routerInput.props.onChange({ target: { value: "tags:ai" } });
  assert.equal(routerUpdates[0][0].get("q"), "tags:ai");
});

test("search covers all localized text and keywords while filters combine", async () => {
  const { filterPackages, localizedText } = await loadModule("frontend/model.ts");
  const other = { ...packageData, name: "@scope/official", title: { ja: "公式" }, official: true, category: "ui" };
  const packages = [packageData, other];
  assert.equal(filterPackages(packages, "示例", "tool", "community").length, 1);
  assert.equal(filterPackages(packages, "SEARCHABLE", "", "").length, 2);
  assert.equal(filterPackages(packages, "official", "tool", "official").length, 0);
  assert.equal(filterPackages(packages, "公式", "ui", "official")[0].name, other.name);
  const downloaded = { ...packageData, installed: true, updateAvailable: true };
  assert.equal(filterPackages([downloaded, other], "", "", "", "downloaded").length, 1);
  assert.equal(filterPackages([downloaded, other], "", "", "", "notDownloaded")[0].name, other.name);
  assert.equal(filterPackages([downloaded, other], "", "", "", "updates").length, 1);
  assert.equal(filterPackages([{ ...downloaded, localOnly: true }], "", "", "community").length, 1);
  const localBuiltin = { ...downloaded, builtin: true, official: true, localOnly: true };
  assert.equal(filterPackages([localBuiltin], "", "", "official").length, 1);
  assert.equal(filterPackages([localBuiltin], "", "", "community").length, 0);
  assert.equal(localizedText({ ja: "fallback" }, "en"), "fallback");
});

test("external links cannot use script, data, relative or credential-bearing URLs", async () => {
  const { safeLink, displayDate } = await loadModule("frontend/model.ts");
  for (const value of ["javascript:alert(1)", "data:text/html,hi", "/relative", "//example.com", "file:///etc/passwd", "https://user:secret@example.com"]) assert.equal(safeLink(value), undefined);
  assert.equal(safeLink("https://example.com/package"), "https://example.com/package");
  assert.equal(displayDate("not-a-date", "en"), "");
});

test("default server and desktop configurations enable the built-in package", async () => {
  const { loadComposedConfig } = await import("@yumerijs/loader");
  const { fileURLToPath } = await import("node:url");
  for (const rel of ["../../../scripts/yumeri.json", "../../../desktop/yumeri.json"]) {
    const composed = loadComposedConfig(fileURLToPath(new URL(rel, import.meta.url)));
    assert.ok(Object.hasOwn(composed.config.plugins, "@velocelab/market"));
  }
});
