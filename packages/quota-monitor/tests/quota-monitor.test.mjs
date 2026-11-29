import test from "node:test";
import assert from "node:assert/strict";
import { apply, depend } from "../dist/index.js";
import { apply as applyAdapters } from "../../adapters/dist/index.js";
import { apply as applyDeepSeek } from "../../adapter-deepseek/dist/index.js";

test("quota-monitor hard-depends on statusbar and queries upstream channel balances via adapters", async () => {
  assert.ok(depend.includes("statusbar"), "statusbar must be in hard depend");
  assert.ok(depend.includes("adapters"), "adapters must be in hard depend");

  const components = {};
  const routes = new Map();
  const ctx = {
    component: components,
    registerComponent(name, svc) {
      components[name] = svc;
    },
    route(path) {
      let methods = ["GET"];
      return {
        methods(...m) { methods = m; return this; },
        action(fn) { for (const method of methods) routes.set(`${method} ${path}`, fn); return this; },
      };
    },
  };

  applyAdapters(ctx);
  applyDeepSeek(ctx);

  components.dashboard = { addEntry() {} };
  components.statusbar = {};
  components.database = {
    async select(table) {
      if (table !== "channels") return [];
      return [
        { id: 1, name: "DeepSeek Main", type: "deepseek", base_url: "https://api.deepseek.com", api_key: "sk-secret-ds", enabled: true, priority: 10 },
        { id: 2, name: "Disabled Ch", type: "deepseek", base_url: "https://api.deepseek.com", api_key: "sk-disabled", enabled: false, priority: 5 },
        { id: 3, name: "Custom Ch", type: "unknown-provider", base_url: "https://example.com", api_key: "sk-u", enabled: true, priority: 1 },
      ];
    },
  };

  apply(ctx);

  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls += 1;
    assert.equal(String(url), "https://api.deepseek.com/user/balance");
    return new Response(JSON.stringify({
      is_available: true,
      balance_infos: [{ currency: "CNY", total_balance: "88.50" }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    async function invoke(path, user) {
      const [pathname, search = ""] = path.split("?");
      const res = { status: 200, body: undefined };
      const session = {
        properties: user ? { user } : {},
        set status(c) { res.status = c; },
        get status() { return res.status; },
        respond(payload) { res.body = payload; },
      };
      await routes.get(`GET ${pathname}`)(session, new URLSearchParams(search));
      return res;
    }

    const unauth = await invoke("/api/user/quota-monitor/balances");
    assert.equal(unauth.status, 401);

    const first = await invoke("/api/user/quota-monitor/balances", { id: 0 });
    assert.equal(first.status, 200);
    assert.equal(first.body.channels.length, 2);
    assert.equal(first.body.channels[0].name, "DeepSeek Main");
    assert.equal(first.body.channels[0].balance, 88.5);
    assert.equal(first.body.channels[0].currency, "CNY");
    assert.equal("api_key" in first.body.channels[0], false);
    assert.equal(first.body.channels[1].supported, false);
    assert.equal(fetchCalls, 1);

    // Second call hits 30s cache
    await invoke("/api/user/quota-monitor/balances", { id: 0 });
    assert.equal(fetchCalls, 1);

    // refresh=1 bypasses cache
    await invoke("/api/user/quota-monitor/balances?refresh=1", { id: 0 });
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});
