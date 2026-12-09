import {
  createNodeId,
  equalizeBranchSizes,
  findGroup,
  findTabByResourceKey,
  findTabLocation,
  insertSplitGroup,
  listGroups,
  mapGroups,
  normalizeNode,
  updateBranchSizes,
} from "./tree.ts"
import type {
  ClosedTabRecord,
  DropZone,
  EditorGroupNode,
  EditorLayoutAction,
  EditorTab,
  EditorTabKind,
  OpenTabOptions,
  WorkbenchEditorLayout,
} from "./types.ts"

const MAX_RECENTLY_CLOSED = 30

export function createEmptyLayout(): WorkbenchEditorLayout {
  return {
    version: 2,
    root: null,
    activeGroupId: "",
    recentlyClosed: [],
  }
}

export function createGroupWithTabs(tabs: EditorTab[], activeTabId?: string): EditorGroupNode {
  const active = activeTabId && tabs.some((t) => t.id === activeTabId) ? activeTabId : (tabs[0]?.id ?? "")
  return {
    id: createNodeId("grp"),
    type: "group",
    tabs,
    activeTabId: active,
    mru: active ? [active, ...tabs.map((t) => t.id).filter((id) => id !== active)] : [],
  }
}

/** Keeps pinned tabs grouped at the front of the tab strip. */
function orderPinnedFirst(tabs: EditorTab[]): EditorTab[] {
  const pinned = tabs.filter((t) => t.pinned)
  const unpinned = tabs.filter((t) => !t.pinned)
  return [...pinned, ...unpinned]
}

function pushMru(mru: string[], tabId: string, validIds: Set<string>): string[] {
  return [tabId, ...mru.filter((id) => id !== tabId && validIds.has(id))]
}

function nextActiveAfterClose(group: EditorGroupNode, closingIds: Set<string>): string {
  const remaining = group.tabs.filter((t) => !closingIds.has(t.id))
  if (remaining.length === 0) return ""
  const remainingIds = new Set(remaining.map((t) => t.id))
  const mruHit = group.mru.find((id) => remainingIds.has(id))
  if (mruHit) return mruHit
  const closingIndex = group.tabs.findIndex((t) => closingIds.has(t.id))
  return remaining[closingIndex]?.id ?? remaining[closingIndex - 1]?.id ?? remaining[0].id
}

export function classifyTabFromOptions(options: OpenTabOptions): {
  kind: EditorTabKind
  resourceKey: string
  tabId: string
  title: string
} {
  const path = options.path
  const cleanPath = path.split("?")[0]
  const homePath = options.homePath || ""
  const isSettings = options.kind === "settings" || (cleanPath.startsWith("/settings") && options.hasSettings !== false)
  const isHomePath = !isSettings && Boolean(homePath) && (cleanPath === homePath || cleanPath.startsWith(`${homePath}/session/`))
  const isNewSession = isHomePath && path.includes("new_session=1")

  const kind: EditorTabKind = options.kind ?? (isSettings ? "settings" : isHomePath ? "home" : "page")
  const resourceKey = options.resourceKey
    ?? (isNewSession
      ? `home:new:${createNodeId("tab")}`
      : isSettings
        ? (cleanPath === "/settings" ? "settings" : `settings:${path}`)
        : isHomePath
          ? (cleanPath.startsWith(`${homePath}/session/`) ? `chat:${cleanPath}` : "home")
          : `page:${path}`)

  const tabId = options.tabId ?? (options.forceNew ? createNodeId("tab") : resourceKey)
  const title = options.title || options.defaultTitle || (isSettings ? "Settings" : isHomePath ? "New" : cleanPath)
  return { kind, resourceKey, tabId, title }
}

