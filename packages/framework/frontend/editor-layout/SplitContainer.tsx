import { Fragment, memo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { cn } from "@velocelab/dashboard/frontend"
import { findGroup, normalizeSizes } from "./tree.ts"
import type { EditorGroupNode, SplitBranchNode, SplitNode } from "./types.ts"

const MIN_PANE_PX = 180

interface SplitContainerProps {
  root: SplitNode
  maximizedGroupId?: string
  onResizeBranch: (branchId: string, sizes: number[]) => void
  onEqualizeBranch: (branchId: string) => void
  renderGroup: (group: EditorGroupNode) => ReactNode
}

export const SplitContainer = memo(function SplitContainer({
  root,
  maximizedGroupId,
  onResizeBranch,
  onEqualizeBranch,
  renderGroup,
}: SplitContainerProps) {
  if (maximizedGroupId) {
    const maximized = findGroup(root, maximizedGroupId)
    if (maximized) {
      return <div className="flex h-full min-h-0 w-full min-w-0 flex-1">{renderGroup(maximized)}</div>
    }
  }
  return (
    <SplitNodeView
      node={root}
      onResizeBranch={onResizeBranch}
      onEqualizeBranch={onEqualizeBranch}
      renderGroup={renderGroup}
    />
  )
})

function SplitNodeView({
  node,
  onResizeBranch,
  onEqualizeBranch,
  renderGroup,
}: {
  node: SplitNode
  onResizeBranch: (branchId: string, sizes: number[]) => void
  onEqualizeBranch: (branchId: string) => void
  renderGroup: (group: EditorGroupNode) => ReactNode
}) {
  if (node.type === "group") {
    return <div className="flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden">{renderGroup(node)}</div>
  }
  return (
    <SplitBranchView
      branch={node}
      onResizeBranch={onResizeBranch}
      onEqualizeBranch={onEqualizeBranch}
      renderGroup={renderGroup}
    />
  )
}

function SplitBranchView({
  branch,
  onResizeBranch,
  onEqualizeBranch,
  renderGroup,
}: {
  branch: SplitBranchNode
  onResizeBranch: (branchId: string, sizes: number[]) => void
  onEqualizeBranch: (branchId: string) => void
  renderGroup: (group: EditorGroupNode) => ReactNode
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const isHorizontal = branch.direction === "horizontal"
  const sizes = normalizeSizes(branch.sizes, branch.children.length)
  const [resizing, setResizing] = useState(false)
  const initialGhostOffsetRef = useRef(0)

  const handleSashPointerDown = (index: number, event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const totalPx = isHorizontal ? rect.width : rect.height
    if (totalPx <= 0) return

    const startCoord = isHorizontal ? event.clientX : event.clientY
    const startSizes = [...sizes]
    let latestSizes = startSizes
    const pairTotal = startSizes[index] + startSizes[index + 1]
    const minPct = Math.min(pairTotal / 2, (MIN_PANE_PX / totalPx) * 100)
    const offsetBeforePct = startSizes.slice(0, index).reduce((sum, n) => sum + n, 0)
    initialGhostOffsetRef.current = ((offsetBeforePct + startSizes[index]) / 100) * totalPx

    const positionGhost = (splitBoundaryPct: number) => {
      const ghost = ghostRef.current
      if (!ghost) return
      const px = (splitBoundaryPct / 100) * totalPx
      ghost.style.transform = isHorizontal ? `translate3d(${px}px, 0, 0)` : `translate3d(0, ${px}px, 0)`
    }

    setResizing(true)
    document.body.style.userSelect = "none"
    document.body.style.cursor = isHorizontal ? "col-resize" : "row-resize"

    const onMove = (moveEvent: PointerEvent) => {
      const currentCoord = isHorizontal ? moveEvent.clientX : moveEvent.clientY
      const deltaPct = ((currentCoord - startCoord) / totalPx) * 100
      const nextA = Math.max(minPct, Math.min(pairTotal - minPct, startSizes[index] + deltaPct))
      const nextB = pairTotal - nextA
      const nextSizes = [...startSizes]
      nextSizes[index] = nextA
      nextSizes[index + 1] = nextB
      latestSizes = nextSizes
      positionGhost(offsetBeforePct + nextA)
    }

    const onUp = () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      document.body.style.userSelect = ""
      document.body.style.cursor = ""
      setResizing(false)
      onResizeBranch(branch.id, latestSizes)
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden",
        isHorizontal ? "flex-row" : "flex-col",
      )}
    >
      {branch.children.map((child, index) => (
        <Fragment key={child.id}>
          <div
            style={{ flexGrow: sizes[index], flexShrink: 1, flexBasis: 0 }}
            className="flex min-h-0 min-w-0 overflow-hidden"
          >
            <SplitNodeView
              node={child}
              onResizeBranch={onResizeBranch}
              onEqualizeBranch={onEqualizeBranch}
              renderGroup={renderGroup}
            />
          </div>
          {index < branch.children.length - 1 && (
            <div
              role="separator"
              aria-orientation={isHorizontal ? "vertical" : "horizontal"}
              onPointerDown={(event) => handleSashPointerDown(index, event)}
              onDoubleClick={() => onEqualizeBranch(branch.id)}
              title="Drag to resize · Double-click to reset"
              className={cn(
                "group relative z-20 shrink-0 bg-border/80 hover:bg-primary/60",
                isHorizontal ? "w-px cursor-col-resize" : "h-px cursor-row-resize",
              )}
            >
              <div
                className={cn(
                  "absolute group-hover:bg-primary/25",
                  isHorizontal ? "-inset-x-[3px] inset-y-0" : "-inset-y-[3px] inset-x-0",
                )}
              />
            </div>
          )}
        </Fragment>
      ))}
      {resizing && (
        <>
          <div className="fixed inset-0 z-40" />
          <div
            ref={ghostRef}
            style={{
              transform: isHorizontal
                ? `translate3d(${initialGhostOffsetRef.current}px, 0, 0)`
                : `translate3d(0, ${initialGhostOffsetRef.current}px, 0)`,
            }}
            className={cn(
              "pointer-events-none absolute left-0 top-0 z-50 bg-primary will-change-transform",
              isHorizontal ? "h-full w-[2px]" : "h-[2px] w-full",
            )}
          />
        </>
      )}
    </div>
  )
}
