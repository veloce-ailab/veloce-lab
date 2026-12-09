import { createElement, useSyncExternalStore, type ComponentType } from "react"
import { Navigate, Route, Routes } from "react-router-dom"
import { dashboardSlots, type DashboardSlotName } from "@/lib/slots"
import type { DashboardContext as DashboardContextType, DashboardPlugin, DashboardRoute, DashboardFrame, DashboardPage, DashboardNavItem, DashboardNavGroup, DashboardNavSection, DashboardComposerCommand, DashboardOperationRenderer, DashboardPaletteCommand } from "./runtime"
import { registerComposerCommand } from "./lib/composer-commands"
import { registerOperationRenderer } from "./lib/operation-renderers"
import { registerPaletteCommand } from "./lib/palette-commands"

export type { DashboardRoute, DashboardFrame, DashboardPage, DashboardNavItem, DashboardNavGroup, DashboardNavSection }
export interface DashboardExtensionApi { route(route: DashboardRoute): () => void; frame(frame: DashboardFrame): () => void; page(page: DashboardPage): () => void; nav(item: DashboardNavItem): () => void; slot(name: DashboardSlotName, component: ComponentType<Record<string, unknown>>, id: string, order?: number, scope?: string): () => void; composerCommand(command: DashboardComposerCommand): () => void; operationRenderer<TInput = unknown, TOutput = unknown>(renderer: DashboardOperationRenderer<TInput, TOutput>): () => void; paletteCommand(command: DashboardPaletteCommand): () => void }

interface DashboardExtensionStore {
  routes: DashboardRoute[]
  frames: DashboardFrame[]
  pages: DashboardPage[]
  navItems: DashboardNavItem[]
  listeners: Set<() => void>
  revision: number
}

