import type { DashboardPaletteCommand } from "../runtime"

interface PaletteCommandStore {
  commands: Map<string, DashboardPaletteCommand>
  order: string[]
  listeners: Set<() => void>
  revision: number
}

const globalObject = globalThis as typeof globalThis & { __VELOCE_PALETTE_COMMANDS__?: PaletteCommandStore }
const store = globalObject.__VELOCE_PALETTE_COMMANDS__ ??= {
  commands: new Map(),
  order: [],
  listeners: new Set(),
  revision: 0,
}
const notify = () => {
  store.revision += 1
  store.listeners.forEach((listener) => listener())
}

export function registerPaletteCommand(command: DashboardPaletteCommand) {
  if (!command.id.trim()) throw new Error("Palette commands require an id")
  if (!command.path && !command.run) throw new Error("Palette commands require either a `path` or a `run` handler")
  const previous = store.commands.get(command.id)
  const existed = store.commands.has(command.id)
  store.commands.set(command.id, command)
  if (!existed) store.order.push(command.id)
  notify()
  return () => {
    if (store.commands.get(command.id) !== command) return
    if (previous) store.commands.set(command.id, previous)
    else {
      store.commands.delete(command.id)
      const idx = store.order.indexOf(command.id)
      if (idx >= 0) store.order.splice(idx, 1)
    }
    notify()
  }
}

export function paletteCommands(): DashboardPaletteCommand[] {
  return store.order
    .map((id) => store.commands.get(id))
    .filter((item): item is DashboardPaletteCommand => Boolean(item))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
}

export function paletteCommandsRevision(): number {
  return store.revision
}

export function subscribePaletteCommands(listener: () => void) {
  store.listeners.add(listener)
  return () => { store.listeners.delete(listener) }
}

export type { DashboardPaletteCommand, DashboardPaletteCommandContext } from "../runtime"
