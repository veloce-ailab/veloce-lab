import type { DashboardOperationRenderer, DashboardOperationSnapshot } from "../runtime"

interface OperationRendererStore {
  renderers: Map<string, DashboardOperationRenderer>
  order: string[]
  listeners: Set<() => void>
  revision: number
}

const globalObject = globalThis as typeof globalThis & { __VELOCE_OPERATION_RENDERERS__?: OperationRendererStore }
const store = globalObject.__VELOCE_OPERATION_RENDERERS__ ??= {
  renderers: new Map(),
  order: [],
  listeners: new Set(),
  revision: 0,
}
const notify = () => {
  store.revision += 1
  store.listeners.forEach((listener) => listener())
}

export function registerOperationRenderer<TInput = unknown, TOutput = unknown>(
  renderer: DashboardOperationRenderer<TInput, TOutput>,
) {
  if (!renderer.id.trim()) throw new Error("Operation renderers require an id")
  const previous = store.renderers.get(renderer.id)
  const existed = store.renderers.has(renderer.id)
  store.renderers.set(renderer.id, renderer as DashboardOperationRenderer)
  if (!existed) store.order.push(renderer.id)
  notify()
  return () => {
    if (store.renderers.get(renderer.id) !== (renderer as DashboardOperationRenderer)) return
    if (previous) store.renderers.set(renderer.id, previous)
    else {
      store.renderers.delete(renderer.id)
      const idx = store.order.indexOf(renderer.id)
      if (idx >= 0) store.order.splice(idx, 1)
    }
    notify()
  }
}

export function operationRenderers(): DashboardOperationRenderer[] {
  return store.order
    .map((id) => store.renderers.get(id))
    .filter((item): item is DashboardOperationRenderer => Boolean(item))
}

export function operationRenderersRevision(): number {
  return store.revision
}

function matchesRenderer(renderer: DashboardOperationRenderer, operation: DashboardOperationSnapshot): boolean {
  if (typeof renderer.match === "string") return operation.type === renderer.match
  if (renderer.match instanceof RegExp) return renderer.match.test(operation.type)
  return renderer.match(operation)
}

export function resolveOperationRenderer(operation: DashboardOperationSnapshot): DashboardOperationRenderer | undefined {
  let best: DashboardOperationRenderer | undefined
  let bestPriority = -Infinity
  for (const renderer of operationRenderers()) {
    if (!matchesRenderer(renderer, operation)) continue
    const priority = renderer.priority ?? 0
    // `>=` ensures later registrations override earlier ones of equal priority.
    if (priority >= bestPriority) {
      best = renderer
      bestPriority = priority
    }
  }
  return best
}

export function subscribeOperationRenderers(listener: () => void) {
  store.listeners.add(listener)
  return () => { store.listeners.delete(listener) }
}

export type { DashboardOperationDetailProps, DashboardOperationRenderer, DashboardOperationSnapshot } from "../runtime"
