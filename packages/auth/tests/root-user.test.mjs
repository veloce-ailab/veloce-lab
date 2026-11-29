import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SqlDatabase } from "../../database-core/dist/index.js";
import { apply as applyUser } from "../../user/dist/index.js";
import { apply as applyAuth } from "../dist/index.js";

function createMemoryDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  return new SqlDatabase({
    dialect: "sqlite",
    async execute(sql, params = []) {
      const normalized = params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
      const res = sqlite.prepare(sql).run(...normalized);
      return {
        insertId: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : undefined,
        changes: Number(res.changes ?? 0),
      };
    },
    async one(sql, params = []) {
      const normalized = params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
      return sqlite.prepare(sql).get(...normalized);
    },
    async many(sql, params = []) {
      const normalized = params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
      return sqlite.prepare(sql).all(...normalized);
    },
    async close() {
      sqlite.close();
    },
  });
}

function createMockContext(db) {
  const components = {
    database: db,
    dashboard: { addEntry() {} },
  };
  const routes = new Map();
  const middlewares = [];
  const ctx = {
    component: components,
    i18n() {},
    setInterval() {},
    registerComponent(name, value) {
      components[name] = value;
    },
    getCore() {
      return {
        getComponent(name) {
          return components[name];
        },
      };
    },
    use(name, fn) {
      middlewares.push({ name, fn });
    },
    route(path) {
      const entry = { path, methods: ["GET"], handler: null };
      return {
        methods(...methods) {
          entry.methods = methods.map((m) => m.toUpperCase());
          return this;
        },
        action(handler) {
          entry.handler = handler;
          for (const method of entry.methods) {
            routes.set(`${method} ${path}`, handler);
          }
          return this;
        },
      };
    },
  };
  async function invoke(method, path, { body, headers = {}, cookie = {}, user } = {}) {
    const [pathname, search = ""] = path.split("?");
    const response = { status: 200, body: undefined, head: {}, cookies: {} };
    const session = {
      pathname,
      protocol: "http",
      cookie: { ...cookie },
      client: { req: { method: method.toUpperCase(), headers } },
      properties: user ? { user } : {},
      head: response.head,
      set status(code) {
        response.status = code;
      },
      get status() {
        return response.status;
      },
      setMime() {},
      setCookie(name, value) {
        response.cookies[name] = value;
      },
      async parseRequestBody() {
        return body ?? {};
      },
      respond(payload) {
        response.body = payload;
      },
    };
    const handler = routes.get(`${method.toUpperCase()} ${pathname}`);
    assert.ok(handler, `route ${method.toUpperCase()} ${pathname} should exist`);
    await handler(session, new URLSearchParams(search));
    return { ...response, session };
  }
  return { ctx, components, invoke };
}

