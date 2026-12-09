import { createEmptyLayout, createGroupWithTabs } from "./reducer.ts"
import { listGroups, normalizeNode } from "./tree.ts"
import type { EditorGroupNode, EditorTab, SplitNode, WorkbenchEditorLayout } from "./types.ts"

export const EDITOR_LAYOUT_KEY = "veloce-framework-editor-layout-v2"
const LEGACY_TABS_KEY = "veloce-framework-editor-tabs"
const LEGACY_ACTIVE_TAB_KEY = "veloce-framework-active-tab"

function sanitizeTab(raw: unknown): EditorTab | null {
  if (!raw || typeof raw !== "object") return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : ""
  const path = typeof item.path === "string" && item.path.trim() ? item.path.trim() : ""
  if (!id || !path) return null
  const rawKind = item.kind === "chat" ? "home" : item.kind
  const kind = rawKind === "home" || rawKind === "settings" || rawKind === "page" ? rawKind : "page"
  const title = typeof item.title === "string" && item.title.trim() ? item.title : path
  const resourceKey = typeof item.resourceKey === "string" && item.resourceKey.trim() ? item.resourceKey : id
  return {
    id,
    resourceKey,
    kind,
    path,
    title,
    ...(item.pinned ? { pinned: true } : {}),
    ...(item.preview ? { preview: true } : {}),
  }
}

function sanitizeNode(raw: unknown): SplitNode | null {
  if (!raw || typeof raw !== "object") return null
  const node = raw as Record<string, unknown>
  if (node.type === "group" && typeof node.id === "string" && Array.isArray(node.tabs)) {
    const tabs = node.tabs.map(sanitizeTab).filter((t): t is EditorTab => Boolean(t))
    if (tabs.length === 0) return null
    const activeTabId =
      typeof node.activeTabId === "string" && tabs.some((t) => t.id === node.activeTabId)
        ? node.activeTabId
        : tabs[0].id
    const mru = Array.isArray(node.mru)
      ? node.mru.filter((id): id is string => typeof id === "string" && tabs.some((t) => t.id === id))
      : [activeTabId]
    const group: EditorGroupNode = {
      id: node.id,
      type: "group",
      tabs,
      activeTabId,
      mru: mru.length > 0 ? mru : [activeTabId],
      ...(node.locked ? { locked: true } : {}),
    }
    return group
  }
  if (
    node.type === "branch" &&
    typeof node.id === "string" &&
    (node.direction === "horizontal" || node.direction === "vertical") &&
    Array.isArray(node.children)
  ) {
    const children = node.children.map(sanitizeNode).filter((c): c is SplitNode => Boolean(c))
    if (children.length === 0) return null
    const sizes = Array.isArray(node.sizes) ? node.sizes.map((n) => Number(n)) : []
    return {
      id: node.id,
      type: "branch",
      direction: node.direction,
      sizes,
      children,
    }
  }
  return null
}

/** Reads v2 layout from localStorage, falling back to legacy v1 sessionStorage tabs. */
export function readStoredEditorLayout(): WorkbenchEditorLayout | null {
  try {
    const raw = window.localStorage.getItem(EDITOR_LAYOUT_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && parsed.version === 2) {
        const root = normalizeNode(sanitizeNode(parsed.root))
        const groups = listGroups(root)
        const activeGroupId =
          typeof parsed.activeGroupId === "string" && groups.some((g) => g.id === parsed.activeGroupId)
            ? parsed.activeGroupId
            : (groups[0]?.id ?? "")
        return {
          version: 2,
          root,
          activeGroupId,
          recentlyClosed: [],
        }
      }
    }
  } catch {
    // ignore malformed v2 payload
  }

  // Migrate legacy sessionStorage flat tab list
  try {
    const legacyRaw = window.sessionStorage.getItem(LEGACY_TABS_KEY)
    if (!legacyRaw) return null
    const parsed = JSON.parse(legacyRaw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const tabs = parsed.map(sanitizeTab).filter((t): t is EditorTab => Boolean(t))
    if (tabs.length === 0) return null
    const savedActive = window.sessionStorage.getItem(LEGACY_ACTIVE_TAB_KEY) || ""
    const group = createGroupWithTabs(tabs, savedActive)
    return {
      version: 2,
      root: group,
      activeGroupId: group.id,
      recentlyClosed: [],
    }
  } catch {
    return null
  }
}

export function writeStoredEditorLayout(layout: WorkbenchEditorLayout): void {
  try {
    window.localStorage.setItem(
      EDITOR_LAYOUT_KEY,
      JSON.stringify({
        version: 2,
        root: layout.root,
        activeGroupId: layout.activeGroupId,
      }),
    )
  } catch {
    // ignore quota errors
  }
}

export function createInitialLayoutForSingleTab(tab: EditorTab): WorkbenchEditorLayout {
  const group = createGroupWithTabs([tab], tab.id)
  return {
    version: 2,
    root: group,
    activeGroupId: group.id,
    recentlyClosed: [],
  }
}

export { createEmptyLayout }
