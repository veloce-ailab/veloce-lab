import { beginExtensionBatch, DashboardContext, endExtensionBatch } from "./extension"
import type { DashboardPlugin } from "./runtime"
export interface DashboardPluginAsset { id: string; url: string; mime?: string; plugin?: string; data?: Record<string, unknown> }
export interface DashboardManifestEntry { id: string; plugin?: string; data?: Record<string, unknown>; files: DashboardPluginAsset[] }
export interface DashboardManifest { revision?: string; entries?: DashboardManifestEntry[]; assets?: DashboardPluginAsset[]; i18n?: Record<string, Record<string, string>> }
/**
 * Some bundled dependencies are still CommonJS and call `require("react")`,
 * which the build rewrites to this panel's runtime URL. A module has no `require`
 * in the browser, so those calls land in a shim that can only work if one
 * exists — and the one thing they can name is the runtime every plugin shares.
 * Installing it before the first plugin loads keeps such dependencies working
 * without bundling a second copy of React into every plugin.
 */
let requireShim: Promise<void> | undefined
function installRequireShim() {
  const target = globalThis as { require?: (id: string) => unknown }
  // The URL is the host's, and it is built at run time on purpose: a literal
  // specifier is something the development server tries to resolve, and there is
  // no such file in the source tree — it only exists once the panel is built.
  const clientURL = "/dashboard-client.js"
  requireShim ??= import(/* @vite-ignore */ clientURL)
    .then((runtime) => {
      target.require ??= (id: string) => {
        if (id === clientURL) return runtime
        throw new Error(`require("${id}") is not available inside the dashboard panel`)
      }
    })
    // A server that has not built the client yet must not stop the plugins from
    // loading; only CommonJS dependencies that `require` the runtime notice.
    .catch(() => undefined)
  return requireShim
}

export class DashboardPluginLoader {
  private readonly contexts = new Map<string, DashboardContext[]>()
  private readonly styles = new Map<string, HTMLLinkElement[]>()
  private readonly signatures = new Map<string, string>()
  private syncQueue: Promise<void> = Promise.resolve()
  sync(input: DashboardManifest | DashboardPluginAsset[]): Promise<void> {
    const next = this.syncQueue.then(() => this.runSync(input))
    this.syncQueue = next.catch(() => undefined)
    return next
  }
  private async disposeEntry(id: string) {
    const existing = this.contexts.get(id) ?? []
    this.contexts.delete(id)
    for (const context of existing) {
      await context.dispose()
    }
    this.removeStyles(id)
  }
  private async runSync(input: DashboardManifest | DashboardPluginAsset[]) {
    const entries = Array.isArray(input) ? this.legacyEntries(input) : (input.entries?.length ? input.entries : this.legacyEntries(input.assets ?? []))
    if (entries.length > 0) await installRequireShim()
    beginExtensionBatch()
    try {
      const next = new Set(entries.map((entry) => entry.id))
      for (const id of [...this.contexts.keys()]) {
        if (next.has(id)) continue
        await this.disposeEntry(id)
      }
      for (const id of [...this.styles.keys()]) if (!next.has(id)) this.removeStyles(id)
      for (const id of [...this.signatures.keys()]) if (!next.has(id)) this.signatures.delete(id)

      const pending: Array<{
        entry: DashboardManifestEntry
        signature: string
        styles: DashboardPluginAsset[]
        scripts: DashboardPluginAsset[]
      }> = []
      for (const entry of entries) {
        const signature = JSON.stringify({ files: entry.files.map(({ id, url, mime }) => ({ id, url, mime })), data: entry.data })
        if (this.signatures.get(entry.id) === signature) continue
        pending.push({
          entry,
          signature,
          styles: entry.files.filter((file) => file.mime?.includes("css")),
          scripts: entry.files.filter((asset) => asset.mime?.includes("javascript") || !asset.mime),
        })
      }

      // Parallelize all network module imports first while preserving deterministic apply order
      const preloaded = await Promise.all(
        pending.map(async (item) => {
          const loaded = await Promise.allSettled(
            item.scripts.map(async (asset) => ({
              asset,
              module: (await import(/* @vite-ignore */ asset.url)) as { apply?: DashboardPlugin; default?: DashboardPlugin },
            })),
          )
          return { ...item, loaded }
        }),
      )

      for (const item of preloaded) {
        if (this.contexts.has(item.entry.id)) {
          await this.disposeEntry(item.entry.id)
        }
        try {
          for (const style of item.styles) this.loadStyle(item.entry.id, style)
          for (const settled of item.loaded) {
            if (settled.status === "rejected") throw settled.reason
            await this.applyLoadedScript(item.entry.id, settled.value.asset, settled.value.module)
          }
          this.signatures.set(item.entry.id, item.signature)
        } catch (error) {
          await this.disposeEntry(item.entry.id)
          console.error(`Failed to load dashboard plugin ${item.entry.plugin ?? item.entry.id}`, error)
        }
      }
    } finally {
      endExtensionBatch()
    }
  }
  private async applyLoadedScript(
    key: string,
    asset: DashboardPluginAsset,
    module: { apply?: DashboardPlugin; default?: DashboardPlugin },
  ) {
      // Koishi entries conventionally default-export the install function. Keep
      // the named `apply` form for existing extensions during the migration.
      const plugin = module.default ?? module.apply
      if (typeof plugin !== "function") throw new Error(`Dashboard plugin ${asset.plugin ?? asset.id} does not export a plugin function`)
      const context = new DashboardContext(undefined, asset.data)
      try {
        await context.plugin(plugin)
      } catch (error) {
        await context.dispose()
        throw error
      }
      this.contexts.set(key, [...(this.contexts.get(key) ?? []), context])
  }
  private loadStyle(key: string, asset: DashboardPluginAsset) {
    const link = document.createElement("link")
    link.rel = "stylesheet"
    link.href = asset.url
    link.dataset.dashboardPlugin = key
    document.head.appendChild(link)
    this.styles.set(key, [...(this.styles.get(key) ?? []), link])
  }
  private removeStyles(key: string) {
    for (const link of this.styles.get(key) ?? []) link.remove()
    this.styles.delete(key)
  }
  private legacyEntries(assets: DashboardPluginAsset[]): DashboardManifestEntry[] {
    const groups = new Map<string, DashboardPluginAsset[]>()
    for (const asset of assets) {
      const key = asset.plugin ?? asset.id
      groups.set(key, [...(groups.get(key) ?? []), asset])
    }
    return [...groups].map(([id, files]) => ({ id, plugin: files[0]?.plugin, data: files[0]?.data, files }))
  }
  async dispose() {
    for (const list of this.contexts.values()) {
      for (const context of list) await context.dispose()
    }
    this.contexts.clear()
    for (const links of this.styles.values()) for (const link of links) link.remove()
    this.styles.clear()
    this.signatures.clear()
  }
}
