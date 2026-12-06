import { accessSync, constants, existsSync, globSync, readFileSync, realpathSync, openSync, closeSync, unlinkSync, writeFileSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import semver from "semver";
import { parsePackage, RegistryError, validPackageName } from "./registry.js";
import { isInstanceAction, type PackageAction, type PackageState, type RegistryPackage } from "./types.js";
import { configuredEntries, editInstance, missingServices, runtimeDependencies, type MarketLoader } from "./instances.js";
export type { MarketLoader } from "./instances.js";

type Manifest = {
  name?: string; version?: string; description?: string; keywords?: string[]; license?: string; homepage?: string;
  author?: string | { name?: string }; repository?: string | { url?: string };
  velocelab?: { title?: string | object; description?: string | object; category?: string; icon?: string; depend?: string[] };
  packageManager?: string; workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>;
};

const run = promisify(execFile);
const hostKey = Symbol.for("velocelab.market.package-operations");
const hosts: Map<string, { busy: boolean; restartPending: boolean; recoveryRequired?: boolean }> = (globalThis as any)[hostKey] ??= new Map();
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const declarations = (manifest: Manifest) => ({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies });
const inside = (root: string, file: string) => { const relative = path.relative(root, file); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); };

function installed(name: string, from: string): { manifest: Manifest; file: string } | undefined {
  if (!validPackageName(name)) return;
  const require = createRequire(path.join(from, "package.json"));
  // Read manifests through Node's lookup paths; packages may hide both their
  // package.json and their entry point behind ESM-only exports.
  for (const dir of require.resolve.paths(name) ?? []) {
    const file = path.join(dir, name, "package.json");
    if (!existsSync(file)) continue;
    const manifest = readJson<Manifest>(file);
    return manifest.name === name ? { manifest, file: realpathSync(file) } : undefined;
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
  function resolveOverridePath(loader: MarketLoader | undefined): string | undefined {
    if (loader?.overridePath) return loader.overridePath;
    if (!loader?.configPath) return undefined;
    const dir = path.dirname(loader.configPath);
    const ext = path.extname(loader.configPath);
    const base = path.basename(loader.configPath, ext);
    return path.join(dir, `${base}.override.json`);
  }
  // Desktop ships a read-only server payload and keeps its override in user data.
  function lockFile() {
    const config = resolveOverridePath(getLoader());
    const directory = !existsSync(path.join(root, "package.json")) && config ? path.dirname(config) : root;
    return path.join(directory, ".veloce-market.lock");
  }
  function availability(configOnly = false) {
    try {
      if (host.busy || host.restartPending || host.recoveryRequired || existsSync(lockFile())) throw new RegistryError(409, "Package operations are locked or awaiting a server restart/recovery");
      const loader = getLoader();
      const targetConfigPath = resolveOverridePath(loader);
      if (!loader?.config?.plugins || !targetConfigPath || !path.isAbsolute(targetConfigPath)) throw new RegistryError(409, "The loader does not expose a verifiable configuration file");
      const writableTarget = existsSync(targetConfigPath) ? targetConfigPath : path.dirname(targetConfigPath);
      for (const file of [path.dirname(lockFile()), path.dirname(targetConfigPath), writableTarget]) accessSync(file, constants.W_OK);
      if (!configOnly) {
        const manifest = project();
        if (!manifest) throw new RegistryError(409, "This deployment has no project package.json; package changes require an application update");
        for (const file of ["package.json", "yarn.lock", "package-lock.json", "pnpm-lock.yaml"].map(file => path.join(root, file)).filter(existsSync)) accessSync(file, constants.W_OK);
        manager(root, manifest);
      }
      return { available: true, reason: undefined };
    } catch (error) {
      return { available: false, reason: error instanceof RegistryError ? error.message : "Project files or configuration are not writable or valid" };
    }
  }
  function inspect() {
    const manifest = project();
    const builtins = builtinNames(root, manifest);
    const loader = getLoader();
    const entries = configuredEntries(loader);
    const configuredNames = new Set(entries.map(entry => entry.moduleName));
    const declared = declarations(manifest ?? {});
    const requiredByInstances = runtimeDependencies(loader);
    const cache = new Map<string, ReturnType<typeof installed>>();
    const resolve = (name: string, from = root) => {
      const key = `${from}\0${name}`;
      if (!cache.has(key)) cache.set(key, installed(name, from));
      return cache.get(key);
    };
    // Index the installed graph once per inspection. Edges refer to the resolved
    // manifest, so a dependency on a separate nested copy does not block changes.
    type Edge = { parent: string; name: string; range: string };
    const parents = new Map<string, Edge[]>();
    const roots = new Set<string>();
    let indexed = false;
    function references(name: string) {
      const target = resolve(name);
      if (!target) return [];
      if (!indexed) {
        const start = new Set([...Object.keys(declarations(manifest ?? {})), ...builtins, ...entries.map(entry => entry.moduleName)]);
        const queue = [...start].map(pkg => resolve(pkg)).filter(Boolean);
        for (const pkg of queue) roots.add(pkg.file);
        const visited = new Set<string>();
        while (queue.length) {
          const pkg = queue.pop()!;
          if (visited.has(pkg.file)) continue;
          visited.add(pkg.file);
          const deps = { ...pkg.manifest.dependencies, ...pkg.manifest.optionalDependencies, ...pkg.manifest.peerDependencies };
          for (const [dependency, range] of Object.entries(deps)) {
            const child = resolve(dependency, path.dirname(pkg.file));
            if (!child) continue;
            const incoming = parents.get(child.file) ?? [];
            incoming.push({ parent: pkg.file, name: pkg.manifest.name!, range });
            parents.set(child.file, incoming);
            queue.push(child);
          }
        }
        indexed = true;
      }
      // Ignore cycles reachable only through the package being removed.
      return (parents.get(target.file) ?? []).filter(edge => {
        const queue = [edge.parent];
        const seen = new Set([target.file]);
        while (queue.length) {
          const file = queue.pop()!;
          if (seen.has(file)) continue;
          if (roots.has(file)) return true;
          seen.add(file);
          for (const parent of parents.get(file) ?? []) queue.push(parent.parent);
        }
        return false;
      });
    }
    function updateConflicts(name: string, remote: RegistryPackage): string[] {
      const conflicts = references(name)
        .filter(({ range }) => semver.validRange(range) && !semver.satisfies(remote.version, range))
        .map(edge => `${edge.name} (${edge.range})`);
      for (const [peer, range] of Object.entries(remote.peerDependencies ?? {})) {
        const version = resolve(peer)?.manifest.version;
        if (version && semver.validRange(range) && !semver.satisfies(version, range)) conflicts.push(`${peer}@${version} (requires ${range})`);
      }
      if (entries.some(entry => entry.moduleName === name && entry.enabled)) {
        for (const service of missingServices(loader!, remote.depend)) conflicts.push(`Missing service: ${service}`);
      }
      return [...new Set(conflicts)];
    }
    function state(name: string, remote?: RegistryPackage, configOnly = false): PackageState {
      const local = resolve(name);
      const builtin = builtins.has(name);
      const currentVersion = local?.manifest.version;
      const direct = Object.hasOwn(declared, name);
      const mutable = Boolean(!configOnly && local && !builtin && direct && inside(path.join(root, "node_modules"), local.file));
      const updateAvailable = Boolean(local && currentVersion && remote && semver.valid(currentVersion) && semver.valid(remote.version) && semver.gt(remote.version, currentVersion));
      const instances = entries.filter(entry => entry.moduleName === name).map(({ id, enabled }) => ({
        id, enabled, requiredBy: requiredByInstances([id]),
      }));
      const requiredBy = new Set(requiredByInstances(instances.map(instance => instance.id)));
      if (mutable) for (const ref of references(name)) requiredBy.add(ref.name);
      const conflicts = mutable && updateAvailable ? updateConflicts(name, remote!) : [];
      return {
        installed: Boolean(local), currentVersion, builtin, updateAvailable, instances, requiredBy: [...requiredBy],
        canUpdate: mutable && updateAvailable && !conflicts.length, updateConflicts: conflicts,
        canUninstall: mutable && !requiredBy.size,
      };
    }
    function localPackage(name: string): RegistryPackage | undefined {
      const pkg = resolve(name)?.manifest;
      const directPlugin = Object.hasOwn(declared, name) && pkg?.keywords?.includes("velocelab-plugin");
      if (!configuredNames.has(name) && !(pkg && (builtins.has(name) || directPlugin))) return;
      const metadata = pkg?.velocelab;
      const repository = typeof pkg?.repository === "string" ? pkg.repository : pkg?.repository?.url;
      const description = metadata?.description ?? pkg?.description;
      return {
        ...parsePackage({
          name, version: pkg?.version ?? "unknown",
          title: typeof metadata?.title === "string" ? { en: metadata.title } : metadata?.title,
          description: typeof description === "string" ? { en: description } : description,
          category: metadata?.category, icon: metadata?.icon, depend: metadata?.depend,
          author: typeof pkg?.author === "string" ? pkg.author : pkg?.author?.name,
          license: pkg?.license, homepage: pkg?.homepage, keywords: pkg?.keywords,
          repository: typeof repository === "string" ? repository.replace(/^git\+https:/, "https:").replace(/\.git$/, "") : undefined,
          peerDependencies: pkg?.peerDependencies, official: name.startsWith("@velocelab/"),
        }),
        ...state(name), localOnly: true,
      };
    }
    function localPackages(): RegistryPackage[] {
      const names = new Set([...builtins, ...configuredNames, ...Object.keys(declared)]);
      return [...names].map(localPackage).filter(Boolean);
    }
    const installedDependencies = (name: string) => Object.keys(resolve(name)?.manifest.dependencies ?? {});
    return { state, localPackage, localPackages, installedDependencies, updateConflicts, recognized: (name: string) => builtins.has(name) || configuredNames.has(name) || Boolean(resolve(name)?.manifest.keywords?.includes("velocelab-plugin")) };
  }
  // Write only the touched instances. Renaming the old override on a toggle
  // retains its patch semantics, including $replace, across a server restart.
  function save(loader: MarketLoader, changedKeys: Iterable<string>, toggle: boolean) {
    const file = resolveOverridePath(loader)!;
    const read = () => {
      const data = existsSync(file) ? readJson<Record<string, any>>(file) : {};
      const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value);
      if (!object(data) || (data.plugins !== undefined && !object(data.plugins))) throw new Error("Invalid configuration override");
      return data;
    };
    const write = (data: Record<string, unknown>, plugins: Record<string, unknown>) => {
      if (Object.keys(plugins).length) data.plugins = plugins;
      else delete data.plugins;
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        renameSync(temp, file);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    };
    const doc = read();
    const previous = doc.plugins ?? {};
    const next = { ...previous };
    const ids = new Set(Array.from(changedKeys, key => key.replace(/^~/, "")));
    const keys = [...ids].flatMap(id => [id, "~" + id]);
    for (const id of ids) {
      const disabled = "~" + id;
      const old = Object.hasOwn(previous, id) ? previous[id] : previous[disabled];
      delete next[id];
      delete next[disabled];
      const entry = loader.getPluginEntry(id);
      const base = loader.baseConfig?.plugins ?? {};
      const baseKey = Object.hasOwn(base, id) ? id : Object.hasOwn(base, disabled) ? disabled : undefined;
      if (!entry) {
        if (baseKey) next[id] = null;
      } else if (toggle) {
        if (old !== undefined) next[entry.configKey] = typeof old?.enabled === "boolean" ? { ...old, enabled: entry.enabled } : old;
        else if (entry.configKey !== baseKey) next[entry.configKey] = {};
      } else {
        // A newly created default instance can replace a deletion of a base instance.
        next[entry.configKey] = { ...loader.config.plugins[entry.configKey] as object, ...(baseKey ? { $replace: true } : {}) };
      }
    }
    write(doc, next);
    return () => {
      const latest = read();
      const restored = { ...latest.plugins };
      for (const key of keys) {
        if (JSON.stringify(restored[key]) !== JSON.stringify(next[key])) throw new Error("Configuration was concurrently modified");
        if (Object.hasOwn(previous, key)) restored[key] = previous[key];
        else delete restored[key];
      }
      write(latest, restored);
    };
  }
  async function execute(action: PackageAction, name: string, resolveRemote: () => Promise<RegistryPackage>, instanceId?: string) {
    if (!validPackageName(name)) throw new RegistryError(400, "Invalid package name");
    if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
    const configAction = isInstanceAction(action);
    const access = availability(configAction);
    if (!access.available) throw new RegistryError(409, access.reason!);
    host.busy = true;
    let lock: number | undefined;
    const lockPath = lockFile();
    try {
      try { lock = openSync(lockPath, "wx"); } catch { throw new RegistryError(409, "The project is locked by a package operation; if the process crashed, an administrator must remove .veloce-market.lock after confirming no package manager is running"); }
      const manifest = project()!;
      const loader = getLoader()!;
      const inspection = inspect();
      const current = inspection.state(name, undefined, configAction);
      if (!configAction && current.builtin) throw new RegistryError(409, "Built-in packages are updated with the application");
      if (action === "download" && current.installed) throw new RegistryError(409, "The package is already downloaded");
      if (!current.installed && (action === "enable" || action === "update" || action === "uninstall")) throw new RegistryError(409, "The package is not downloaded");
      if (!configAction && action !== "download") {
        if (!Object.hasOwn(declarations(manifest), name)) throw new RegistryError(409, "This package is a transitive dependency");
        if (!inside(path.join(root, "node_modules"), installed(name, root)!.file)) throw new RegistryError(409, "Linked packages outside this project cannot be changed");
      }
      const assertAvailableInstanceId = () => {
        const entry = loader.getPluginEntry(name);
        if (entry && entry.moduleName !== name) throw new RegistryError(409, "The package name is already used as another plugin instance's ID");
      };
      let version: string | undefined;
      if (action === "download" || action === "update") {
        if (action === "download" && !current.instances.length) assertAvailableInstanceId();
        const remote = await resolveRemote();
        const parsed = semver.parse(remote.version);
        const exact = parsed && parsed.version + (parsed.build.length ? "+" + parsed.build.join(".") : "");
        if (remote.name !== name || exact !== remote.version) throw new RegistryError(502, "Registry did not return an exact semantic version");
        version = remote.version;
        if (action === "update" && (!semver.valid(current.currentVersion) || !semver.gt(version, current.currentVersion!))) throw new RegistryError(409, "No newer version is available");
        const conflicts = inspection.updateConflicts(name, remote);
        if (conflicts.length) throw new RegistryError(409, "Incompatible dependencies: " + conflicts.join(", "));
      } else {
        // A registry plugin without the keyword can still be re-enabled or
        // uninstalled after its last configured instance has been deleted.
        if (!inspection.recognized(name) && (await resolveRemote()).name !== name) throw new RegistryError(409, "Unknown plugin package");
        if (action === "uninstall" && current.requiredBy.length) throw new RegistryError(409, "Package is required by: " + current.requiredBy.join(", "));
      }
      if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
      const changed = new Map<string, { before: unknown; existed: boolean; expected: unknown; existsAfter: boolean }>();
      const change = (key: string, value?: unknown) => {
        const prior = changed.get(key);
        changed.set(key, {
          before: prior ? prior.before : structuredClone(loader.config.plugins[key]),
          existed: prior ? prior.existed : Object.hasOwn(loader.config.plugins, key),
          expected: structuredClone(value), existsAfter: value !== undefined,
        });
        if (value === undefined) delete loader.config.plugins[key];
        else loader.config.plugins[key] = value;
      };
      let commandStarted = false;
      let undoSave: (() => void) | undefined;
      try {
        if (configAction) {
          await editInstance(loader, action, name, instanceId, change);
          if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
          save(loader, changed.keys(), action !== "delete" && current.instances.length > 0);
        } else {
          if (action === "uninstall" && current.instances.length) {
            for (const { id } of current.instances) change(loader.getPluginEntry(id)!.configKey);
            undoSave = save(loader, changed.keys(), false); // Prevent --auto-install from restoring it.
          }
          const pm = manager(root, manifest);
          commandStarted = true;
          await run(process.execPath, [pm.cli, ...pm.args(action, version ? name + "@" + version : name)], {
            cwd: root, shell: false, windowsHide: true, timeout: 300_000, maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
          });
          const after = installed(name, root);
          if (action === "uninstall" ? Boolean(after) : after?.manifest.version !== version) throw new Error("Package manager finished but the installed package does not match the requested state");
          const configured = configuredEntries(loader).some(entry => entry.moduleName === name);
          if (action === "uninstall" && configured) throw new Error("Plugin configuration changed concurrently during removal");
          if (action === "download" && !configured) {
            assertAvailableInstanceId();
            change("~" + name, { module: name, config: {} });
            save(loader, changed.keys(), false);
          }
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
        if (undoSave && restored) try { undoSave(); } catch { restored = false; }
        if (error instanceof RegistryError && restored && !commandStarted) throw error;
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
      if (lock !== undefined) { closeSync(lock); if (!host.recoveryRequired) unlinkSync(lockPath); }
      host.busy = false;
    }
  }
  return { availability, inspect, execute, dispose() { disposed = true; } };
}
