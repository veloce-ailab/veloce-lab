import test from "node:test";
import assert from "node:assert/strict";

function createMockDb() {
  const tables = new Map();
  const getTable = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const matches = (row, where) =>
    Object.entries(where || {}).every(([k, v]) => row[k] === v);

  return {
    tables,
    async select(table, where) {
      return getTable(table)
        .filter((r) => matches(r, where))
        .map((r) => ({ ...r }));
    },
    async selectOne(table, where) {
      const found = getTable(table).find((r) => matches(r, where));
      return found ? { ...found } : null;
    },
    async create(table, data) {
      const row = { ...data };
      getTable(table).push(row);
      return { ...row };
    },
    async update(table, where, values) {
      let count = 0;
      for (const row of getTable(table)) {
        if (matches(row, where)) {
          Object.assign(row, values);
          count++;
        }
      }
      return count;
    },
  };
}

test("@velocelab/device-ssh registers ssh connector type, syncs devices, and enforces workspace scope", async () => {
  const mod = await import("@velocelab/device-ssh");
  assert.equal(mod.SSH_TYPE, "ssh");
  assert.deepEqual(mod.provide, ["device-ssh"]);

  const db = createMockDb();
  let registeredType = null;
  let activeConns = [
    {
      id: "conn_1",
      userId: 42,
      label: "prod-box",
      host: "10.0.0.5",
      port: 22,
      username: "deploy",
      status: "connected",
    },
  ];
  const execCalls = [];
  const fakeSsh = {
    manager: {
      list(userId) {
        return activeConns.filter((c) => c.userId === userId);
      },
      get(userId, connId) {
        return activeConns.find((c) => c.userId === userId && c.id === connId) ?? null;
      },
      async listDirectory(_userId, _connId, targetPath) {
        return {
          path: targetPath || "/",
          entries: [
            { name: "app", path: `${targetPath || ""}/app`, type: "directory" },
            { name: "data", path: `${targetPath || ""}/data`, type: "directory" },
            { name: "notes.txt", path: `${targetPath || ""}/notes.txt`, type: "file" },
          ],
        };
      },
      async readFile(_userId, _connId, targetPath) {
        return { path: targetPath, content: "hello world\n", size: 12 };
      },
      async exec(userId, connId, command, opts) {
        execCalls.push({ userId, connId, command, opts });
        return { stdout: "ok\n", stderr: "", code: 0 };
      },
    },
  };

  let provided = null;
  const ctx = {
    i18n() {},
    registerComponent(name, service) {
      if (name === "device-ssh") provided = service;
    },
    setInterval() {
      return { unref() {} };
    },
    affect() {},
    on() {},
    component: {
      database: db,
      connector: {
        registerType(type) {
          registeredType = type;
        },
      },
      ssh: fakeSsh,
    },
  };

  await mod.apply(ctx, {
    commandWaitMs: "10000",
    allowCommandExecution: true,
    allowFileWrite: true,
  });

  assert.ok(registeredType, "ssh connector type should be registered");
  assert.equal(registeredType.id, "ssh");
  assert.equal(registeredType.autoConnect, true);
  assert.equal(registeredType.creatable, false);
  assert.ok(provided);

  // Sync creates an online device for active SSH connection
  const ensured = await registeredType.ensureDevice(42);
  assert.equal(ensured.id, "sshdev_conn_1");
  assert.equal(ensured.kind, "ssh");
  assert.equal(ensured.status, "online");
  assert.equal(ensured.name, "prod-box (SSH)");

  // list_directories filters only directories via ssh.manager.listDirectory
  const dirs = await registeredType.actions.list_directories(42, { path: "/srv" }, ensured);
  assert.equal(dirs.path, "/srv");
  assert.equal(dirs.directories.length, 2);
  assert.equal(dirs.directories[0].path, "/srv/app");

  // read_file inside workspace succeeds
  const file = await registeredType.actions.read_file(
    42,
    { workspace_path: "/srv/app", path: "README.md" },
    ensured,
  );
  assert.equal(file.content, "hello world\n");

  // read_file escaping workspace is rejected
  await assert.rejects(
    () =>
      registeredType.actions.read_file(
        42,
        { workspace_path: "/srv/app", path: "../../etc/passwd" },
        ensured,
      ),
    /outside the workspace/,
  );

  // Disconnecting SSH connection marks device offline and ensureDevice returns undefined safely
  activeConns = [];
  const afterDisconnect = await registeredType.ensureDevice(42);
  assert.equal(afterDisconnect, undefined);
  const row = await db.selectOne("advanced_chat_connector_devices", { id: "sshdev_conn_1" });
  assert.equal(row.status, "offline");
});
