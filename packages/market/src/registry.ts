import { categories, type LocalizedText, type RegistryIndex, type RegistryPackage } from "./types.js";

export interface MarketConfig {
  registryBaseUrl: string;
  requestTimeoutMs: number;
  maxResponseBytes: number;
}

export class RegistryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function validPackageName(name: string): boolean {
  return name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name);
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
function localized(value: unknown): LocalizedText {
  if (!record(value)) return {};
  return Object.fromEntries(["zh", "en", "ja"].flatMap((language) => typeof value[language] === "string" ? [[language, value[language]]] : []));
}

export function parsePackage(value: unknown): RegistryPackage {
  if (!record(value) || typeof value.name !== "string" || !validPackageName(value.name) || typeof value.version !== "string" || !value.version) {
    throw new RegistryError(502, "Registry returned invalid package metadata");
  }
  const result: RegistryPackage = {
    name: value.name,
    version: value.version,
    title: localized(value.title),
    description: localized(value.description),
    category: categories.includes(value.category as RegistryPackage["category"]) ? value.category as RegistryPackage["category"] : "other",
    official: value.official === true,
    verified: value.verified === true,
    keywords: strings(value.keywords),
  };
  if (Array.isArray(value.tags)) result.tags = strings(value.tags);
  for (const key of ["icon", "author", "license", "homepage", "repository", "npmUrl", "publishedAt"] as const) {
    if (typeof value[key] === "string") result[key] = value[key];
  }
  if (typeof value.downloadsMonthly === "number" && Number.isFinite(value.downloadsMonthly) && value.downloadsMonthly >= 0) result.downloadsMonthly = value.downloadsMonthly;
  if (record(value.peerDependencies)) result.peerDependencies = Object.fromEntries(Object.entries(value.peerDependencies).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  if (Array.isArray(value.depend)) result.depend = strings(value.depend);
  return result;
}

export function createRegistryClient(config: MarketConfig) {
  const base = new URL(config.registryBaseUrl);
  if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Market registry must be an HTTP(S) base URL without credentials, query or fragment");
  const baseUrl = base.href.replace(/\/+$/, "");
  const timeout = Math.min(60_000, Math.max(1_000, Number(config.requestTimeoutMs) || 12_000));
  const maxBytes = Math.min(20 * 1024 * 1024, Math.max(1024, Number(config.maxResponseBytes) || 2 * 1024 * 1024));
  const active = new Set<AbortController>();
  let disposed = false;

  async function request(path: string): Promise<unknown> {
    if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
    const controller = new AbortController();
    active.add(controller);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new RegistryError(response.status === 404 ? 404 : 502, response.status === 404 ? "Package not found" : "Registry is temporarily unavailable");
      }
      if (Number(response.headers.get("content-length")) > maxBytes) {
        await response.body?.cancel();
        throw new RegistryError(502, "Registry response is too large");
      }
      if (!response.body) throw new RegistryError(502, "Registry returned an empty response");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) {
            await reader.cancel();
            throw new RegistryError(502, "Registry response is too large");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (disposed) throw new RegistryError(503, "Plugin market is unavailable");
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw new RegistryError(disposed ? 503 : 502, disposed ? "Plugin market is unavailable" : "Registry request failed");
    } finally {
      active.delete(controller);
    }
  }

  return {
    async list(): Promise<RegistryIndex> {
      const value = await request("/index.json");
      if (!record(value) || value.version !== 1 || !Array.isArray(value.packages) || typeof value.updatedAt !== "string") throw new RegistryError(502, "Registry returned an invalid index");
      const packages = value.packages.map(parsePackage);
      return { version: 1, registry: baseUrl, updatedAt: value.updatedAt, count: packages.length, packages };
    },
    async detail(name: string): Promise<RegistryPackage> {
      if (!validPackageName(name)) throw new RegistryError(400, "Invalid package name");
      const result = parsePackage(await request(`/v1/packages/${encodeURIComponent(name)}`));
      if (result.name !== name) throw new RegistryError(502, "Registry returned a different package");
      return result;
    },
    dispose() {
      disposed = true;
      for (const controller of active) controller.abort();
      active.clear();
    },
  };
}
