import assert from "node:assert/strict";
import test from "node:test";
import { apply } from "../dist/index.js";

/**
 * A connector plugin wired to an in-memory database so both registered
 * ConnectorTypes and HTTP routes can be tested directly.
 */
async function harness({ initialDevices = [] } = {}) {
  const tasks = [];
  const created = [];
  const routes = [];
  const devices = initialDevices.map((d) => ({ ...d }));
  let service;
  await apply(
    {
      i18n() {},
      on() {},
      emit: async () => undefined,
      setTimeout: (fn) => setTimeout(fn, 0),
      registerComponent(_name, value) {
        service = value;
      },
      component: {
        dashboard: { addEntry() {} },
        database: {
          async extend() {},
          async select(table, where = {}) {
            const rows = table === "advanced_chat_connector_devices" ? devices : tasks;
            return rows.filter((row) =>
              Object.entries(where).every(([k, v]) => row[k] === v),
            );
          },
          async create(table, values) {
            const row = { ...values };
            created.push({ table, values: { ...values } });
            if (table === "advanced_chat_connector_tasks") tasks.push(row);
            if (table === "advanced_chat_connector_devices") devices.push(row);
            return row;
          },
          async selectOne(table, where = {}) {
            const rows = table === "advanced_chat_connector_devices" ? devices : tasks;
            return rows.find((row) =>
              Object.entries(where).every(([k, v]) => row[k] === v),
            );
          },
          async update(table, where = {}, values = {}) {
            const rows = table === "advanced_chat_connector_devices" ? devices : tasks;
            let count = 0;
            for (const row of rows) {
              if (Object.entries(where).every(([k, v]) => row[k] === v)) {
                Object.assign(row, values);
                count += 1;
              }
            }
            return count;
          },
        },
      },
      route(path) {
        const entry = { path, methods: ["GET"], handler: null };
        const route = {
          methods(...methods) {
            entry.methods = methods.map((m) => m.toUpperCase());
            return route;
          },
          action(handler) {
            entry.handler = handler;
            for (const method of entry.methods) {
              routes.push({ method, path, handler });
            }
            return route;
          },
        };
        return route;
      },
    },
    { maxTaskResultChars: "1000000", maxTaskErrorChars: "100000" },
  );

  const call = async (method, path, body = {}, userId = 1) => {
    const route = routes.find(
      (entry) => entry.method === method.toUpperCase() && entry.path === path,
    );
    if (!route) throw new Error(`no route registered for ${method} ${path}`);
    let responded;
    const session = {
      properties: { user: { id: userId } },
      status: 200,
      async parseRequestBody() {
        return body;
      },
      respond(value) {
        responded = value;
      },
    };
    await route.handler(session);
    return { status: session.status, body: responded };
  };

  return { service, tasks, created, devices, routes, call };
}

test("registered ConnectorType action executes via service.execute and returns its result", async () => {
  const { service, devices } = await harness({
    initialDevices: [
      { id: "dev-ssh-1", user_id: 1, name: "prod", kind: "ssh", status: "online" },
    ],
  });
  service.registerType({
    id: "ssh",
    label: { zh: "SSH", en: "SSH" },
    creatable: true,
    actions: {
      read_file: (_userId, input, device) => ({
        device: device.id,
        path: input.path,
        content: "hello from ssh",
      }),
    },
  });

  const result = await service.execute(1, "read_file", {
    device_id: "dev-ssh-1",
    path: "a.txt",
  });
  assert.deepEqual(result, {
    device: "dev-ssh-1",
    path: "a.txt",
    content: "hello from ssh",
  });
});

test("unregistered device kind is rejected by execute and pickDirectory instead of queueing", async () => {
  const { service, created } = await harness({
    initialDevices: [
      { id: "dev-legacy", user_id: 1, name: "old-cli", kind: "cli", status: "online" },
    ],
  });

  await assert.rejects(
    service.execute(1, "read_file", { device_id: "dev-legacy", path: "a.txt" }),
    /not registered/,
  );
  await assert.rejects(
    service.pickDirectory(1, "dev-legacy", {}),
    /not registered/,
  );
  assert.equal(created.length, 0);
});

