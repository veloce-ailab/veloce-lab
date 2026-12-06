import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { loadComposedConfig, PluginLoader } from "@yumerijs/loader";
import { loadModule } from "./harness.mjs";

const stubs = {};
for (const name of ["node:fs", "node:path", "node:module", "node:util", "node:crypto", "semver"]) stubs[name] = await import(name);
stubs["node:child_process"] = { execFile() { assert.fail("No package manager should run"); } };
const { createPackageOperations } = await loadModule("src/package-operations.ts", { stubs, globals: { process, structuredClone } });

function setup(t, plugins, override) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "market-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, data) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(data));
  };
  write("user/yumeri.json", { plugins });
  if (override) write("user/yumeri.override.json", override);
  const configPath = path.join(root, "user/yumeri.json");
  const read = () => loadComposedConfig(configPath).config.plugins;
  const loader = Object.assign(new PluginLoader(), loadComposedConfig(configPath), { configPath });
  // No project manifest or CLI is needed to manage instances on desktop.
  const market = createPackageOperations(() => loader, root);
  const execute = (action, name, id) => market.execute(action, name, () => assert.fail("Unexpected registry request"), id);
  return { root, write, read, loader, market, execute };
}

test("toggling a named instance preserves its override and does not require a package manager", async t => {
  const pkg = "demo-plugin";
  const { write, loader, read, market, execute } = setup(t, {
    first: { module: pkg, config: { old: true } }, second: { module: pkg, config: {} },
  }, { plugins: { first: { $replace: true, config: { active: true } } } });
  write("node_modules/demo-plugin/package.json", { name: pkg, version: "1.0.0" });
  assert.equal(market.availability().available, false);
  await assert.rejects(execute("disable", pkg), /Choose a plugin instance/);
  await assert.rejects(execute("delete", pkg, "different"), /not found/);
  await execute("disable", pkg, "first");
  assert.deepEqual(read(), { "~first": { module: pkg, config: { active: true } }, second: { module: pkg, config: {} } });
  assert.deepEqual(loader.config.plugins, read());
});

test("deletion clears a missing module's instance without deleting a sibling or its package", async t => {
  const { execute, read, market } = setup(t, { ghost: { module: "missing", config: {} }, other: { module: "missing", config: {} } });
  const [item] = market.inspect().localPackages();
  assert.equal(item.installed, false);
  assert.equal(item.instances.length, 2);
  await execute("delete", "missing", "ghost");
  assert.deepEqual(read(), { other: { module: "missing", config: {} } });
});

test("new instance validation rolls back; optional services do not block enabling", async t => {
  const { write, loader, read, execute } = setup(t, {});
  write("package.json", { dependencies: { example: "1.0.0" } });
  write("node_modules/example/package.json", { name: "example", version: "1.0.0", keywords: ["velocelab-plugin"] });
  loader.loadModule = async () => ({ depend: ["database"], optional: ["cache"] });
  await assert.rejects(execute("enable", "example"), /database/);
  assert.deepEqual(loader.config.plugins, {});
  assert.deepEqual(read(), {});
  loader.core.components.database = {};
  await execute("enable", "example");
  assert.deepEqual(read(), { example: { module: "example", config: {} } });
});

test("required services and resolved npm versions guard separate instance and package actions", async t => {
  const { write, loader, market, execute } = setup(t, {
    source: { module: "provider", config: {} }, reader: { module: "consumer", config: {} },
  });
  write("package.json", { dependencies: { consumer: "1.0.0", provider: "1.0.0" } });
  write("node_modules/provider/package.json", { name: "provider", version: "1.0.0" });
  write("node_modules/consumer/package.json", { name: "consumer", version: "1.0.0", peerDependencies: { provider: "^1" } });
  loader.plugins = { source: {}, reader: { depend: ["records"] } };
  loader.pluginStatus = { source: "enabled", reader: "enabled" };
  loader.getContext("source").registerComponent("records", {});
  const state = market.inspect().state("provider", { version: "2.0.0", depend: ["new-service"] });
  assert.deepEqual([...state.requiredBy].sort(), ["consumer", "reader"]);
  assert.equal(state.canUpdate, false);
  assert.equal(state.canUninstall, false);
  assert.match(state.updateConflicts.join(", "), /consumer/);
  assert.match(state.updateConflicts.join(", "), /new-service/);
  await assert.rejects(execute("delete", "provider", "source"), /reader/);
  loader.plugins.backup = { provide: ["records"] };
  loader.pluginStatus.backup = "enabled";
  await execute("disable", "provider", "source");
});