test("uid=0 built-in superuser works automatically when auth is not enabled", async () => {
  const db = createMemoryDatabase();
  const { ctx, components, invoke } = createMockContext(db);
  await applyUser(ctx);

  const rootRow = await components.user.findById(0);
  assert.ok(rootRow, "uid=0 row should be created on startup");
  assert.equal(rootRow.id, 0);
  assert.equal(rootRow.username, "root");
  assert.equal(rootRow.password_hash, "");
  assert.equal(Boolean(rootRow.is_admin), true);
  assert.equal(Number(rootRow.permission_level), 100);

  const me = await invoke("GET", "/api/user/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.id, 0);
  assert.equal(me.body.username, "root");
  assert.equal(me.body.has_password, false);
  assert.equal("password_hash" in me.body, false);

  await db.close();
});

test("uid=0 built-in superuser with auth: visible, non-deletable, non-demotable, no-password by default, loginable after admin sets password", async () => {
  const db = createMemoryDatabase();
  const { ctx, components, invoke } = createMockContext(db);
  await applyUser(ctx);
  await applyAuth(ctx, {
    username: "admin",
    password: "admin-password-123",
    email: "admin@localhost",
    passwordLoginEnabled: true,
    passwordRegistrationEnabled: false,
    registrationMode: "disabled",
    allowedLoginMethods: ["password"],
    allowedRegistrationProviders: [],
  });

  // Unauthenticated /api/user/me must return 401 when auth is enabled
  const unauthMe = await invoke("GET", "/api/user/me");
  assert.equal(unauthMe.status, 401);

  // root (uid=0) has no password by default and cannot log in
  const emptyLogin = await invoke("POST", "/auth/password/login", {
    body: { identifier: "root", password: "" },
  });
  assert.equal(emptyLogin.status, 401);

  const wrongLogin = await invoke("POST", "/auth/password/login", {
    body: { identifier: "root", password: "any-password" },
  });
  assert.equal(wrongLogin.status, 401);

  // Admin can see uid=0 in /api/auth/users
  const admin = await components.user.findByIdentifier("admin");
  assert.ok(admin && admin.id > 0);

  const list = await invoke("GET", "/api/auth/users", { user: admin });
  assert.equal(list.status, 200);
  assert.equal(list.body.builtin, 0);
  const rootInList = list.body.users.find((u) => u.id === 0);
  assert.ok(rootInList, "uid=0 should appear in users list");
  assert.equal(rootInList.has_password, false);

  // Admin cannot delete uid=0
  const delRoot = await invoke("POST", "/api/auth/users/delete", {
    user: admin,
    body: { id: 0 },
  });
  assert.equal(delRoot.status, 409);
  assert.equal(delRoot.body.error, "builtin");

  // Admin cannot demote uid=0
  const demoteRoot = await invoke("POST", "/api/auth/users/update", {
    user: admin,
    body: { id: 0, is_admin: false, permission_level: 10 },
  });
  assert.equal(demoteRoot.status, 409);
  assert.equal(demoteRoot.body.error, "builtin");

  // Admin sets a password for uid=0
  const setPwd = await invoke("POST", "/api/auth/users/update", {
    user: admin,
    body: { id: 0, password: "root-secret-password" },
  });
  assert.equal(setPwd.status, 200);
  assert.equal(setPwd.body.user.id, 0);
  assert.equal(setPwd.body.user.has_password, true);

  // Now root (uid=0) can log in and use uid=0 session
  const rootLogin = await invoke("POST", "/auth/password/login", {
    body: { identifier: "root", password: "root-secret-password" },
  });
  assert.equal(rootLogin.status, 200);
  assert.equal(rootLogin.body.user.id, 0);
  const sessionToken = rootLogin.cookies.veloce_session;
  assert.ok(sessionToken);

  const rootMe = await invoke("GET", "/api/user/me", {
    cookie: { veloce_session: sessionToken },
  });
  assert.equal(rootMe.status, 200);
  assert.equal(rootMe.body.id, 0);
  assert.equal(rootMe.body.has_password, true);

  // /api/auth/identities also works for uid=0
  const rootUser = await components.user.findById(0);
  const identities = await invoke("GET", "/api/auth/identities", { user: rootUser });
  assert.equal(identities.status, 200);

  await db.close();
});

test("login endpoint enforces rate limiting (429 with Retry-After) against brute force", async () => {
  const db = createMemoryDatabase();
  const { ctx, invoke } = createMockContext(db);
  await applyUser(ctx);
  await applyAuth(ctx, {
    username: "admin",
    password: "admin-password-123",
    email: "admin@localhost",
    passwordLoginEnabled: true,
    passwordRegistrationEnabled: false,
    registrationMode: "disabled",
    allowedLoginMethods: ["password"],
    allowedRegistrationProviders: [],
  });

  // First 6 wrong attempts for the same identifier return 401; 7th must be 429
  for (let i = 0; i < 6; i++) {
    const res = await invoke("POST", "/auth/password/login", {
      headers: { "x-forwarded-for": "198.51.100.42" },
      body: { identifier: "admin", password: `wrong-pass-${i}` },
    });
    assert.equal(res.status, 401);
  }
  const blocked = await invoke("POST", "/auth/password/login", {
    headers: { "x-forwarded-for": "198.51.100.42" },
    body: { identifier: "admin", password: "wrong-pass-final" },
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.head["Retry-After"]) >= 1);

  await db.close();
});
