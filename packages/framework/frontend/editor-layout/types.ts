export type SplitDirection = "horizontal" | "vertical"
export type DropZone = "center" | "left" | "right" | "top" | "bottom"
export type EditorTabKind = "home" | "settings" | "page"

export interface EditorTab {
  /** Globally unique tab instance ID. */
  id: string
  /** Resource deduplication key (e.g. "home", "chat:/chat/session/123", "settings", "page:/chat/explorer/edit?..."). */
  resourceKey: string
  kind: EditorTabKind
  path: string
  title: string
  /** Pinned tabs stay at the front of the group and are excluded from Close Others. */
  pinned?: boolean
  /** Preview tabs render italic and are reused by the next preview open in the same group. */
  preview?: boolean
  /** Dirty indicator dot (unsaved edits). */
  dirty?: boolean
}

export interface EditorGroupNode {
  id: string
  type: "group"
  tabs: EditorTab[]
  activeTabId: string
  /** Most-recently-used tab IDs in this group (most recent first). */
  mru: string[]
  /** Locked groups deflect implicit opens to another group when available. */
  locked?: boolean
}

export interface SplitBranchNode {
  id: string
  type: "branch"
  direction: SplitDirection
  /** Normalized percentages matching children.length (sum === 100). */
  sizes: number[]
  children: SplitNode[]
}

export type SplitNode = EditorGroupNode | SplitBranchNode

export interface ClosedTabRecord {
  tab: EditorTab
  groupId: string
  index: number
}

export interface WorkbenchEditorLayout {
  version: 2
  root: SplitNode | null
  activeGroupId: string
  /** Maximized group ID (temporarily expands one group to full viewport). */
  maximizedGroupId?: string
  recentlyClosed: ClosedTabRecord[]
}

export interface OpenTabOptions {
  path: string
  title?: string
  kind?: EditorTabKind
  resourceKey?: string
  tabId?: string
  targetGroup?: "active" | "beside" | string
  splitDirection?: "right" | "down" | "left" | "up"
  preview?: boolean
  pinned?: boolean
  /** Force opening a brand-new tab instance instead of focusing an existing one. */
  forceNew?: boolean
  /** Home path of the chat frame (e.g. "/chat") for classifying chat/home routes. */
  homePath?: string
  hasSettings?: boolean
  defaultTitle?: string
}

export type EditorLayoutAction =
  | { type: "OPEN_TAB"; options: OpenTabOptions }
  | { type: "SELECT_TAB"; groupId: string; tabId: string }
  | { type: "FOCUS_GROUP"; groupId: string }
  | { type: "FOCUS_GROUP_INDEX"; index: number }
  | { type: "CYCLE_MRU"; groupId?: string; reverse?: boolean }
  | { type: "CLOSE_TAB"; groupId: string; tabId: string }
  | { type: "CLOSE_TAB_BY_ID"; tabId: string; recordHistory?: boolean }
  | { type: "CLOSE_OTHER_TABS"; groupId: string; tabId: string }
  | { type: "CLOSE_TABS_TO_RIGHT"; groupId: string; tabId: string }
  | { type: "CLOSE_ALL_IN_GROUP"; groupId: string }
  | {
      type: "MOVE_TAB"
      sourceGroupId: string
      tabId: string
      targetGroupId: string
      targetIndex?: number
      dropZone?: DropZone
    }
  | {
      type: "DROP_EXTERNAL_TAB"
      tab: EditorTab
      targetGroupId?: string
      targetIndex?: number
      dropZone?: DropZone
    }
  | {
      type: "SPLIT_GROUP"
      groupId: string
      tabId?: string
      direction: "right" | "down" | "left" | "up"
      /** When true, moves the tab into the new split; when false, duplicates it (except singleton chat). */
      move?: boolean
    }
  | { type: "TOGGLE_PIN_TAB"; groupId: string; tabId: string }
  | { type: "PROMOTE_PREVIEW_TAB"; groupId: string; tabId: string }
  | { type: "SET_TAB_DIRTY"; tabId: string; dirty: boolean }
  | { type: "UPDATE_TAB_TITLE"; match: { tabId?: string; sessionId?: string; homePath?: string }; title: string }
  | { type: "UPDATE_TAB_PATH"; tabId: string; path: string; resourceKey?: string }
  | { type: "TOGGLE_LOCK_GROUP"; groupId: string }
  | { type: "TOGGLE_MAXIMIZE_GROUP"; groupId?: string }
  | { type: "REOPEN_CLOSED_TAB" }
  | { type: "RESIZE_BRANCH"; branchId: string; sizes: number[] }
  | { type: "EQUALIZE_BRANCH"; branchId: string }
  | { type: "REPLACE_LAYOUT"; layout: WorkbenchEditorLayout }