function resolveTargetGroupId(
  state: WorkbenchEditorLayout,
  preferred?: "active" | "beside" | string,
): string | undefined {
  const groups = listGroups(state.root)
  if (groups.length === 0) return undefined
  if (preferred && preferred !== "active" && preferred !== "beside") {
    const exact = groups.find((g) => g.id === preferred)
    if (exact) return exact.id
  }
  const active = groups.find((g) => g.id === state.activeGroupId) ?? groups[0]
  if (preferred === "beside") {
    const other = groups.find((g) => g.id !== active.id && !g.locked) ?? groups.find((g) => g.id !== active.id)
    return other?.id
  }
  if (active.locked) {
    const unlocked = groups.find((g) => !g.locked)
    if (unlocked) return unlocked.id
  }
  return active.id
}

function insertTabIntoGroup(
  group: EditorGroupNode,
  tab: EditorTab,
  insertIndex?: number,
): EditorGroupNode {
  let nextTabs = [...group.tabs]

  // Reuse existing preview slot in this group when opening a new preview tab.
  if (tab.preview && insertIndex === undefined) {
    const previewIdx = nextTabs.findIndex((t) => t.preview && !t.pinned && !t.dirty)
    if (previewIdx >= 0) {
      nextTabs[previewIdx] = tab
      nextTabs = orderPinnedFirst(nextTabs)
      const valid = new Set(nextTabs.map((t) => t.id))
      return {
        ...group,
        tabs: nextTabs,
        activeTabId: tab.id,
        mru: pushMru(group.mru, tab.id, valid),
      }
    }
  }

  if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= nextTabs.length) {
    nextTabs.splice(insertIndex, 0, tab)
  } else {
    const activeIdx = nextTabs.findIndex((t) => t.id === group.activeTabId)
    if (activeIdx >= 0) {
      nextTabs.splice(activeIdx + 1, 0, tab)
    } else {
      nextTabs.push(tab)
    }
  }
  nextTabs = orderPinnedFirst(nextTabs)
  const valid = new Set(nextTabs.map((t) => t.id))
  return {
    ...group,
    tabs: nextTabs,
    activeTabId: tab.id,
    mru: pushMru(group.mru, tab.id, valid),
  }
}

function finalizeLayout(
  state: WorkbenchEditorLayout,
  nextRoot: WorkbenchEditorLayout["root"],
  preferredActiveGroupId?: string,
  recentlyClosed: ClosedTabRecord[] = state.recentlyClosed,
  clearMaximized = false,
): WorkbenchEditorLayout {
  const normalized = normalizeNode(nextRoot)
  const groups = listGroups(normalized)
  if (groups.length === 0) {
    return {
      version: 2,
      root: null,
      activeGroupId: "",
      maximizedGroupId: undefined,
      recentlyClosed: recentlyClosed.slice(0, MAX_RECENTLY_CLOSED),
    }
  }
  const activeGroupId =
    (preferredActiveGroupId && groups.some((g) => g.id === preferredActiveGroupId) && preferredActiveGroupId) ||
    (state.activeGroupId && groups.some((g) => g.id === state.activeGroupId) && state.activeGroupId) ||
    groups[0].id
  const maximizedGroupId =
    !clearMaximized && state.maximizedGroupId && groups.some((g) => g.id === state.maximizedGroupId) && groups.length > 1
      ? state.maximizedGroupId
      : undefined
  return {
    version: 2,
    root: normalized,
    activeGroupId,
    maximizedGroupId,
    recentlyClosed: recentlyClosed.slice(0, MAX_RECENTLY_CLOSED),
  }
}

function splitDirectionToZone(dir: "right" | "down" | "left" | "up"): Exclude<DropZone, "center"> {
  if (dir === "right") return "right"
  if (dir === "left") return "left"
  if (dir === "up") return "top"
  return "bottom"
}

