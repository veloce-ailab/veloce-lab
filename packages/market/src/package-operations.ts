import { accessSync, constants, existsSync, globSync, mkdirSync, readFileSync, realpathSync, openSync, closeSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import semver from "semver";
import { RegistryError, validPackageName } from "./registry.js";
import type { PackageState, RegistryPackage } from "./types.js";

type Manifest = { name?: string; version?: string; keywords?: string[]; packageManager?: string; workspaces?: string[] | { packages?: string[] }; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
// Yumeri 3.2.x exposes configPath, overridePath, hasConfigLayers, and baseConfig at runtime.
// saveConfig catches write errors, so its Promise alone cannot establish that
// the on-disk configuration (or override patch) was saved.
export interface MarketLoader {
  configPath?: string;
  overridePath?: string;
  hasConfigLayers?: boolean;
  baseConfig?: { plugins?: Record<string, unknown>; [key: string]: unknown };
  config: { plugins: Record<string, unknown> };
  getPluginEntry(id: string): { moduleName: string; configKey: string } | undefined;
  saveConfig(): Promise<void>;
}

const run = promisify(execFile);
const hostKey = Symbol.for("velocelab.market.package-operations");
const hosts: Map<string, { busy: boolean; restartPending: boolean; recoveryRequired?: boolean }> = (globalThis as any)[hostKey] ??= new Map();
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const declarations = (manifest: Manifest) => ({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies });
const inside = (root: string, file: string) => { const relative = path.relative(root, file); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); };

function installed(name: string, from: string): { manifest: Manifest; file: string } | undefined {
  if (!validPackageName(name)) return;
  const require = createRequire(path.join(from, "package.json"));
  let file: string;
  try {
    file = require.resolve(`${name}/package.json`);
  } catch {
    // Some packages hide package.json in exports. Resolving an entry reads no
    // package code; walk to its own manifest and verify its exact npm name.
    try { file = require.resolve(name); } catch {
      file = path.join(from, "node_modules", name, "package.json");
    }
  }
  let directory = path.dirname(file);
  while (true) {
    const manifestPath = path.join(directory, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = readJson<Manifest>(manifestPath);
      if (manifest.name === name) return { manifest, file: realpathSync(manifestPath) };
    }
    const parent = path.dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}

function builtinNames(root: string, manifest?: Manifest): Set<string> {
  const names = new Set<string>();
  const workspaces = Array.isArray(manifest?.workspaces) ? manifest.workspaces : manifest?.workspaces?.packages ?? [];
  for (const pattern of workspaces) {
    if (typeof pattern !== "string" || pattern.startsWith("!") || path.isAbsolute(pattern) || pattern.split(/[\\/]/).includes("..")) continue;
    for (const file of globSync(`${pattern.replaceAll("\\", "/")}/package.json`, { cwd: root, exclude: ["**/node_modules/**"] })) {
      const target = realpathSync(path.join(root, file));
      if (!inside(root, target)) continue;
      const name = readJson<Manifest>(target).name;
      if (name && validPackageName(name)) names.add(name);
    }
  }
  const shipped = path.join(root, "veloce-builtins.json");
  if (existsSync(shipped)) {
    const data = readJson<{ version: number; packages: string[] }>(shipped);
    if (data.version !== 1 || !Array.isArray(data.packages) || data.packages.some((name) => typeof name !== "string" || !validPackageName(name))) throw new Error("Invalid built-in package manifest");
    for (const name of data.packages) names.add(name);
  }
  return names;
}

function manager(root: string, manifest: Manifest) {
  const name = manifest.packageManager?.split("@")[0] || (existsSync(path.join(root, "yarn.lock")) ? "yarn" : existsSync(path.join(root, "pnpm-lock.yaml")) ? "pnpm" : "npm");
  if (!["npm", "yarn", "pnpm"].includes(name)) throw new RegistryError(409, "This package manager is not supported by the market");
  const directories = [...new Set([path.dirname(process.execPath), ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)])];
  const candidates = directories.flatMap((directory) => name === "npm"
    ? [path.join(directory, "node_modules/npm/bin/npm-cli.js"), path.resolve(directory, "../lib/node_modules/npm/bin/npm-cli.js")]
    : [path.join(directory, `node_modules/corepack/dist/${name}.js`), path.resolve(directory, `../lib/node_modules/corepack/dist/${name}.js`), path.join(directory, `node_modules/${name}/bin/${name}.cjs`), path.join(directory, `node_modules/${name}/bin/${name}.js`)]);
  const cli = candidates.find((file) => existsSync(file));
  if (!cli) throw new RegistryError(409, "No supported package-manager CLI was found; configure Node.js/Corepack on this host");
  return {
    name, cli,
    args(action: string, spec: string) {
      if (name === "yarn") return action === "uninstall" ? ["remove", spec] : ["add", "--exact", spec];
      if (name === "pnpm") return [action === "uninstall" ? "remove" : "add", ...(manifest.workspaces || existsSync(path.join(root, "pnpm-workspace.yaml")) ? ["--workspace-root"] : []), ...(action === "uninstall" ? [] : ["--save-exact"]), spec];
      return action === "uninstall" ? ["uninstall", "--save", spec] : ["install", "--save-exact", spec];
    },
  };
}

export function createPackageOperations(getLoader: () => MarketLoader | undefined, cwd = process.cwd()) {
  const root = realpathSync(cwd);
  const host = hosts.get(root) ?? { busy: false, restartPending: false };
  hosts.set(root, host);
  let disposed = false;

  function project() {
    const file = path.join(root, "package.json");
    return existsSync(file) ? readJson<Manifest>(file) : undefined;
  }
  function entries(loader = getLoader()) {
    return Object.keys(loader?.config?.plugins ?? {}).map((key) => loader!.getPluginEntry(key.replace(/^~/, ""))).filter((entry) => entry && validPackageName(entry.moduleName));
  }
  function resolveOverridePath(loader: MarketLoader | undefined): string | undefined {
    if (loader?.overridePath) return loader.overridePath;
    if (!loader?.configPath) return undefined;
    const dir = path.dirname(loader.configPath);
    const ext = path.extname(loader.configPath);
    const base = path.basename(loader.configPath, ext);
    return path.join(dir, `${base}.override.json`);
  }
  function availability() {
    try {
      if (host.busy || host.restartPending || host.recoveryRequired || existsSync(path.join(root, ".veloce-market.lock"))) throw new RegistryError(409, "Package operations are locked or awaiting a server restart/recovery");
      const manifest = project();
      if (!manifest) throw new RegistryError(409, "This deployment has no project package.json; package changes require an application update");
      const loader = getLoader();
      const targetConfigPath = resolveOverridePath(loader);
      if (!loader?.config?.plugins || !targetConfigPath || !path.isAbsolute(targetConfigPath)) throw new RegistryError(409, "The loader does not expose a verifiable configuration file");
      const writableTarget = existsSync(targetConfigPath) ? targetConfigPath : path.dirname(targetConfigPath);
      for (const file of [root, path.join(root, "package.json"), writableTarget, ...["yarn.lock", "package-lock.json", "pnpm-lock.yaml"].map((file) => path.join(root, file)).filter(existsSync)]) accessSync(file, constants.W_OK);
      manager(root, manifest);
      return { available: true, reason: undefined };
    } catch (error) {
      return { available: false, reason: error instanceof RegistryError ? error.message : "Project files or configuration are not writable or valid" };
    }
  }
  function inspect() {
    const manifest = project();
    const builtins = builtinNames(root, manifest);
    const cache = new Map<string, ReturnType<typeof installed>>();
    const resolve = (name: string, from = root) => {
      const key = `${from}\0${name}`;
      if (!cache.has(key)) cache.set(key, installed(name, from));
      return cache.get(key);
    };
    function state(name: string, remote?: RegistryPackage): PackageState {
      const local = resolve(name);
      const builtin = builtins.has(name);
      const currentVersion = local?.manifest.version;
      const direct = Object.hasOwn(declarations(manifest ?? {}), name);
      const mutable = Boolean(local && !builtin && direct && inside(path.join(root, "node_modules"), local.file));
      const updateAvailable = Boolean(local && currentVersion && remote && semver.valid(currentVersion) && semver.valid(remote.version) && semver.gt(remote.version, currentVersion));
      return {
        installed: Boolean(local), currentVersion, builtin, updateAvailable,
        canUpdate: mutable && updateAvailable,
        canUninstall: mutable && referencedBy(name, manifest!, builtins, resolve).length === 0,
      };
    }
    function localPackages(): RegistryPackage[] {
      const names = new Set([...builtins, ...entries().map((entry) => entry!.moduleName)]);
      for (const name of Object.keys(declarations(manifest ?? {}))) {
        if (resolve(name)?.manifest.keywords?.includes("velocelab-plugin")) names.add(name);
      }
      return [...names].flatMap((name) => {
        const local = resolve(name);
        // Match the registry's source classification. Scope is never used by
        // state()/execute() to decide built-in protection or mutation rights.
        return local ? [{ name, version: local.manifest.version ?? "unknown", title: {}, description: {}, category: "other" as const, official: name.startsWith("@velocelab/"), verified: false, keywords: [], localOnly: true, ...state(name) }] : [];
      });
    }
    return { state, localPackages };
  }
  async function save(loader: MarketLoader, changedKeys?: Iterable<string>) {
    const targetOverridePath = resolveOverridePath(loader);
    if (!targetOverridePath) throw new Error("Override configuration path is not available");
    let override: Record<string, unknown> = {};
    if (existsSync(targetOverridePath)) {
      try {
        const parsed = readJson<unknown>(targetOverridePath);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) override = parsed as Record<string, unknown>;
      } catch {
        override = {};
      }
    }
    const overridePlugins: Record<string, unknown> =
      override.plugins && typeof override.plugins === "object" && !Array.isArray(override.plugins)
        ? { ...(override.plugins as Record<string, unknown>) }
        : {};
    const basePlugins = loader.baseConfig?.plugins ?? {};
    const currentPlugins = loader.config.plugins;
    const ids = new Set(Array.from(changedKeys ?? [], (k) => k.replace(/^~/, "")));
    for (const id of ids) {
      delete overridePlugins[id];
      delete overridePlugins[`~${id}`];
      const baseKey = Object.hasOwn(basePlugins, id) ? id : Object.hasOwn(basePlugins, `~${id}`) ? `~${id}` : undefined;
      const currentKey = Object.hasOwn(currentPlugins, id) ? id : Object.hasOwn(currentPlugins, `~${id}`) ? `~${id}` : undefined;
      if (!currentKey) {
        if (baseKey) overridePlugins[id] = null;
        continue;
      }
      if (baseKey === currentKey && JSON.stringify(basePlugins[baseKey]) === JSON.stringify(currentPlugins[currentKey])) continue;
      overridePlugins[currentKey] = structuredClone(currentPlugins[currentKey]);
    }
    if (Object.keys(overridePlugins).length > 0) override.plugins = overridePlugins;
    else delete override.plugins;
    mkdirSync(path.dirname(targetOverridePath), { recursive: true });
    writeFileSync(targetOverridePath, `${JSON.stringify(override, null, 2)}\n`, "utf8");
    readJson<Record<string, unknown>>(targetOverridePath);
  }
  function referencedBy(name: string, manifest: Manifest, builtins = builtinNames(root, manifest), resolve = installed): string[] {
    const references = new Set<string>();
    const visited = new Set<string>();
    const queue = Object.keys(declarations(manifest)).filter((value) => value !== name).map((value) => resolve(value, root));
    for (const builtin of builtins) if (builtin !== name) queue.push(resolve(builtin, root));
    while (queue.length) {
      const item = queue.pop();
      if (!item || visited.has(item.file)) continue;
      visited.add(item.file);
      const dependencies = { ...item.manifest.dependencies, ...item.manifest.optionalDependencies, ...item.manifest.peerDependencies };
      if (Object.hasOwn(dependencies, name)) references.add(item.manifest.name ?? "another package");
      for (const dependency of Object.keys(dependencies)) if (dependency !== name) queue.push(resolve(dependency, path.dirname(item.file)));
    }
    return [...references];
  }
  async function execute(action: "download" | "update" | "uninstall", name: string, resolveRemote: () => Promise<RegistryPackage>) {
    if (!validPackageName(name)) throw new RegistryError(400, "Invalid package name");
    if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
    const access = availability();
    if (!access.available) throw new RegistryError(409, access.reason!);
    host.busy = true;
    let lock: number | undefined;
    const lockFile = path.join(root, ".veloce-market.lock");
    try {
      try { lock = openSync(lockFile, "wx"); } catch { throw new RegistryError(409, "The project is locked by a package operation; if the process crashed, an administrator must remove .veloce-market.lock after confirming no package manager is running"); }
      const manifest = project()!;
      const loader = getLoader()!;
      const inspection = inspect();
      const current = inspection.state(name);
      if (current.builtin) throw new RegistryError(409, "Built-in plugins are managed with application updates and cannot be removed or overwritten by the market");
      const local = installed(name, root);
      if (local && !inside(path.join(root, "node_modules"), local.file)) throw new RegistryError(409, "Linked packages outside this project's node_modules cannot be changed by the market");
      if (action === "download" && current.installed) throw new RegistryError(409, "The package is already downloaded");
      if (action !== "download" && !current.installed) throw new RegistryError(409, "The package is not downloaded");
      if (action !== "download" && !Object.hasOwn(declarations(manifest), name)) throw new RegistryError(409, "This package is a transitive dependency; manage the package that requires it");
      if (action === "uninstall" && !inspection.localPackages().some((item) => item.name === name)) throw new RegistryError(409, "Only locally identified plugin packages can be removed by the market");
      const assertAvailableInstanceId = () => {
        if (!entries(loader).some((entry) => entry!.moduleName === name) && [name, `~${name}`].some((key) => Object.hasOwn(loader.config.plugins, key))) throw new RegistryError(409, "The package name is already used as another plugin instance's ID; rename that instance before downloading");
      };
      if (action === "download") assertAvailableInstanceId();
      let version: string | undefined;
      if (action !== "uninstall") {
        const remote = await resolveRemote();
        const parsed = semver.parse(remote.version);
        const exact = parsed && `${parsed.version}${parsed.build.length ? `+${parsed.build.join(".")}` : ""}`;
        if (remote.name !== name || exact !== remote.version) throw new RegistryError(502, "Registry did not return an exact semantic version");
        version = remote.version;
        if (action === "update" && (!semver.valid(current.currentVersion) || !semver.gt(version, current.currentVersion!))) throw new RegistryError(409, "No newer version is available");
      } else {
        const dependents = referencedBy(name, manifest);
        if (dependents.length) throw new RegistryError(409, `Package is required by: ${dependents.join(", ")}`);
      }
      if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
      const changed = new Map<string, { before: unknown; existed: boolean; expected: unknown; existsAfter: boolean }>();
      const change = (key: string, value?: unknown) => {
        changed.set(key, { before: structuredClone(loader.config.plugins[key]), existed: Object.hasOwn(loader.config.plugins, key), expected: value, existsAfter: value !== undefined });
        if (value === undefined) delete loader.config.plugins[key];
        else loader.config.plugins[key] = value;
      };
      let commandStarted = false;
      try {
        if (action === "uninstall") {
          for (const entry of entries(loader)) if (entry!.moduleName === name) change(entry!.configKey);
          await save(loader, changed.keys()); // Prevent --auto-install from resurrecting a removed module.
        }
        const pm = manager(root, manifest);
        commandStarted = true;
        await run(process.execPath, [pm.cli, ...pm.args(action, version ? `${name}@${version}` : name)], {
          cwd: root, shell: false, windowsHide: true, timeout: 300_000, maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
        });
        const after = installed(name, root);
        if (action === "uninstall" ? Boolean(after) : after?.manifest.version !== version) throw new Error("Package manager finished but the installed package does not match the requested state");
        if (action === "uninstall" && entries(loader).some((entry) => entry!.moduleName === name)) throw new Error("Plugin configuration changed concurrently during removal");
        if (action === "download" && !entries(loader).some((entry) => entry!.moduleName === name)) {
          assertAvailableInstanceId();
          change(`~${name}`, { module: name, config: {} });
          await save(loader, changed.keys());
        }
        host.restartPending = true;
        return { ok: true, name, version, restartRequired: true };
      } catch (error) {
        let restored = true;
        for (const [key, change] of changed) {
          if (Object.hasOwn(loader.config.plugins, key) !== change.existsAfter || JSON.stringify(loader.config.plugins[key]) !== JSON.stringify(change.expected)) { restored = false; continue; }
          if (change.existed) loader.config.plugins[key] = change.before;
          else delete loader.config.plugins[key];
        }
        if (changed.size) try { await save(loader, changed.keys()); } catch { restored = false; }
        // A timeout/output overflow can leave npm lifecycle descendants running.
        // Keep the file lock until an operator has checked the process tree and
        // package state; never pretend killing the direct CLI rolled back npm.
        if (commandStarted || !restored) host.recoveryRequired = true;
        throw new RegistryError(502, !restored
          ? "Package operation failed and configuration restoration failed. Operations are locked. An administrator must inspect configuration, package files and processes, then remove .veloce-market.lock and restart the server."
          : commandStarted
            ? "Package operation failed. Package files or child processes may remain changed. Operations are locked; refresh inventory, then have an administrator inspect processes and package files, remove .veloce-market.lock and restart the server."
            : "Configuration could not be saved; no package command was started.");
      }
    } finally {
      if (lock !== undefined) { closeSync(lock); if (!host.recoveryRequired) unlinkSync(lockFile); }
      host.busy = false;
    }
  }
  return { availability, inspect, execute, dispose() { disposed = true; } };
}