test("GET /api/user/advanced-chat/devices only returns devices whose kind is registered", async () => {
  const { service, call } = await harness({
    initialDevices: [
      { id: "dev-cli", user_id: 1, name: "legacy-cli", kind: "cli", status: "online" },
      { id: "dev-desktop", user_id: 1, name: "legacy-desktop", kind: "desktop", status: "online" },
      { id: "dev-ssh", user_id: 1, name: "prod-ssh", kind: "ssh", status: "online" },
    ],
  });
  service.registerType({
    id: "ssh",
    label: { zh: "SSH", en: "SSH" },
    creatable: true,
  });

  const res = await call("GET", "/api/user/advanced-chat/devices");
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].id, "dev-ssh");
  assert.equal(res.body[0].kind, "ssh");
});

test("POST /api/user/advanced-chat/devices enforces registered creatable device types", async () => {
  const { service, devices, call } = await harness();
  service.registerType({
    id: "local",
    label: { zh: "本机", en: "Local" },
    autoConnect: true,
    creatable: false,
  });
  service.registerType({
    id: "ssh",
    label: { zh: "SSH 远程主机", en: "SSH Remote Host" },
    creatable: true,
    async createDevice(userId, input) {
      const device = {
        id: "sshdev_new",
        user_id: userId,
        name: `${input.label || input.host} (SSH)`,
        kind: "ssh",
        status: "online",
      };
      devices.push(device);
      return device;
    },
  });

  const missingKind = await call("POST", "/api/user/advanced-chat/devices", {});
  assert.equal(missingKind.status, 400);
  assert.match(missingKind.body.error, /required/i);

  const unregistered = await call("POST", "/api/user/advanced-chat/devices", { kind: "cli" });
  assert.equal(unregistered.status, 400);
  assert.match(unregistered.body.error, /not registered/i);

  const nonCreatable = await call("POST", "/api/user/advanced-chat/devices", { kind: "local" });
  assert.equal(nonCreatable.status, 400);
  assert.match(nonCreatable.body.error, /cannot be added/i);

  const ok = await call("POST", "/api/user/advanced-chat/devices", {
    kind: "ssh",
    host: "10.0.0.5",
    label: "box",
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.id, "sshdev_new");
  assert.equal(ok.body.kind, "ssh");
  assert.equal(ok.body.online, true);
});

test("GET /api/user/advanced-chat/connector-types defaults creatable to false", async () => {
  const { service, call } = await harness();
  service.registerType({
    id: "local",
    label: { zh: "本机", en: "Local" },
    autoConnect: true,
  });
  service.registerType({
    id: "ssh",
    label: { zh: "SSH", en: "SSH" },
    creatable: true,
  });

  const res = await call("GET", "/api/user/advanced-chat/connector-types");
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.map((t) => ({ id: t.id, creatable: t.creatable })),
    [
      { id: "local", creatable: false },
      { id: "ssh", creatable: true },
    ],
  );
});

test("legacy app-connector token and polling routes are removed", async () => {
  const { routes } = await harness();
  const paths = new Set(routes.map((r) => `${r.method} ${r.path}`));
  for (const removed of [
    "POST /api/user/advanced-chat/devices/token",
    "POST /api/user/advanced-chat/devices/:id/token",
    "POST /api/user/advanced-chat/desktop/connector/ensure",
    "POST /api/advanced-chat/connectors/register",
    "POST /api/advanced-chat/connectors/heartbeat",
    "GET /api/advanced-chat/connectors/tasks/next",
    "POST /api/advanced-chat/connectors/tasks/:id/result",
  ]) {
    assert.equal(paths.has(removed), false, `${removed} should not be registered`);
  }
});

test("with no device to ask the seam still reports what it cannot serve", async () => {
  const { service } = await harness();
  await assert.rejects(
    service.execute(1, "read_file", { path: "a.txt" }),
    /No connector runtime serves the action "read_file"/,
  );
});

test("stopping one run cancels its approval and command, including a late success", async () => {
  const { service, tasks } = await harness({ initialDevices: [{ id: "dev-1", user_id: 1, kind: "local", status: "online" }] });
  const started = Promise.withResolvers();
  service.registerType({
    id: "local", label: { en: "Test", zh: "测试" },
    async runTask(_task, _device, signal) {
      started.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { success: true };
    },
  });
  const task = { device_id: "dev-1", action: "run_command", run_id: "run-a" };
  await service.createTask(1, { ...task, requiresApproval: true });
  await service.createTask(1, { ...task, run_id: "run-b", requiresApproval: true });
  const command = service.createTask(1, task);
  await started.promise;
  await service.cancelRunTasks(1, "run-a");
  assert.equal((await command).status, "cancelled");
  assert.deepEqual(tasks.map((row) => row.status), ["cancelled", "pending_approval", "cancelled"]);
  assert.ok(tasks[0].finished_at && tasks[2].finished_at);
});