export function editorLayoutReducer(
  state: WorkbenchEditorLayout,
  action: EditorLayoutAction,
): WorkbenchEditorLayout {
  switch (action.type) {
    case "REPLACE_LAYOUT":
      return finalizeLayout(action.layout, action.layout.root, action.layout.activeGroupId, action.layout.recentlyClosed)

    case "OPEN_TAB": {
      const opts = action.options
      const { kind, resourceKey, tabId, title } = classifyTabFromOptions(opts)
      const isSingletonHome = kind === "home" && !opts.path.includes("new_session=1")

      // Explicit split requested
      if (opts.splitDirection) {
        const baseGroupId = resolveTargetGroupId(state, opts.targetGroup)
        const newTab: EditorTab = {
          id: createNodeId("tab"),
          resourceKey,
          kind,
          path: opts.path,
          title,
          pinned: opts.pinned,
          preview: opts.preview,
        }
        const newGroup = createGroupWithTabs([newTab], newTab.id)
        const nextRoot = baseGroupId
          ? insertSplitGroup(state.root, baseGroupId, newGroup, splitDirectionToZone(opts.splitDirection))
          : newGroup
        return finalizeLayout(state, nextRoot, newGroup.id, state.recentlyClosed, true)
      }

      // Deduplicate unless forceNew
      if (!opts.forceNew) {
        const preferredGroupId = resolveTargetGroupId(state, opts.targetGroup)
        const existing = findTabByResourceKey(state.root, resourceKey, preferredGroupId)
        if (existing && (opts.targetGroup !== "beside" || existing.group.id === preferredGroupId || isSingletonHome)) {
          const nextRoot = mapGroups(state.root, (group) => {
            if (group.id !== existing.group.id) return group
            const nextTabs = group.tabs.map((t) =>
              t.id === existing.tab.id
                ? {
                    ...t,
                    path: opts.path,
                    title: opts.title || t.title,
                    // Opening a preview tab again as non-preview promotes it
                    preview: opts.preview === false ? false : t.preview,
                    pinned: opts.pinned !== undefined ? opts.pinned : t.pinned,
                  }
                : t,
            )
            const ordered = orderPinnedFirst(nextTabs)
            const valid = new Set(ordered.map((t) => t.id))
            return {
              ...group,
              tabs: ordered,
              activeTabId: existing.tab.id,
              mru: pushMru(group.mru, existing.tab.id, valid),
            }
          })
          return finalizeLayout(state, nextRoot, existing.group.id)
        }
      }

      const newTab: EditorTab = {
        id: findTabLocation(state.root, tabId) ? createNodeId("tab") : tabId,
        resourceKey,
        kind,
        path: opts.path,
        title,
        pinned: opts.pinned,
        preview: opts.preview,
      }

      if (opts.targetGroup === "beside") {
        const besideGroupId = resolveTargetGroupId(state, "beside")
        if (besideGroupId) {
          const nextRoot = mapGroups(state.root, (group) =>
            group.id === besideGroupId ? insertTabIntoGroup(group, newTab) : group,
          )
          return finalizeLayout(state, nextRoot, besideGroupId)
        }
        const activeId = resolveTargetGroupId(state, "active")
        const newGroup = createGroupWithTabs([newTab], newTab.id)
        const nextRoot = activeId ? insertSplitGroup(state.root, activeId, newGroup, "right") : newGroup
        return finalizeLayout(state, nextRoot, newGroup.id)
      }

      const targetGroupId = resolveTargetGroupId(state, opts.targetGroup)
      if (!targetGroupId || !state.root) {
        const newGroup = createGroupWithTabs([newTab], newTab.id)
        return finalizeLayout(state, newGroup, newGroup.id)
      }
      const nextRoot = mapGroups(state.root, (group) =>
        group.id === targetGroupId ? insertTabIntoGroup(group, newTab) : group,
      )
      return finalizeLayout(state, nextRoot, targetGroupId)
    }

    case "SELECT_TAB": {
      const nextRoot = mapGroups(state.root, (group) => {
        if (group.id !== action.groupId) return group
        if (!group.tabs.some((t) => t.id === action.tabId)) return group
        const valid = new Set(group.tabs.map((t) => t.id))
        return {
          ...group,
          activeTabId: action.tabId,
          mru: pushMru(group.mru, action.tabId, valid),
        }
      })
      return finalizeLayout(state, nextRoot, action.groupId)
    }

    case "FOCUS_GROUP": {
      if (!findGroup(state.root, action.groupId)) return state
      return { ...state, activeGroupId: action.groupId }
    }

    case "FOCUS_GROUP_INDEX": {
      const groups = listGroups(state.root)
      const target = groups[action.index]
      if (!target) return state
      return { ...state, activeGroupId: target.id }
    }

    case "CYCLE_MRU": {
      const targetGroup = findGroup(state.root, action.groupId || state.activeGroupId)
      if (!targetGroup || targetGroup.tabs.length <= 1) return state
      const order = targetGroup.mru.filter((id) => targetGroup.tabs.some((t) => t.id === id))
      for (const tab of targetGroup.tabs) {
        if (!order.includes(tab.id)) order.push(tab.id)
      }
      const currentIdx = Math.max(0, order.indexOf(targetGroup.activeTabId))
      const nextIdx = action.reverse
        ? (currentIdx - 1 + order.length) % order.length
        : (currentIdx + 1) % order.length
      const nextTabId = order[nextIdx]
      const nextRoot = mapGroups(state.root, (group) =>
        group.id === targetGroup.id
          ? {
              ...group,
              activeTabId: nextTabId,
              mru: pushMru(group.mru, nextTabId, new Set(group.tabs.map((t) => t.id))),
            }
          : group,
      )
      return finalizeLayout(state, nextRoot, targetGroup.id)
    }

    case "CLOSE_TAB": {
      const group = findGroup(state.root, action.groupId)
      if (!group) return state
      const idx = group.tabs.findIndex((t) => t.id === action.tabId)
      if (idx < 0) return state
      const closedTab = group.tabs[idx]
      const closingSet = new Set([action.tabId])
      const nextActive = group.activeTabId === action.tabId ? nextActiveAfterClose(group, closingSet) : group.activeTabId
      const nextRoot = mapGroups(state.root, (g) => {
        if (g.id !== action.groupId) return g
        const nextTabs = g.tabs.filter((t) => t.id !== action.tabId)
        return {
          ...g,
          tabs: nextTabs,
          activeTabId: nextActive,
          mru: g.mru.filter((id) => id !== action.tabId),
        }
      })
      const nextHistory: ClosedTabRecord[] = [
        { tab: { ...closedTab, dirty: false }, groupId: action.groupId, index: idx },
        ...state.recentlyClosed,
      ]
      return finalizeLayout(state, nextRoot, action.groupId, nextHistory)
    }

    case "CLOSE_TAB_BY_ID": {
      const loc = findTabLocation(state.root, action.tabId)
      if (!loc) return state
      const closingSet = new Set([action.tabId])
      const nextActive = loc.group.activeTabId === action.tabId ? nextActiveAfterClose(loc.group, closingSet) : loc.group.activeTabId
      const nextRoot = mapGroups(state.root, (g) => {
        if (g.id !== loc.group.id) return g
        return {
          ...g,
          tabs: g.tabs.filter((t) => t.id !== action.tabId),
          activeTabId: nextActive,
          mru: g.mru.filter((id) => id !== action.tabId),
        }
      })
      const nextHistory =
        action.recordHistory === false
          ? state.recentlyClosed
          : [{ tab: { ...loc.tab, dirty: false }, groupId: loc.group.id, index: loc.index }, ...state.recentlyClosed]
      return finalizeLayout(state, nextRoot, loc.group.id, nextHistory)
    }

    case "CLOSE_OTHER_TABS": {
      const group = findGroup(state.root, action.groupId)
      if (!group) return state
      const removed: ClosedTabRecord[] = []
      const nextTabs = group.tabs.filter((t, i) => {
        if (t.id === action.tabId || t.pinned) return true
        removed.push({ tab: { ...t, dirty: false }, groupId: group.id, index: i })
        return false
      })
      const valid = new Set(nextTabs.map((t) => t.id))
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === group.id
          ? { ...g, tabs: nextTabs, activeTabId: valid.has(action.tabId) ? action.tabId : (nextTabs[0]?.id ?? ""), mru: pushMru(g.mru, action.tabId, valid) }
          : g,
      )
      return finalizeLayout(state, nextRoot, group.id, [...removed.reverse(), ...state.recentlyClosed])
    }

    case "CLOSE_TABS_TO_RIGHT": {
      const group = findGroup(state.root, action.groupId)
      if (!group) return state
      const pivot = group.tabs.findIndex((t) => t.id === action.tabId)
      if (pivot < 0) return state
      const removed: ClosedTabRecord[] = []
      const nextTabs = group.tabs.filter((t, i) => {
        if (i <= pivot || t.pinned) return true
        removed.push({ tab: { ...t, dirty: false }, groupId: group.id, index: i })
        return false
      })
      const valid = new Set(nextTabs.map((t) => t.id))
      const nextActive = valid.has(group.activeTabId) ? group.activeTabId : action.tabId
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === group.id ? { ...g, tabs: nextTabs, activeTabId: nextActive, mru: g.mru.filter((id) => valid.has(id)) } : g,
      )
      return finalizeLayout(state, nextRoot, group.id, [...removed.reverse(), ...state.recentlyClosed])
    }

    case "CLOSE_ALL_IN_GROUP": {
      const group = findGroup(state.root, action.groupId)
      if (!group) return state
      const removed = group.tabs.map((tab, index) => ({ tab: { ...tab, dirty: false }, groupId: group.id, index }))
      const nextRoot = mapGroups(state.root, (g) => (g.id === group.id ? { ...g, tabs: [], activeTabId: "", mru: [] } : g))
      return finalizeLayout(state, nextRoot, undefined, [...removed.reverse(), ...state.recentlyClosed])
    }

    case "MOVE_TAB": {
      const { sourceGroupId, tabId, targetGroupId, targetIndex, dropZone = "center" } = action
      const sourceGroup = findGroup(state.root, sourceGroupId)
      const targetGroup = findGroup(state.root, targetGroupId)
      if (!sourceGroup || !targetGroup) return state
      const sourceIndex = sourceGroup.tabs.findIndex((t) => t.id === tabId)
      if (sourceIndex < 0) return state
      const movingTab = sourceGroup.tabs[sourceIndex]

      // Same-group reorder
      if (sourceGroupId === targetGroupId && dropZone === "center") {
        const nextTabs = [...sourceGroup.tabs]
        nextTabs.splice(sourceIndex, 1)
        const rawInsert = targetIndex === undefined ? nextTabs.length : targetIndex
        const clamped = Math.max(0, Math.min(nextTabs.length, rawInsert))
        nextTabs.splice(clamped, 0, movingTab)
        const ordered = orderPinnedFirst(nextTabs)
        const valid = new Set(ordered.map((t) => t.id))
        const nextRoot = mapGroups(state.root, (g) =>
          g.id === sourceGroupId
            ? { ...g, tabs: ordered, activeTabId: movingTab.id, mru: pushMru(g.mru, movingTab.id, valid) }
            : g,
        )
        return finalizeLayout(state, nextRoot, sourceGroupId)
      }

      // Dragging the sole tab of a 1-tab group onto an edge splits it by cloning into the new split pane
      if (sourceGroupId === targetGroupId && sourceGroup.tabs.length === 1 && dropZone !== "center") {
        const cloned: EditorTab = {
          ...movingTab,
          id: createNodeId("tab"),
          pinned: false,
          preview: false,
        }
        const newGroup = createGroupWithTabs([cloned], cloned.id)
        const nextRoot = insertSplitGroup(state.root, targetGroupId, newGroup, dropZone)
        return finalizeLayout(state, nextRoot, newGroup.id, state.recentlyClosed, true)
      }

      // Remove from source group
      const closingSet = new Set([tabId])
      const nextSourceActive =
        sourceGroup.activeTabId === tabId ? nextActiveAfterClose(sourceGroup, closingSet) : sourceGroup.activeTabId
      let nextRoot = mapGroups(state.root, (g) =>
        g.id === sourceGroupId
          ? {
              ...g,
              tabs: g.tabs.filter((t) => t.id !== tabId),
              activeTabId: nextSourceActive,
              mru: g.mru.filter((id) => id !== tabId),
            }
          : g,
      )

      const movedTab: EditorTab = { ...movingTab, preview: false }
      if (dropZone !== "center") {
        const newGroup = createGroupWithTabs([movedTab], movedTab.id)
        nextRoot = insertSplitGroup(nextRoot, targetGroupId, newGroup, dropZone)
        return finalizeLayout(state, nextRoot, newGroup.id, state.recentlyClosed, true)
      }

      nextRoot = mapGroups(nextRoot, (g) =>
        g.id === targetGroupId ? insertTabIntoGroup(g, movedTab, targetIndex) : g,
      )
      return finalizeLayout(state, nextRoot, targetGroupId)
    }

    case "DROP_EXTERNAL_TAB": {
      const incoming: EditorTab = {
        ...action.tab,
        id: findTabLocation(state.root, action.tab.id) ? createNodeId("tab") : action.tab.id,
        resourceKey: action.tab.resourceKey || action.tab.id,
        preview: false,
      }
      const zone = action.dropZone ?? "center"
      const targetGroupId = action.targetGroupId || resolveTargetGroupId(state, "active")
      if (!targetGroupId || !state.root) {
        const newGroup = createGroupWithTabs([incoming], incoming.id)
        return finalizeLayout(state, newGroup, newGroup.id)
      }
      if (zone !== "center") {
        const newGroup = createGroupWithTabs([incoming], incoming.id)
        const nextRoot = insertSplitGroup(state.root, targetGroupId, newGroup, zone)
        return finalizeLayout(state, nextRoot, newGroup.id, state.recentlyClosed, true)
      }
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === targetGroupId ? insertTabIntoGroup(g, incoming, action.targetIndex) : g,
      )
      return finalizeLayout(state, nextRoot, targetGroupId)
    }

    case "SPLIT_GROUP": {
      const sourceGroup = findGroup(state.root, action.groupId)
      if (!sourceGroup) return state
      const targetTabId = action.tabId || sourceGroup.activeTabId
      const sourceTab = sourceGroup.tabs.find((t) => t.id === targetTabId)
      if (!sourceTab) return state
      const zone = splitDirectionToZone(action.direction)

      if (action.move === true) {
        if (sourceGroup.tabs.length <= 1) return state
        return editorLayoutReducer(state, {
          type: "MOVE_TAB",
          sourceGroupId: sourceGroup.id,
          tabId: sourceTab.id,
          targetGroupId: sourceGroup.id,
          dropZone: zone,
        })
      }

      const cloned: EditorTab = {
        ...sourceTab,
        id: createNodeId("tab"),
        pinned: false,
        preview: false,
      }
      const newGroup = createGroupWithTabs([cloned], cloned.id)
      const nextRoot = insertSplitGroup(state.root, sourceGroup.id, newGroup, zone)
      return finalizeLayout(state, nextRoot, newGroup.id, state.recentlyClosed, true)
    }

    case "TOGGLE_PIN_TAB": {
      const nextRoot = mapGroups(state.root, (g) => {
        if (g.id !== action.groupId) return g
        const nextTabs = orderPinnedFirst(
          g.tabs.map((t) => (t.id === action.tabId ? { ...t, pinned: !t.pinned, preview: false } : t)),
        )
        return { ...g, tabs: nextTabs }
      })
      return finalizeLayout(state, nextRoot, action.groupId)
    }

    case "PROMOTE_PREVIEW_TAB": {
      const nextRoot = mapGroups(state.root, (g) => {
        if (g.id !== action.groupId) return g
        return { ...g, tabs: g.tabs.map((t) => (t.id === action.tabId ? { ...t, preview: false } : t)) }
      })
      return finalizeLayout(state, nextRoot, state.activeGroupId)
    }

    case "SET_TAB_DIRTY": {
      const loc = findTabLocation(state.root, action.tabId)
      if (!loc) return state
      if (Boolean(loc.tab.dirty) === action.dirty) return state
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === loc.group.id
          ? {
              ...g,
              tabs: g.tabs.map((t) =>
                t.id === action.tabId ? { ...t, dirty: action.dirty, ...(action.dirty ? { preview: false } : {}) } : t,
              ),
            }
          : g,
      )
      return { ...state, root: nextRoot }
    }

    case "UPDATE_TAB_TITLE": {
      const title = action.title.trim()
      if (!title) return state
      const targetResourceKey =
        action.match.sessionId && action.match.homePath
          ? `chat:${action.match.homePath}/session/${encodeURIComponent(action.match.sessionId)}`
          : undefined
      let changed = false
      const nextRoot = mapGroups(state.root, (g) => {
        let groupChanged = false
        const nextTabs = g.tabs.map((t) => {
          const matched =
            (action.match.tabId && t.id === action.match.tabId) ||
            (targetResourceKey && (t.resourceKey === targetResourceKey || t.id === targetResourceKey))
          if (matched && t.title !== title) {
            groupChanged = true
            changed = true
            return { ...t, title }
          }
          return t
        })
        return groupChanged ? { ...g, tabs: nextTabs } : g
      })
      return changed ? { ...state, root: nextRoot } : state
    }

    case "UPDATE_TAB_PATH": {
      const loc = findTabLocation(state.root, action.tabId)
      if (!loc) return state
      const nextResourceKey = action.resourceKey || loc.tab.resourceKey
      if (loc.tab.path === action.path && loc.tab.resourceKey === nextResourceKey) return state
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === loc.group.id
          ? {
              ...g,
              tabs: g.tabs.map((t) =>
                t.id === action.tabId ? { ...t, path: action.path, resourceKey: nextResourceKey } : t,
              ),
            }
          : g,
      )
      return { ...state, root: nextRoot }
    }

    case "TOGGLE_LOCK_GROUP": {
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === action.groupId ? { ...g, locked: !g.locked } : g,
      )
      return { ...state, root: nextRoot }
    }

    case "TOGGLE_MAXIMIZE_GROUP": {
      const targetId = action.groupId || state.activeGroupId
      const groups = listGroups(state.root)
      if (!targetId || groups.length <= 1) return { ...state, maximizedGroupId: undefined }
      return {
        ...state,
        activeGroupId: targetId,
        maximizedGroupId: state.maximizedGroupId === targetId ? undefined : targetId,
      }
    }

    case "REOPEN_CLOSED_TAB": {
      const [latest, ...rest] = state.recentlyClosed
      if (!latest) return state
      const reopened: EditorTab = {
        ...latest.tab,
        id: findTabLocation(state.root, latest.tab.id) ? createNodeId("tab") : latest.tab.id,
        preview: false,
      }
      const targetGroup = findGroup(state.root, latest.groupId) ?? findGroup(state.root, state.activeGroupId)
      if (!targetGroup || !state.root) {
        const newGroup = createGroupWithTabs([reopened], reopened.id)
        return finalizeLayout(state, newGroup, newGroup.id, rest)
      }
      const nextRoot = mapGroups(state.root, (g) =>
        g.id === targetGroup.id ? insertTabIntoGroup(g, reopened, latest.index) : g,
      )
      return finalizeLayout(state, nextRoot, targetGroup.id, rest)
    }

    case "RESIZE_BRANCH": {
      const nextRoot = updateBranchSizes(state.root, action.branchId, action.sizes)
      return { ...state, root: nextRoot }
    }

    case "EQUALIZE_BRANCH": {
      const nextRoot = equalizeBranchSizes(state.root, action.branchId)
      return { ...state, root: nextRoot }
    }

    default:
      return state
  }
}