const globalObject = globalThis as typeof globalThis & {
  __VELOCE_DASHBOARD_EXTENSION_STORE__?: DashboardExtensionStore
}
const store = globalObject.__VELOCE_DASHBOARD_EXTENSION_STORE__ ??= {
  routes: [],
  frames: [],
  pages: [],
  navItems: [],
  listeners: new Set<() => void>(),
  revision: 0,
}
store.frames ??= []
store.pages ??= []
store.revision ??= 0
let extensionBatchDepth = 0
let extensionBatchDirty = false
const notifyExtensions = () => {
  store.revision += 1
  if (extensionBatchDepth > 0) {
    extensionBatchDirty = true
    return
  }
  store.listeners.forEach((listener) => listener())
}
export function beginExtensionBatch() {
  extensionBatchDepth += 1
}
export function endExtensionBatch() {
  extensionBatchDepth = Math.max(0, extensionBatchDepth - 1)
  if (extensionBatchDepth === 0 && extensionBatchDirty) {
    extensionBatchDirty = false
    store.listeners.forEach((listener) => listener())
  }
}
export const dashboardExtension: DashboardExtensionApi = {
  route(route) { store.routes.push(route); notifyExtensions(); return () => { const i = store.routes.indexOf(route); if (i >= 0) store.routes.splice(i, 1); notifyExtensions() } },
  frame(frame) { store.frames.push(frame); notifyExtensions(); return () => { const i = store.frames.indexOf(frame); if (i >= 0) store.frames.splice(i, 1); notifyExtensions() } },
  page(page) {
    store.pages.push(page)
    const navItem = page.nav ? { ...page.nav, path: navPath(page.path) } : undefined
    if (navItem) store.navItems.push(navItem)
    notifyExtensions()
    return () => {
      const i = store.pages.indexOf(page); if (i >= 0) store.pages.splice(i, 1)
      if (navItem) { const ni = store.navItems.indexOf(navItem); if (ni >= 0) store.navItems.splice(ni, 1) }
      notifyExtensions()
    }
  },
  nav(item) { store.navItems.push(item); notifyExtensions(); return () => { const i = store.navItems.indexOf(item); if (i >= 0) store.navItems.splice(i, 1); notifyExtensions() } },
  slot(name, component, id, order = 0, scope) { return dashboardSlots.register({ id, slot: name, component, order, scope }) },
  composerCommand(command) { return registerComposerCommand(command) },
  operationRenderer(renderer) { return registerOperationRenderer(renderer) },
  paletteCommand(command) { return registerPaletteCommand(command) },
}
export class DashboardContext implements DashboardContextType {
  private readonly effects: Array<() => void | Promise<void>> = []
  private disposed = false
  constructor(private readonly api: DashboardExtensionApi = dashboardExtension, public readonly data: Record<string, unknown> = {}) {}
  route(route: DashboardRoute) { this.track(this.api.route(route)) }
  frame(frame: DashboardFrame) { this.track(this.api.frame(frame)) }
  page(page: DashboardPage) { this.track(this.api.page(page)) }
  nav(item: DashboardNavItem) { this.track(this.api.nav(item)) }
  slot(name: DashboardSlotName, component: ComponentType<Record<string, unknown>>, id: string, order = 0, scope?: string) { this.track(this.api.slot(name, component, id, order, scope)) }
  composerCommand(command: DashboardComposerCommand) { this.track(this.api.composerCommand(command)) }
  operationRenderer<TInput = unknown, TOutput = unknown>(renderer: DashboardOperationRenderer<TInput, TOutput>) {
    const dispose = this.api.operationRenderer(renderer)
    this.track(dispose)
    return dispose
  }
  paletteCommand(command: DashboardPaletteCommand) {
    const dispose = this.api.paletteCommand(command)
    this.track(dispose)
    return dispose
  }
  affect(effect: () => void | Promise<void>) { if (this.disposed) { void effect(); return } this.effects.push(effect) }
  async plugin(plugin: DashboardPlugin) { if (!this.disposed) await plugin(this) }
  async dispose() { if (this.disposed) return; this.disposed = true; for (const effect of this.effects.splice(0).reverse()) await effect() }
  private track(dispose: () => void) { this.affect(dispose) }
}
export function routes() { return [...store.routes] }
export function frames() { return [...store.frames] }
export function pages(frame?: string) { return store.pages.filter((page) => frame === undefined || page.frame === frame) }
export function nav(scope?: string) { return store.navItems.filter((item) => item.scope === scope).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) }
export function subscribeExtensions(listener: () => void) { store.listeners.add(listener); return () => { store.listeners.delete(listener) } }

/** Section id of a navigation item: `general` when the contribution did not name one. */
export function navGroupId(group: DashboardNavItem["group"]): string {
  if (!group) return "general"
  return typeof group === "string" ? group : group.id
}

/**
 * Navigation items of a scope grouped into sections, in first-appearance order.
 *
 * A contribution may declare its own section (`group: { id, labelKey, order }`)
 * or simply join one by id (`group: "chat"`). The first declaration wins, so the
 * package that owns a capability controls its own heading without any central
 * list being edited. Ordering is left to the frame: it receives the declared
 * `order` when there is one and applies its own default when there is not.
 */
export function navSections(scope?: string): DashboardNavSection[] {
  const sections = new Map<string, DashboardNavSection>()
  for (const item of nav(scope)) {
    const id = navGroupId(item.group)
    let section = sections.get(id)
    if (!section) {
      section = { id, items: [] }
      sections.set(id, section)
    }
    if (typeof item.group === "object" && section.label === undefined && section.labelKey === undefined) {
      section.label = item.group.label
      section.labelKey = item.group.labelKey
      if (typeof item.group.order === "number") section.order = item.group.order
    }
    section.items.push(item)
  }
  return [...sections.values()]
}

/** True when `pathname` is `target` itself or a nested path below it. */
export function pathMatches(target: string, pathname: string) {
  const base = target.replace(/\/$/, "")
  return pathname === base || pathname.startsWith(`${base}/`)
}

