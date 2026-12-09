import { memo, useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import {
  Columns2,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Rows2,
  Unlock,
  X,
} from "lucide-react"
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@velocelab/dashboard/frontend"
import type { DropZone, EditorGroupNode, EditorTab } from "./types.ts"

export const TAB_DND_MIME = "application/x-veloce-tab"
export const DOCK_DND_MIME = "application/x-veloce-dock-tab"

export interface DraggedTabPayload {
  sourceWindowId: string
  sourceGroupId: string
  tab: EditorTab
}

export interface DraggedDockPayload {
  id: string
  source?: "right" | "bottom" | "editor"
  tab?: {
    id: string
    type: string
    label: string
    state?: Record<string, unknown>
  }
}

interface EditorGroupViewProps {
  group: EditorGroupNode
  isActiveGroup: boolean
  groupCount: number
  isMaximized: boolean
  isDetachedWindow: boolean
  isDesktop: boolean
  language: string
  homePath: string
  windowId: string
  activeDragRef: React.MutableRefObject<DraggedTabPayload | null>
  onFocusGroup: (groupId: string) => void
  onSelectTab: (groupId: string, tabId: string) => void
  onPromotePreview: (groupId: string, tabId: string) => void
  onCloseTab: (groupId: string, tabId: string) => void
  onCloseOtherTabs: (groupId: string, tabId: string) => void
  onCloseTabsToRight: (groupId: string, tabId: string) => void
  onCloseAllInGroup: (groupId: string) => void
  onTogglePinTab: (groupId: string, tabId: string) => void
  onSplitGroup: (groupId: string, direction: "right" | "down" | "left" | "up", tabId?: string, move?: boolean) => void
  onToggleLockGroup: (groupId: string) => void
  onToggleMaximizeGroup: (groupId: string) => void
  onNewTabInGroup: (groupId: string) => void
  onDetachTab: (tab: EditorTab, screenX?: number, screenY?: number) => void
  onMoveTab: (
    sourceGroupId: string,
    tabId: string,
    targetGroupId: string,
    targetIndex?: number,
    dropZone?: DropZone,
  ) => void
  onExternalTabDrop: (
    payload: DraggedTabPayload,
    targetGroupId: string,
    targetIndex?: number,
    dropZone?: DropZone,
  ) => void
  onDockTabDrop?: (
    payload: DraggedDockPayload,
    targetGroupId: string,
    targetIndex?: number,
    dropZone?: DropZone,
  ) => void
  registerHost: (groupId: string, element: HTMLDivElement | null) => void
  detachedActions?: ReactNode
}

function computeDropZone(rect: DOMRect, clientX: number, clientY: number): DropZone {
  const relX = (clientX - rect.left) / Math.max(1, rect.width)
  const relY = (clientY - rect.top) / Math.max(1, rect.height)
  const edge = 0.25
  const distLeft = relX
  const distRight = 1 - relX
  const distTop = relY
  const distBottom = 1 - relY
  const minDist = Math.min(distLeft, distRight, distTop, distBottom)
  if (minDist > edge) return "center"
  if (minDist === distLeft) return "left"
  if (minDist === distRight) return "right"
  if (minDist === distTop) return "top"
  return "bottom"
}

function parseDragPayload(
  event: ReactDragEvent,
  activeDragRef: React.MutableRefObject<DraggedTabPayload | null>,
): DraggedTabPayload | null {
  if (activeDragRef.current) return activeDragRef.current
  try {
    const raw = event.dataTransfer.getData(TAB_DND_MIME)
    if (!raw) return null
    const parsed = JSON.parse(raw) as DraggedTabPayload
    if (parsed?.tab?.id && parsed?.tab?.path) return parsed
  } catch {
    // ignore
  }
  return null
}

function parseDockPayload(event: ReactDragEvent): DraggedDockPayload | null {
  try {
    const raw = event.dataTransfer.getData(DOCK_DND_MIME)
    if (!raw) return null
    const parsed = JSON.parse(raw) as DraggedDockPayload
    if (parsed?.id) return parsed
  } catch {
    // ignore
  }
  return null
}

function hasVeloceTabMime(event: ReactDragEvent, activeDragRef: React.MutableRefObject<DraggedTabPayload | null>): boolean {
  if (activeDragRef.current) return true
  const types = Array.from(event.dataTransfer?.types || [])
  return types.includes(TAB_DND_MIME) || types.includes(DOCK_DND_MIME)
}

export const EditorGroupView = memo(function EditorGroupView({
  group,
  isActiveGroup,
  groupCount,
  isMaximized,
  isDetachedWindow,
  isDesktop,
  language,
  homePath,
  windowId,
  activeDragRef,
  onFocusGroup,
  onSelectTab,
  onPromotePreview,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllInGroup,
  onTogglePinTab,
  onSplitGroup,
  onToggleLockGroup,
  onToggleMaximizeGroup,
  onNewTabInGroup,
  onDetachTab,
  onMoveTab,
  onExternalTabDrop,
  onDockTabDrop,
  registerHost,
  detachedActions,
}: EditorGroupViewProps) {
  const zh = language === "zh"
  const contentAreaRef = useRef<HTMLDivElement | null>(null)
  const isActiveGroupRef = useRef(isActiveGroup)
  isActiveGroupRef.current = isActiveGroup

  // Native capture-phase pointerdown so clicking inside portal-hosted tab content
  // (which doesn't bubble through React's synthetic event tree here) focuses this group.
  useEffect(() => {
    const el = contentAreaRef.current
    if (!el) return
    const onNativePointerDown = () => {
      if (!isActiveGroupRef.current) {
        onFocusGroup(group.id)
      }
    }
    el.addEventListener("pointerdown", onNativePointerDown, true)
    return () => el.removeEventListener("pointerdown", onNativePointerDown, true)
  }, [group.id, onFocusGroup])
  const contentRectRef = useRef<DOMRect | null>(null)
  const hostRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      registerHost(group.id, el)
    },
    [group.id, registerHost],
  )
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [isAnyTabDragging, setIsAnyTabDragging] = useState(false)
  const [tabInsertIndex, setTabInsertIndex] = useState<number | null>(null)
  const tabInsertIndexRef = useRef<number | null>(null)
  const [dropZone, setDropZone] = useState<DropZone | null>(null)
  const dropZoneRef = useRef<DropZone | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tab: EditorTab } | null>(null)

  const updateTabInsertIndex = (next: number | null) => {
    if (tabInsertIndexRef.current === next) return
    tabInsertIndexRef.current = next
    setTabInsertIndex(next)
  }

  const updateDropZone = (next: DropZone | null) => {
    if (dropZoneRef.current === next) return
    dropZoneRef.current = next
    setDropZone(next)
  }

  // Coordinate drop-catcher visibility via explicit broadcast + bubble-phase dragend/drop cleanup
  // (never capture-phase drop, which would wipe refs before React onDrop runs).
  useEffect(() => {
    const onTabDragActive = (event: Event) => {
      const active = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active)
      setIsAnyTabDragging(active)
      if (!active) {
        contentRectRef.current = null
        updateTabInsertIndex(null)
        updateDropZone(null)
      }
    }
    const onExternalDragEnter = (event: DragEvent) => {
      if (activeDragRef.current) return
      const types = Array.from(event.dataTransfer?.types || [])
      if (types.includes(TAB_DND_MIME) || types.includes(DOCK_DND_MIME)) {
        setIsAnyTabDragging(true)
      }
    }
    const onBubbleDragEnd = () => {
      activeDragRef.current = null
      contentRectRef.current = null
      setIsAnyTabDragging(false)
      setDraggingTabId(null)
      updateTabInsertIndex(null)
      updateDropZone(null)
    }
    window.addEventListener("veloce:tab-drag-active", onTabDragActive)
    window.addEventListener("dragenter", onExternalDragEnter)
    window.addEventListener("dragend", onBubbleDragEnd)
    window.addEventListener("drop", onBubbleDragEnd)
    return () => {
      window.removeEventListener("veloce:tab-drag-active", onTabDragActive)
      window.removeEventListener("dragenter", onExternalDragEnter)
      window.removeEventListener("dragend", onBubbleDragEnd)
      window.removeEventListener("drop", onBubbleDragEnd)
    }
  }, [activeDragRef])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
    }
    window.addEventListener("pointerdown", close)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("blur", close)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("blur", close)
    }
  }, [contextMenu])

  const handleTabDragStart = (event: ReactDragEvent<HTMLDivElement>, tab: EditorTab) => {
    const payload: DraggedTabPayload = {
      sourceWindowId: windowId,
      sourceGroupId: group.id,
      tab,
    }
    activeDragRef.current = payload
    setDraggingTabId(tab.id)
    window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: true } }))
    try {
      event.dataTransfer.setData(TAB_DND_MIME, JSON.stringify(payload))
      event.dataTransfer.setData("text/plain", tab.title)
      const [cleanPath, query] = tab.path.split("?")
      if (cleanPath === "/chat/dock-panel" && query) {
        const dockId = new URLSearchParams(query).get("dock_id")
        if (dockId) {
          event.dataTransfer.setData(
            DOCK_DND_MIME,
            JSON.stringify({ id: dockId, source: "editor", editorTabId: tab.id }),
          )
        }
      }
      event.dataTransfer.effectAllowed = "move"
    } catch {
      // ignore
    }
  }

  const handleTabDragEnd = (event: ReactDragEvent<HTMLDivElement>, tab: EditorTab) => {
    const wasInternalDrop = event.dataTransfer?.dropEffect && event.dataTransfer.dropEffect !== "none"
    setDraggingTabId(null)
    updateTabInsertIndex(null)
    updateDropZone(null)
    activeDragRef.current = null
    contentRectRef.current = null
    window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: false } }))
    if (wasInternalDrop) return

    const outsideViewport =
      event.clientX <= 0 ||
      event.clientY <= 0 ||
      event.clientX >= window.innerWidth ||
      event.clientY >= window.innerHeight
    if (outsideViewport && !isDetachedWindow) {
      onDetachTab(tab, event.screenX, event.screenY)
    }
  }

  const handleTabStripDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasVeloceTabMime(event, activeDragRef)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    updateDropZone(null)
    if (tabInsertIndexRef.current === null) {
      updateTabInsertIndex(group.tabs.length)
    }
  }

  const handleTabItemDragOver = (event: ReactDragEvent<HTMLDivElement>, index: number) => {
    if (!hasVeloceTabMime(event, activeDragRef)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = "move"
    const rect = event.currentTarget.getBoundingClientRect()
    const after = event.clientX > rect.left + rect.width / 2
    updateTabInsertIndex(after ? index + 1 : index)
  }

  const handleTabStripDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const payload = parseDragPayload(event, activeDragRef)
    const dockPayload = payload ? null : parseDockPayload(event)
    const targetIdx = tabInsertIndexRef.current ?? group.tabs.length
    activeDragRef.current = null
    contentRectRef.current = null
    updateTabInsertIndex(null)
    updateDropZone(null)
    window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: false } }))
    if (!payload && !dockPayload) return
    event.preventDefault()
    event.stopPropagation()

    if (dockPayload) {
      onDockTabDrop?.(dockPayload, group.id, targetIdx, "center")
      return
    }
    if (!payload) return
    if (payload.sourceWindowId === windowId) {
      let adjustedIndex = targetIdx
      if (payload.sourceGroupId === group.id) {
        const currentIdx = group.tabs.findIndex((t) => t.id === payload.tab.id)
        if (currentIdx >= 0 && currentIdx < adjustedIndex) {
          adjustedIndex -= 1
        }
      }
      onMoveTab(payload.sourceGroupId, payload.tab.id, group.id, adjustedIndex, "center")
    } else {
      onExternalTabDrop(payload, group.id, targetIdx, "center")
    }
  }

  const handleContentDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasVeloceTabMime(event, activeDragRef)) return
    event.preventDefault()
    contentRectRef.current = contentAreaRef.current?.getBoundingClientRect() ?? null
  }

  const handleContentDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasVeloceTabMime(event, activeDragRef)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    const rect = contentRectRef.current ?? contentAreaRef.current?.getBoundingClientRect() ?? null
    if (!rect) return
    contentRectRef.current = rect
    updateDropZone(computeDropZone(rect, event.clientX, event.clientY))
  }

  const handleContentDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const payload = parseDragPayload(event, activeDragRef)
    const dockPayload = payload ? null : parseDockPayload(event)
    const rect = contentRectRef.current ?? contentAreaRef.current?.getBoundingClientRect() ?? null
    const resolvedZone = dropZoneRef.current ?? (rect ? computeDropZone(rect, event.clientX, event.clientY) : "center")
    activeDragRef.current = null
    contentRectRef.current = null
    updateDropZone(null)
    updateTabInsertIndex(null)
    window.dispatchEvent(new CustomEvent("veloce:tab-drag-active", { detail: { active: false } }))
    if (!payload && !dockPayload) return
    event.preventDefault()
    event.stopPropagation()

    if (dockPayload) {
      onDockTabDrop?.(dockPayload, group.id, undefined, resolvedZone)
      return
    }
    if (!payload) return
    if (payload.sourceWindowId === windowId) {
      onMoveTab(payload.sourceGroupId, payload.tab.id, group.id, undefined, resolvedZone)
    } else {
      onExternalTabDrop(payload, group.id, undefined, resolvedZone)
    }
  }

  const overlayClass =
    dropZone === "left"
      ? "inset-y-1 left-1 w-1/2"
      : dropZone === "right"
        ? "inset-y-1 right-1 w-1/2"
        : dropZone === "top"
          ? "inset-x-1 top-1 h-1/2"
          : dropZone === "bottom"
            ? "inset-x-1 bottom-1 h-1/2"
            : "inset-1"

  return (
    <section
      onPointerDown={() => {
        if (!isActiveGroup) onFocusGroup(group.id)
      }}
      className={cn(
        "flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-background",
        !isActiveGroup && groupCount > 1 && "opacity-95",
      )}
    >
      {/* Group Tab Bar */}
      <div
        onDragOver={handleTabStripDragOver}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            updateTabInsertIndex(null)
          }
        }}
        onDrop={handleTabStripDrop}
        className={cn(
          "flex h-9 shrink-0 select-none items-center justify-between border-b border-border/80 bg-muted/25",
          isDetachedWindow && isDesktop && "[-webkit-app-region:drag]",
          tabInsertIndex !== null && "bg-primary/10",
        )}
        role="tablist"
      >
        <div
          className={cn(
            "flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden",
            isDetachedWindow && isDesktop && "[-webkit-app-region:no-drag]",
          )}
        >
          {group.tabs.map((tab, index) => {
            const isActive = group.activeTabId === tab.id
            const isDragging = draggingTabId === tab.id
            const showInsertBefore = tabInsertIndex === index
            const showInsertAfter = index === group.tabs.length - 1 && tabInsertIndex === group.tabs.length
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                role="tab"
                aria-selected={isActive}
                draggable
                onPointerDown={(e) => {
                  if (e.button === 0) {
                    e.stopPropagation()
                    onSelectTab(group.id, tab.id)
                  }
                }}
                onDragStart={(e) => handleTabDragStart(e, tab)}
                onDragOver={(e) => handleTabItemDragOver(e, index)}
                onDragEnd={(e) => handleTabDragEnd(e, tab)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setContextMenu({
                    x: Math.min(e.clientX, window.innerWidth - 200),
                    y: Math.min(e.clientY, window.innerHeight - 280),
                    tab,
                  })
                }}
                onDoubleClick={() => {
                  if (tab.preview) onPromotePreview(group.id, tab.id)
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    onCloseTab(group.id, tab.id)
                  }
                }}
                className={cn(
                  "group relative flex h-full shrink-0 cursor-grab items-center gap-1.5 border-r border-border/60 text-xs transition-colors active:cursor-grabbing",
                  tab.pinned ? "px-2.5" : "pl-3 pr-2",
                  isActive
                    ? isActiveGroup
                      ? "bg-background font-medium text-foreground before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-primary"
                      : "bg-background font-medium text-foreground/80 before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-border"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                  isDragging && "opacity-40",
                )}
              >
                {showInsertBefore && (
                  <span className="pointer-events-none absolute inset-y-1 left-0 z-10 w-[2px] rounded-full bg-primary" />
                )}
                {showInsertAfter && (
                  <span className="pointer-events-none absolute inset-y-1 right-0 z-10 w-[2px] rounded-full bg-primary" />
                )}
                {tab.pinned && <Pin size={11} className="shrink-0 text-muted-foreground" />}
                <span
                  className={cn(
                    "select-none truncate",
                    tab.pinned ? "max-w-[96px]" : "max-w-[160px]",
                    tab.preview && "italic",
                  )}
                >
                  {tab.title}
                </span>
                {tab.pinned ? (
                  <button
                    type="button"
                    aria-label={zh ? "取消固定" : "Unpin tab"}
                    title={zh ? "取消固定" : "Unpin"}
                    onClick={(e) => {
                      e.stopPropagation()
                      onTogglePinTab(group.id, tab.id)
                    }}
                    className="rounded p-0.5 opacity-0 transition-opacity hover:bg-muted group-hover:opacity-75 hover:!opacity-100"
                  >
                    <PinOff size={11} />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={zh ? "关闭标签页" : "Close tab"}
                    onClick={(e) => {
                      e.stopPropagation()
                      onCloseTab(group.id, tab.id)
                    }}
                    className={cn(
                      "relative flex h-4 w-4 items-center justify-center rounded transition-opacity hover:bg-muted",
                      tab.dirty
                        ? "opacity-100"
                        : isActive
                          ? "opacity-75 hover:opacity-100"
                          : "opacity-0 group-hover:opacity-75 hover:!opacity-100",
                    )}
                  >
                    {tab.dirty ? (
                      <>
                        <span className="h-1.5 w-1.5 rounded-full bg-primary group-hover:hidden" />
                        <X size={12} className="hidden group-hover:block" />
                      </>
                    ) : (
                      <X size={12} />
                    )}
                  </button>
                )}
              </div>
            )
          })}
          {!isDetachedWindow && homePath && (
            <button
              type="button"
              onClick={() => onNewTabInGroup(group.id)}
              title={zh ? "新建标签" : "New tab"}
              aria-label={zh ? "新建标签" : "New tab"}
              className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Plus size={14} />
            </button>
          )}
        </div>

        {/* Group Action Controls */}
        <div
          className={cn(
            "flex h-full shrink-0 items-center gap-0.5 px-1",
            isDetachedWindow && isDesktop && "[-webkit-app-region:no-drag]",
          )}
        >
          {group.locked && (
            <span
              title={zh ? "组已锁定" : "Group locked"}
              className="flex h-7 w-6 items-center justify-center text-muted-foreground"
            >
              <Lock size={12} />
            </span>
          )}
          {!isDetachedWindow && (
            <>
              <button
                type="button"
                onClick={() => onSplitGroup(group.id, "right")}
                title={zh ? "向右拆分 (Ctrl+\\)" : "Split Editor Right (Ctrl+\\)"}
                aria-label={zh ? "向右拆分" : "Split Editor Right"}
                className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              >
                <Columns2 size={14} />
              </button>
              <button
                type="button"
                onClick={() => onSplitGroup(group.id, "down")}
                title={zh ? "向下拆分" : "Split Editor Down"}
                aria-label={zh ? "向下拆分" : "Split Editor Down"}
                className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              >
                <Rows2 size={14} />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    title={zh ? "更多操作" : "More Actions"}
                    aria-label={zh ? "更多操作" : "More Actions"}
                    className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {groupCount > 1 && (
                    <DropdownMenuItem onSelect={() => onToggleMaximizeGroup(group.id)}>
                      {isMaximized ? (
                        <><Minimize2 size={14} className="mr-2" />{zh ? "还原编辑器组大小" : "Unmaximize Group"}</>
                      ) : (
                        <><Maximize2 size={14} className="mr-2" />{zh ? "最大化编辑器组" : "Maximize Group"}</>
                      )}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => onToggleLockGroup(group.id)}>
                    {group.locked ? (
                      <><Unlock size={14} className="mr-2" />{zh ? "解锁组" : "Unlock Group"}</>
                    ) : (
                      <><Lock size={14} className="mr-2" />{zh ? "锁定组" : "Lock Group"}</>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => onCloseAllInGroup(group.id)}>
                    <X size={14} className="mr-2" />
                    {zh ? "关闭本组全部" : "Close All in Group"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {detachedActions}
        </div>
      </div>

      {/* Group Content Viewport + Active Drop Catcher & 5-Zone Preview Overlay */}
      <div
        ref={contentAreaRef}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <div
          ref={hostRefCallback}
          className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden"
        />
        {isAnyTabDragging && (
          <div
            onDragEnter={handleContentDragEnter}
            onDragOver={handleContentDragOver}
            onDragLeave={() => {
              contentRectRef.current = null
              updateDropZone(null)
            }}
            onDrop={handleContentDrop}
            className="absolute inset-0 z-40"
          >
            {dropZone && (
              <div
                className={cn(
                  "pointer-events-none absolute flex items-center justify-center rounded-md border-2 border-primary bg-primary/15 text-xs font-medium text-primary",
                  overlayClass,
                )}
              >
                <span className="rounded bg-background/90 px-2.5 py-1 shadow">
                  {dropZone === "left"
                    ? (zh ? "向左拆分" : "Split Left")
                    : dropZone === "right"
                      ? (zh ? "向右拆分" : "Split Right")
                      : dropZone === "top"
                        ? (zh ? "向上拆分" : "Split Up")
                        : dropZone === "bottom"
                          ? (zh ? "向下拆分" : "Split Down")
                          : (zh ? "移入此组" : "Move to Group")}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* On-demand lightweight context menu (mounted only when right-clicking a tab) */}
      {contextMenu &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-50 w-48 rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-md"
          >
            <MenuAction onClick={() => { onCloseTab(group.id, contextMenu.tab.id); setContextMenu(null) }}>
              {zh ? "关闭" : "Close"}
            </MenuAction>
            <MenuAction onClick={() => { onCloseOtherTabs(group.id, contextMenu.tab.id); setContextMenu(null) }}>
              {zh ? "关闭其他标签" : "Close Others"}
            </MenuAction>
            <MenuAction onClick={() => { onCloseTabsToRight(group.id, contextMenu.tab.id); setContextMenu(null) }}>
              {zh ? "关闭右侧标签" : "Close to the Right"}
            </MenuAction>
            <MenuAction onClick={() => { onCloseAllInGroup(group.id); setContextMenu(null) }}>
              {zh ? "关闭本组全部" : "Close All"}
            </MenuAction>
            <div className="my-1 h-px bg-border" />
            <MenuAction onClick={() => { onTogglePinTab(group.id, contextMenu.tab.id); setContextMenu(null) }}>
              {contextMenu.tab.pinned ? (zh ? "取消固定" : "Unpin") : (zh ? "固定标签" : "Pin")}
            </MenuAction>
            {contextMenu.tab.preview && (
              <MenuAction onClick={() => { onPromotePreview(group.id, contextMenu.tab.id); setContextMenu(null) }}>
                {zh ? "保持打开" : "Keep Open"}
              </MenuAction>
            )}
            <div className="my-1 h-px bg-border" />
            <MenuAction onClick={() => { onSplitGroup(group.id, "right", contextMenu.tab.id, false); setContextMenu(null) }}>
              {zh ? "向右拆分" : "Split Right"}
            </MenuAction>
            <MenuAction onClick={() => { onSplitGroup(group.id, "down", contextMenu.tab.id, false); setContextMenu(null) }}>
              {zh ? "向下拆分" : "Split Down"}
            </MenuAction>
            {!isDetachedWindow && (
              <>
                <div className="my-1 h-px bg-border" />
                <MenuAction onClick={() => { onDetachTab(contextMenu.tab); setContextMenu(null) }}>
                  {zh ? "移至新窗口" : "Move into New Window"}
                </MenuAction>
              </>
            )}
          </div>,
          document.body,
        )}
    </section>
  )
})

function MenuAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-accent hover:text-accent-foreground"
    >
      {children}
    </button>
  )
}
