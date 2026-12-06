import { RegistryError, validPackageName } from "./registry.js";
import type { InstanceAction } from "./types.js";

type PluginMeta = { depend?: string[]; provide?: string[] };
type Entry = { id: string; configKey: string; moduleName: string; enabled: boolean };

export interface MarketLoader {
  configPath?: string;
  overridePath?: string;
  baseConfig?: { plugins?: Record<string, unknown> };
  config: { plugins: Record<string, unknown> };
  plugins: Record<string, PluginMeta>;
  pluginStatus: Record<string, string>;
  core: { components: Record<string, unknown>; services: Record<string, unknown> };
  getContext(id: string): { components: string[]; services: string[] };
  getPluginEntry(id: string): Entry | undefined;
  loadModule(id: string): Promise<PluginMeta>;
}

export function configuredEntries(loader?: MarketLoader): Entry[] {
  return Object.keys(loader?.config?.plugins ?? {})
    .map(key => loader!.getPluginEntry(key.replace(/^~/, "")))
    .filter(entry => entry && validPackageName(entry.moduleName));
}

export function missingServices(loader: MarketLoader, required: string[] = []) {
  return required.filter(service => !loader.core.components[service] && !loader.core.services[service]);
}

// A required service survives a restart if another running instance provides it.
// Only consider required services here; optional integrations may disappear.
export function runtimeDependencies(loader: MarketLoader | undefined) {
  const providers = new Map<string, Set<string>>();
  const active = Object.entries(loader?.plugins ?? {}).filter(([id]) => loader!.pluginStatus[id] === "enabled");
  for (const [id, plugin] of active) {
    const context = loader!.getContext(id);
    for (const service of [...plugin.provide ?? [], ...context.components, ...context.services]) {
      if (!providers.has(service)) providers.set(service, new Set());
      providers.get(service)!.add(id);
    }
  }
  return (removing: string[]) => {
    if (!removing.length) return [];
    const lost = (service: string) => providers.has(service) && [...providers.get(service)!].every(id => removing.includes(id));
    return active.filter(([id, plugin]) => !removing.includes(id) && plugin.depend?.some(lost)).map(([id]) => id);
  };
}

export async function editInstance(
  loader: MarketLoader, action: InstanceAction, name: string, instanceId: string | undefined,
  change: (key: string, value?: unknown) => void,
) {
  const entries = configuredEntries(loader).filter(entry => entry.moduleName === name);
  if (instanceId === undefined && entries.length > 1) throw new RegistryError(400, "Choose a plugin instance");
  const entry = instanceId === undefined ? entries[0] : entries.find(entry => entry.id === instanceId);
  if (!entry && (action !== "enable" || instanceId !== undefined || entries.length)) throw new RegistryError(404, "Plugin instance not found");
  if (action === "enable" && entry?.enabled) throw new RegistryError(409, "Plugin instance is already enabled");
  if (action === "disable" && !entry.enabled) throw new RegistryError(409, "Plugin instance is already disabled");

  const id = entry?.id ?? name;
  if (action === "enable") {
    // The loader resolves class/factory plugins against this instance's config.
    // A new instance must be visible to loadModule, but is not persisted until validated.
    if (!entry) {
      if (Object.hasOwn(loader.config.plugins, id) || Object.hasOwn(loader.config.plugins, `~${id}`)) throw new RegistryError(409, "The instance ID belongs to another plugin");
      change(`~${id}`, { module: name, config: {} });
    }
    const key = entry?.configKey ?? `~${id}`;
    const original = loader.config.plugins[key];
    let meta: PluginMeta;
    try { meta = await loader.loadModule(id); }
    catch { throw new RegistryError(409, "Could not load the installed plugin to check its required services"); }
    if (loader.config.plugins[key] !== original || Object.hasOwn(loader.config.plugins, id)) throw new RegistryError(409, "Plugin configuration changed during activation");
    const missing = missingServices(loader, meta.depend);
    if (missing.length) throw new RegistryError(409, `Missing required services: ${missing.join(", ")}`);
    change(id, original);
    change(key);
  } else {
    const dependents = runtimeDependencies(loader)([id]);
    if (dependents.length) throw new RegistryError(409, `Plugin instance is required by: ${dependents.join(", ")}`);
    if (action === "disable") change(`~${id}`, loader.config.plugins[entry.configKey]);
    change(entry.configKey);
  }
}