/**
 * True when a registered path pattern matches a pathname, using the same shape
 * the frame outlet hands to the router: `:name` matches one segment and `*`
 * matches the rest, including nothing at all.
 */
function patternMatches(pattern: string, pathname: string): boolean {
  const patternParts = pattern.replace(/\/$/, "").split("/")
  const pathParts = pathname.replace(/\/$/, "").split("/")
  for (let index = 0; index < patternParts.length; index += 1) {
    const part = patternParts[index]
    if (part === "*") return true
    if (index >= pathParts.length) return false
    if (part.startsWith(":")) continue
    if (part !== pathParts[index]) return false
  }
  return pathParts.length === patternParts.length
}

function bestPathMatch<T extends { path: string }>(items: T[], pathname: string): T | undefined {
  const normalized = pathname.replace(/\/$/, "")
  const exact = items.find((item) => item.path.replace(/\/$/, "") === normalized)
  if (exact) return exact
  // Patterns (`/chat/session/:id`, `/chat/agent-groups/*`) win over plain
  // prefixes so a nested page keeps its own layout hint and title.
  const patterned = items
    .filter((item) => item.path.includes(":") || item.path.includes("*"))
    .filter((item) => patternMatches(item.path, pathname))
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (patterned) return patterned
  return items
    .filter((item) => pathMatches(item.path, pathname))
    .sort((a, b) => b.path.length - a.path.length)[0]
}

/** Longest navigation item matching a pathname inside one scope. */
export function navItemForPath(scope: string | undefined, pathname: string): DashboardNavItem | undefined {
  return bestPathMatch(nav(scope), pathname)
}

/** Longest frame page matching a pathname, used for per-page layout hints. */
export function pageForPath(frame: string, pathname: string): DashboardPage | undefined {
  return bestPathMatch(pages(frame), pathname)
}

/** Landing path of a frame: the page marked `home`, otherwise the first registered page. */
export function frameHome(frame: string): string | undefined {
  const registered = pages(frame)
  return (registered.find((page) => page.home) ?? registered[0])?.path
}
export function defineExtension(setup: (api: DashboardExtensionApi) => void) { return setup }

export function DashboardFrameOutlet({ frame, fallback }: { frame: string; fallback?: string }) {
  useSyncExternalStore(subscribeExtensions, () => store.revision, () => store.revision)
  const owner = [...store.frames].reverse().find((item) => item.id === frame)
  const basePath = owner?.path.replace(/\/$/, "") ?? ""
  const registeredPages = pages(frame)
  return (
    <Routes>
      {registeredPages.map((page) => {
        const Component = page.component
        const path = relativePath(page.path, basePath)
        return <Route key={`${frame}:${page.path}`} path={path} element={createElement(Component)} />
      })}
      {fallback ? <Route path="*" element={<Navigate to={fallback} replace />} /> : null}
    </Routes>
  )
}

function relativePath(path: string, basePath: string) {
  if (path === basePath) return ""
  if (basePath && path.startsWith(`${basePath}/`)) return path.slice(basePath.length + 1)
  return path.replace(/^\//, "")
}

/**
 * Link target of a navigation item contributed by a page.
 *
 * A page registers a router pattern (`/chat/agent-groups/*`, `/chat/agents/:id`)
 * and a pattern is matched, not visited: linking to it verbatim puts a literal
 * `*` or `:id` in the address bar, and the page's own nested routes then read it
 * as a real id. The studio page opened as `/chat/agent-groups/` + `*` +
 * `/operations` for exactly that reason. Navigation points at the pattern's
 * static prefix instead, where the page's index route lives.
 */
function navPath(path: string): string {
  const parts = path.replace(/\/$/, "").split("/")
  while (parts.length > 1) {
    const last = parts[parts.length - 1]
    if (last !== "*" && !last.startsWith(":")) break
    parts.pop()
  }
  return parts.join("/") || "/"
}
