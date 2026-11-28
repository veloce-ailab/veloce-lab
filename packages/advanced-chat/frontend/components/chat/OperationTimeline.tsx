import { memo, useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { ChevronDown, Loader2, Sparkles } from "lucide-react"
import {
  operationRenderersRevision,
  resolveOperationRenderer,
  subscribeOperationRenderers,
  type DashboardOperationRenderer,
  type DashboardOperationSnapshot,
} from "@velocelab/dashboard/frontend"
import { cn } from "@/lib/utils"
import { Collapse } from "./Collapse"

export interface OperationGroupProps {
  operations: DashboardOperationSnapshot[]
  language: string
  expanded?: boolean
  /** Optional header content rendered above the collapsible trigger (e.g. FileEditCard). */
  headerSlot?: ReactNode
  /** Optional inline actions rendered underneath a specific operation row (e.g. approval controls). */
  renderRowActions?: (operation: DashboardOperationSnapshot) => ReactNode
  /** Optional collapsed-state footer content (e.g. pending approval banner when group is collapsed). */
  collapsedFooter?: ReactNode
}

function isBusyStatus(status: string) {
  return status === "running" || status === "queued" || status === "pending"
}

function isApprovalStatus(status: string) {
  return status === "pending_approval" || status === "approval_required"
}

function isFailedStatus(status: string) {
  return status === "failed" || status === "error" || status === "invalid_arguments" || status === "missing" || status === "cancelled"
}

function statusBadgeText(status: string, language: string): string {
  const zh = language === "zh"
  if (isApprovalStatus(status)) return zh ? "等待审批" : "Approval required"
  if (status === "running") return zh ? "运行中" : "Running"
  if (status === "queued" || status === "pending") return zh ? "排队中" : "Queued"
  if (status === "cancelled") return zh ? "已取消" : "Cancelled"
  if (isFailedStatus(status)) return zh ? "失败" : "Failed"
  return ""
}

function formatFallbackJson(value: unknown): string {
  if (value === undefined) return ""
  if (typeof value === "string") return value
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}

function groupSummaryText(
  operations: DashboardOperationSnapshot[],
  renderers: Array<DashboardOperationRenderer | undefined>,
  language: string,
  busy: boolean,
): string {
  const zh = language === "zh"
  const labels = [...new Set(operations.map((op, index) => {
    const renderer = renderers[index]
    if (renderer?.groupLabel) return renderer.groupLabel(op, language)
    if (renderer?.categoryLabel) return renderer.categoryLabel(op, language)
    return op.type
  }).filter(Boolean))]
  if (labels.length === 0) return zh ? "执行操作" : "Operations"
  if (busy) return zh ? `正在处理：${labels.join("、")}` : `Working: ${labels.join(", ")}`
  return zh ? `已${labels.join("、")}` : labels.join(", ")
}

function FallbackOperationDetail({
  operation,
  language,
  open,
}: {
  operation: DashboardOperationSnapshot
  language: string
  open: boolean
}) {
  const zh = language === "zh"
  const inputText = formatFallbackJson(operation.input)
  const outputText = formatFallbackJson(operation.output)
  return (
    <Collapse open={open} className="mb-2 ml-6">
      {inputText && (
        <>
          <div className="mt-2 text-[11px] font-medium text-muted-foreground">{zh ? "输入" : "Input"}</div>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-xs">{inputText}</pre>
        </>
      )}
      {outputText && (
        <>
          <div className="mt-2 text-[11px] font-medium text-muted-foreground">{zh ? "输出" : "Output"}</div>
          <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">{outputText}</pre>
        </>
      )}
      {operation.error && (
        <div className="mt-2 rounded bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">{operation.error}</div>
      )}
    </Collapse>
  )
}

const OperationRow = memo(function OperationRow({
  operation,
  renderer,
  language,
  actions,
}: {
  operation: DashboardOperationSnapshot
  renderer?: DashboardOperationRenderer
  language: string
  actions?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const busy = isBusyStatus(operation.status)
  const approval = isApprovalStatus(operation.status)
  const failed = isFailedStatus(operation.status)
  const Icon = busy ? Loader2 : (renderer?.icon ?? Sparkles)
  const category = renderer ? renderer.categoryLabel(operation, language) : operation.type
  const summary = renderer?.summaryText ? renderer.summaryText(operation, language) : (operation.title ?? "")
  const meta = renderer?.metaLabels ? renderer.metaLabels(operation, language) : (operation.meta ?? [])
  const badge = (busy || approval || failed) ? statusBadgeText(operation.status, language) : ""
  const isDialog = renderer?.detailMode === "dialog"
  const Detail = renderer?.DetailComponent
  const tooltip = [category, ...meta, summary].filter(Boolean).join(" · ")

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title={tooltip}
        aria-expanded={isDialog ? undefined : open}
        aria-haspopup={isDialog ? "dialog" : undefined}
        className="group flex min-h-8 w-full min-w-0 items-center gap-2 rounded py-1 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon size={16} className={cn("shrink-0", busy && "animate-spin", failed && "text-destructive")} />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-foreground/85">{category}</span>
          {meta.map((chip, index) => (
            <span key={`${operation.id}-meta-${index}`} className="text-muted-foreground">
              <span className="mx-1.5 opacity-60">·</span>
              <span>{chip}</span>
            </span>
          ))}
          {summary && (
            <span className={cn("text-muted-foreground", isDialog && "decoration-muted-foreground/40 underline-offset-4 group-hover:underline")}>
              <span className="mx-1.5 opacity-60">·</span>
              <span>{summary}</span>
            </span>
          )}
        </span>
        {badge && (
          <span className={cn("shrink-0 text-[11px]", failed ? "text-destructive" : "text-muted-foreground")}>
            {badge}
          </span>
        )}
      </button>
      {actions}
      {Detail ? (
        <Detail operation={operation} language={language} open={open} onOpenChange={setOpen} />
      ) : (
        <FallbackOperationDetail operation={operation} language={language} open={open} />
      )}
    </div>
  )
})

export const OperationGroup = memo(function OperationGroup({
  operations,
  language,
  expanded = false,
  headerSlot,
  renderRowActions,
  collapsedFooter,
}: OperationGroupProps) {
  const [open, setOpen] = useState(expanded)
  useEffect(() => setOpen(expanded), [expanded])
  // Re-render automatically if a plugin registers a new operation renderer at runtime.
  useSyncExternalStore(subscribeOperationRenderers, operationRenderersRevision, operationRenderersRevision)

  if (operations.length === 0) return null

  const renderers = operations.map((op) => resolveOperationRenderer(op))
  const busy = operations.some((op) => isBusyStatus(op.status) || isApprovalStatus(op.status))
  const HeaderIcon = busy ? Loader2 : (renderers[0]?.icon ?? Sparkles)
  const summary = groupSummaryText(operations, renderers, language, busy)

  return (
    <div className="my-1 min-w-0 text-muted-foreground">
      {headerSlot}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex max-w-full items-center gap-2 rounded py-1.5 text-left text-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HeaderIcon size={16} className={cn("shrink-0", busy && "animate-spin")} />
        <span className="min-w-0 truncate">{summary}</span>
        <ChevronDown
          size={15}
          className={cn("shrink-0 transition-transform duration-200 motion-reduce:transition-none", !open && "-rotate-90")}
        />
      </button>
      <Collapse open={open} className="mt-1">
        <div className={cn("space-y-0.5", operations.length > 8 && "max-h-96 overflow-y-auto overscroll-contain pr-2")}>
          {operations.map((operation, index) => (
            <OperationRow
              key={operation.id}
              operation={operation}
              renderer={renderers[index]}
              language={language}
              actions={renderRowActions?.(operation)}
            />
          ))}
        </div>
      </Collapse>
      {!open && collapsedFooter}
    </div>
  )
})
