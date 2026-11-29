import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SqlDatabase } from "../../database-core/dist/index.js";
import { apply } from "../dist/index.js";

function createMemoryDb() {
  const sqlite = new DatabaseSync(":memory:");
  return new SqlDatabase({
    dialect: "sqlite",
    async execute(sql, params = []) {
      const norm = params.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
      const res = sqlite.prepare(sql).run(...norm);
      return { insertId: Number(res.lastInsertRowid ?? 0), changes: Number(res.changes ?? 0) };
    },
    async one(sql, params = []) {
      const norm = params.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
      return sqlite.prepare(sql).get(...norm);
    },
    async many(sql, params = []) {
      const norm = params.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
      return sqlite.prepare(sql).all(...norm);
    },
    async close() {
      sqlite.close();
    },
  });
}

test("chat-side-ask uses main session model, enforces tools:[], and injects live execution status", async () => {
  const db = createMemoryDb();
  await db.extend("advanced_chat_sessions", {
    id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    title: "string",
    model_name: "string",
    run_mode: "string",
    connector_workspace_path: "string",
    user_channel_id: "integer",
    agent_id: "string",
    updated_at: "timestamp",
  }, { primary: "id" });
  await db.extend("advanced_chat_runs", {
    id: { type: "string", nullable: false },
    session_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    status: "string",
    error_message: "text",
    started_at: "timestamp",
    finished_at: "timestamp",
    created_at: "timestamp",
  }, { primary: "id" });
  await db.extend("advanced_chat_run_events", {
    id: { type: "integer", autoIncrement: true },
    run_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    seq: "integer",
    event_type: "string",
    payload: "text",
    created_at: "timestamp",
  });
  await db.extend("advanced_chat_messages", {
    id: { type: "string", nullable: false },
    session_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    role: "string",
    content: "text",
    tool_calls: "text",
    sort_order: "integer",
    created_at: "timestamp",
  }, { primary: "id" });
  await db.extend("advanced_chat_session_tasks", {
    id: { type: "string", nullable: false },
    session_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    title: "string",
    status: "string",
  }, { primary: "id" });
  await db.extend("channels", {
    id: { type: "integer", autoIncrement: true },
    name: "string",
    type: "string",
    base_url: "string",
    api_key: "string",
    enabled: "boolean",
    priority: "integer",
    user_channel_id: "integer",
  });
  await db.extend("models", {
    id: { type: "integer", autoIncrement: true },
    model_name: "string",
  });
  await db.extend("model_configs", {
    id: { type: "integer", autoIncrement: true },
    channel_id: "integer",
    model_id: "integer",
    upstream_model_name: "string",
    enabled: "boolean",
  });

  const now = new Date().toISOString();
  await db.create("channels", {
    id: 1, name: "openai", type: "openai", base_url: "https://mock.local/v1", api_key: "sk-test", enabled: true, priority: 10, user_channel_id: 0,
  });
  await db.create("models", { id: 1, model_name: "gpt-4o" });
  await db.create("model_configs", { id: 1, channel_id: 1, model_id: 1, upstream_model_name: "gpt-4o", enabled: true });

  await db.create("advanced_chat_sessions", {
    id: "acs_main",
    user_id: 0,
    title: "Refactor auth",
    model_name: "gpt-4o",
    run_mode: "assistant",
    connector_workspace_path: "/workspace/app",
    updated_at: now,
  });
  await db.create("advanced_chat_messages", {
    id: "acm_1",
    session_id: "acs_main",
    user_id: 0,
    role: "user",
    content: "Please fix login rate limit",
    tool_calls: "[]",
    sort_order: 0,
    created_at: now,
  });
  await db.create("advanced_chat_runs", {
    id: "acr_1",
    session_id: "acs_main",
    user_id: 0,
    status: "running",
    error_message: "",
    started_at: now,
    created_at: now,
  });
  await db.create("advanced_chat_run_events", {
    run_id: "acr_1",
    user_id: 0,
    seq: 1,
    event_type: "tool_call",
    payload: JSON.stringify({ name: "edit_file", arguments: { path: "src/auth.ts" } }),
    created_at: now,
  });

  const capturedBuilds = [];
  const routes = new Map();
  const ctx = {
    component: {
      database: db,
      dashboard: { addEntry() {} },
      adapters: {
        build(params) {
          capturedBuilds.push(params);
          return { urlPath: "/v1/chat/completions", headers: { Authorization: "Bearer sk-test" }, body: { model: params.model } };
        },
        parse(_type, data) {
          return { content: data.choices[0].message.content };
        },
        async stream() {},
      },
    },
    getCore() {
      return { getComponent: () => undefined };
    },
    affect() {},
    route(path) {
      let methods = ["GET"];
      return {
        methods(...m) { methods = m; return this; },
        action(fn) { for (const method of methods) routes.set(`${method} ${path}`, fn); return this; },
      };
    },
  };
  apply(ctx);

  async function invoke(method, path, { user, body } = {}) {
    const [pathname, search = ""] = path.split("?");
    const res = { status: 200, body: undefined };
    const session = {
      client: {},
      properties: user ? { user } : {},
      set status(c) { res.status = c; },
      get status() { return res.status; },
      async parseRequestBody() { return body ?? {}; },
      respond(payload) { res.body = payload; },
    };
    await routes.get(`${method} ${pathname}`)(session, new URLSearchParams(search));
    return res;
  }

  // Unauthenticated must be 401
  const unauth = await invoke("GET", "/api/user/chat-side-ask/status?session_id=acs_main");
  assert.equal(unauth.status, 401);

  // uid=0 status check
  const statusRes = await invoke("GET", "/api/user/chat-side-ask/status?session_id=acs_main", { user: { id: 0 } });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.model_name, "gpt-4o");
  assert.equal(statusRes.body.run_status, "running");
  assert.ok(statusRes.body.latest_activity.includes("edit_file"));

  // Mock fetch for ask
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: "主对话正在调用 edit_file 修改 src/auth.ts。" } }],
  }), { status: 200, headers: { "content-type": "application/json" } });

  try {
    const askRes = await invoke("POST", "/api/user/chat-side-ask/ask", {
      user: { id: 0 },
      body: {
        session_id: "acs_main",
        stream: false,
        messages: [{ role: "user", content: "主对话现在在做什么？" }],
      },
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.body.model, "gpt-4o");
    assert.ok(askRes.body.content.includes("edit_file"));
    assert.equal(capturedBuilds.length, 1);
    assert.equal(capturedBuilds[0].model, "gpt-4o");
    assert.deepEqual(capturedBuilds[0].tools, []);
    assert.ok(capturedBuilds[0].system.includes("当前执行状态: running"));
    assert.ok(capturedBuilds[0].system.includes("edit_file"));
    assert.ok(capturedBuilds[0].system.includes("Please fix login rate limit"));

    // Main session messages must remain untouched
    const mainMsgs = await db.select("advanced_chat_messages", { session_id: "acs_main", user_id: 0 });
    assert.equal(mainMsgs.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    await db.close();
  }
});
