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
        return { command, cwd: opts?.cwd || "/srv/app", stdout: "ok\n", stderr: "", exit_code: 0 };
      },
      async connect(userId, opts) {
        const info = {
          id: `conn_${activeConns.length + 1}`,
          userId,
          label: opts.label || `${opts.username}@${opts.host}`,
          host: opts.host,
          port: opts.port || 22,
          username: opts.username,
          status: "connected",
        };
        activeConns.push(info);
        return info;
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
  assert.equal(registeredType.creatable, true);
  assert.ok(provided);

  // createDevice connects via ssh.manager and returns the synced ssh device
  const createdDevice = await registeredType.createDevice(42, {
    host: "10.0.0.6",
    username: "ubuntu",
    password: "secret",
    label: "staging-box",
  });
  assert.equal(createdDevice.kind, "ssh");
  assert.equal(createdDevice.name, "staging-box (SSH)");
  assert.equal(createdDevice.status, "online");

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

async function setupSshHarness({
  allowUnsandboxedCommands = false,
  sandboxWritablePaths = "",
  hasBwrap = true,
} = {}) {
  const mod = await import("../dist/index.js");
  const db = createMockDb();
  const createdTasks = [];
  const execCalls = [];
  let registeredType = null;

  await db.create("advanced_chat_connector_tasks", {
    id: "task-completed",
    user_id: 1,
    status: "completed",
    result: "ok",
    error_message: "",
  });

  await mod.apply(
    {
      i18n() {},
      registerComponent() {},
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
          async createTask(_userId, input) {
            createdTasks.push(input);
            return { id: "task-completed", ...input };
          },
          async executeTask() {
            return true;
          },
        },
        ssh: {
          manager: {
            list() {
              return [];
            },
            get() {
              return null;
            },
            async exec(userId, connId, command, opts) {
              execCalls.push({ userId, connId, command, opts });
              if (command.includes("command -v bwrap")) {
                return hasBwrap
                  ? { command, cwd: "", exit_code: 0, stdout: "", stderr: "" }
                  : { command, cwd: "", exit_code: 1, stdout: "", stderr: "bwrap not found" };
              }
              return {
                command,
                cwd: opts?.cwd || "/srv/app",
                exit_code: 0,
                stdout: "ran\n",
                stderr: "",
              };
            },
          },
        },
      },
    },
    {
      commandWaitMs: "5000",
      allowCommandExecution: true,
      allowFileWrite: true,
      allowUnsandboxedCommands,
      sandboxWritablePaths,
    },
  );

  const device = { id: "sshdev_conn_1", name: "prod-box (SSH)", desktop_instance_id: "conn_1" };
  return { registeredType, createdTasks, execCalls, device };
}

test("device-ssh run_command and git_action honor approval modes and escalation requests", async () => {
  const { registeredType, createdTasks, device } = await setupSshHarness();

  await registeredType.actions.run_command(
    1,
    { command: "echo hi", approval_mode: "sandbox", connector_workspace_path: "/srv/app" },
    device,
  );
  await registeredType.actions.run_command(
    1,
    { command: "echo hi", approval_mode: "assistant", connector_workspace_path: "/srv/app" },
    device,
  );
  await registeredType.actions.run_command(
    1,
    {
      command: "npm install -g foo",
      approval_mode: "sandbox",
      connector_workspace_path: "/srv/app",
      request_full_access: true,
      full_access_reason: "needs global npm dir",
    },
    device,
  );
  await registeredType.actions.git_action(
    1,
    { approval_mode: "sandbox", action: "commit", connector_workspace_path: "/srv/app" },
    device,
  );
  await registeredType.actions.git_action(
    1,
    { approval_mode: "assistant", action: "commit", connector_workspace_path: "/srv/app" },
    device,
  );

  assert.deepEqual(
    createdTasks.map((t) => [t.action, t.requiresApproval, Boolean(t.escalation)]),
    [
      ["run_command", false, false],
      ["run_command", true, false],
      ["run_command", true, true],
      ["git_action", false, false],
      ["git_action", true, false],
    ],
  );
});

test("device-ssh runTask confines sandbox commands with remote bwrap and labels output", async () => {
  const { registeredType, execCalls, device } = await setupSshHarness({ hasBwrap: true });
  const outcome = await registeredType.runTask(
    {
      id: "t1",
      user_id: 1,
      device_id: device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({ command: "echo hello", approval_mode: "sandbox" }),
    },
    device,
  );

  assert.equal(outcome.success, true);
  assert.match(outcome.result, /sandbox: bwrap/);
  assert.equal(execCalls.length, 2);
  assert.match(execCalls[0].command, /command -v bwrap/);
  assert.match(execCalls[1].command, /bwrap "\$@" --unshare-pid/);
  assert.match(execCalls[1].command, /\/srv\/app/);
});

test("device-ssh runTask refuses sandbox without bwrap unless allowUnsandboxedCommands or full_access/escalation", async () => {
  const strict = await setupSshHarness({ hasBwrap: false, allowUnsandboxedCommands: false });
  const refused = await strict.registeredType.runTask(
    {
      id: "t2",
      user_id: 1,
      device_id: strict.device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({ command: "echo hello", approval_mode: "sandbox" }),
    },
    strict.device,
  );
  assert.equal(refused.success, false);
  assert.match(refused.error_message, /Permission denied: no remote kernel sandbox/);

  // full_access runs unconfined directly
  const fullAccess = await strict.registeredType.runTask(
    {
      id: "t3",
      user_id: 1,
      device_id: strict.device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({ command: "echo free", approval_mode: "full_access" }),
    },
    strict.device,
  );
  assert.equal(fullAccess.success, true);
  assert.equal(strict.execCalls[strict.execCalls.length - 1].command, "echo free");

  // Unapproved escalation is refused without invoking ssh.manager.exec
  const callsBefore = strict.execCalls.length;
  const unapprovedEsc = await strict.registeredType.runTask(
    {
      id: "t4",
      user_id: 1,
      device_id: strict.device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({
        command: "echo esc",
        approval_mode: "sandbox",
        sandbox_escalation: { reason: "test", approved: false },
      }),
    },
    strict.device,
  );
  assert.equal(unapprovedEsc.success, false);
  assert.match(unapprovedEsc.error_message, /not approved/);
  assert.equal(strict.execCalls.length, callsBefore);

  // Approved escalation runs unconfined with explanation
  const approvedEsc = await strict.registeredType.runTask(
    {
      id: "t5",
      user_id: 1,
      device_id: strict.device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({
        command: "echo esc-ok",
        approval_mode: "sandbox",
        sandbox_escalation: { reason: "needs /opt", approved: true },
      }),
    },
    strict.device,
  );
  assert.equal(approvedEsc.success, true);
  assert.match(approvedEsc.result, /sandbox: none \(the user approved running outside the workspace: needs \/opt\)/);

  // allowUnsandboxedCommands permits running when bwrap is absent
  const permissive = await setupSshHarness({ hasBwrap: false, allowUnsandboxedCommands: true });
  const fallback = await permissive.registeredType.runTask(
    {
      id: "t6",
      user_id: 1,
      device_id: permissive.device.id,
      action: "run_command",
      workspace_path: "/srv/app",
      payload: JSON.stringify({ command: "echo fallback", approval_mode: "sandbox" }),
    },
    permissive.device,
  );
  assert.equal(fallback.success, true);
  assert.equal(permissive.execCalls[1].command, "echo fallback");
});
