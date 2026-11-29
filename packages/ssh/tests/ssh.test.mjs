import test from "node:test";
import assert from "node:assert/strict";
import { apply } from "../dist/index.js";

test("ssh plugin registers 8 AI tools, context provider, per-user routes, and no statusbar item", async () => {
  const tools = new Map();
  const contextProviders = [];
  const routes = new Map();
  let statusbarCalled = false;
  let sshService;

  const ctx = {
    component: {
      dashboard: { addEntry() {} },
      statusbar: {
        register() {
          statusbarCalled = true;
          return () => {};
        },
      },
      "advanced-chat": {
        registerTool(tool) {
          tools.set(tool.name, tool);
          return () => tools.delete(tool.name);
        },
        registerContextProvider(provider) {
          contextProviders.push(provider);
          return () => {};
        },
      },
    },
    registerComponent(name, svc) {
      if (name === "ssh") sshService = svc;
    },
    affect() {},
    route(path) {
      let methods = ["GET"];
      return {
        methods(...m) {
          methods = m;
          return this;
        },
        action(fn) {
          for (const method of methods) routes.set(`${method} ${path}`, fn);
          return this;
        },
      };
    },
  };

  apply(ctx);

  assert.equal(statusbarCalled, false, "ssh plugin must not register a statusbar item");
  assert.ok(sshService, "ssh component should be registered");
  for (const name of [
    "ssh_connect",
    "ssh_list_connections",
    "ssh_exec",
    "ssh_read_file",
    "ssh_write_file",
    "ssh_replace_text",
    "ssh_list_directory",
    "ssh_disconnect",
  ]) {
    assert.ok(tools.has(name), `expected tool ${name} to be registered`);
  }
  assert.equal(contextProviders.length, 1);

  async function invoke(method, path, { user, body, params = [] } = {}) {
    const res = { status: 200, body: undefined };
    const session = {
      properties: user ? { user } : {},
      set status(c) { res.status = c; },
      get status() { return res.status; },
      async parseRequestBody() { return body ?? {}; },
      respond(payload) { res.body = payload; },
    };
    await routes.get(`${method} ${path}`)(session, new URLSearchParams(), ...params);
    return res;
  }

  // Unauthenticated must be 401
  const unauth = await invoke("GET", "/api/user/ssh/connections");
  assert.equal(unauth.status, 401);

  // uid = 0 works
  const emptyList = await invoke("GET", "/api/user/ssh/connections", { user: { id: 0 } });
  assert.equal(emptyList.status, 200);
  assert.deepEqual(emptyList.body.connections, []);

  // Connect validation rejects missing credentials
  const badConnect = await invoke("POST", "/api/user/ssh/connect", {
    user: { id: 0 },
    body: { host: "127.0.0.1", username: "root" },
  });
  assert.equal(badConnect.status, 400);
  assert.match(badConnect.body.error, /password or private_key/i);

  // Unknown disconnect returns 404
  const missingDisc = await invoke("POST", "/api/user/ssh/connections/:id/disconnect", {
    user: { id: 0 },
    params: ["ssh_nonexistent"],
  });
  assert.equal(missingDisc.status, 404);

  // AI tool ssh_list_connections works
  const listed = await tools.get("ssh_list_connections").execute({}, { userId: 0 });
  assert.deepEqual(listed, { connections: [] });
});
