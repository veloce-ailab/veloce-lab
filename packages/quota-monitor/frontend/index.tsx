import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  AlertCircle,
  CircleDollarSign,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react"
import { api, Badge, Button, cn, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"

interface ChannelQuotaEntry {
  id: number
  name: string
  type: string
  enabled: boolean
  supported: boolean
  available?: boolean
  balance?: number
  total?: number
  used?: number
  currency?: string
  note?: string
  checkedAt?: string
}

interface QuotaPayload {
  channels: ChannelQuotaEntry[]
  updated_at: string
}

function formatMoney(amount: number | undefined, currency?: string): string {
  if (amount === undefined || !Number.isFinite(amount)) return "—"
  const code = String(currency ?? "").toUpperCase()
  const symbol = code === "CNY" || code === "RMB" ? "¥" : code === "USD" ? "$" : code ? `${code} ` : ""
  return `${symbol}${amount.toFixed(amount >= 100 ? 2 : 4).replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m))}`
}

function QuotaStatusWidget() {
  const { language } = useI18n()
  const zh = language === "zh"
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<QuotaPayload | null>(null)
  const [error, setError] = useState("")
  const [anchorRight, setAnchorRight] = useState(12)

  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(async (refresh = false) => {
    setLoading(true)
    setError("")
    try {
      const res = await api.get<QuotaPayload>("/user/quota-monitor/balances", {
        params: refresh ? { refresh: "1" } : undefined,
      })
      setData(res.data)
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? "获取渠道额度失败" : "Failed to load channel quotas"))
    } finally {
      setLoading(false)
    }
  }, [zh])

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev
      if (next) {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (rect && typeof window !== "undefined") {
          setAnchorRight(Math.max(8, Math.round(window.innerWidth - rect.right)))
        }
        void load(false)
      }
      return next
    })
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (popupRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    window.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  const channels = data?.channels ?? []

  const popup = open ? (
    <div
      ref={popupRef}
      role="region"
      aria-label={zh ? "渠道额度监控" : "Channel Quota Monitor"}
      style={{ right: anchorRight }}
      className="fixed bottom-[30px] z-[75] flex max-h-[65vh] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl"
    >
      {/* Mini-window header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <CircleDollarSign size={14} className="text-emerald-500" />
          <span>{zh ? "渠道额度余额" : "Channel Quotas"}</span>
          {channels.length > 0 && (
            <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
              {channels.length}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            title={zh ? "立即从上游刷新余额" : "Refresh from upstream"}
            disabled={loading}
            onClick={() => void load(true)}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            title={zh ? "关闭" : "Close"}
            onClick={() => setOpen(false)}
          >
            <X size={12} />
          </Button>
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 size={14} className="animate-spin" />
            <span>{zh ? "正在向上游查询渠道额度…" : "Querying upstream balances…"}</span>
          </div>
        ) : error ? (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : channels.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            {zh ? "暂无已启用的渠道" : "No enabled channels"}
          </div>
        ) : (
          <div className="space-y-2">
            {channels.map((ch) => {
              const hasBalance = ch.supported && ch.available !== false && typeof ch.balance === "number"
              const hasProgress = hasBalance && typeof ch.total === "number" && ch.total > 0 && typeof ch.used === "number"
              const usedRatio = hasProgress ? Math.min(100, Math.max(0, (ch.used! / ch.total!) * 100)) : 0
              return (
                <div
                  key={ch.id}
                  className="rounded-lg border border-border/80 bg-card/60 px-2.5 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-block size-1.5 shrink-0 rounded-full",
                          hasBalance
                            ? "bg-emerald-500"
                            : ch.supported
                              ? "bg-amber-500"
                              : "bg-muted-foreground/40",
                        )}
                      />
                      <span className="truncate font-medium" title={ch.name}>{ch.name}</span>
                      <Badge variant="outline" className="h-4 shrink-0 px-1 font-mono text-[9px] font-normal">
                        {ch.type}
                      </Badge>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 font-mono text-xs font-semibold",
                        hasBalance ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
                      )}
                    >
                      {hasBalance ? formatMoney(ch.balance, ch.currency) : "—"}
                    </span>
                  </div>

                  {hasProgress && (
                    <div className="mt-1.5 space-y-1">
                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            usedRatio > 85 ? "bg-rose-500" : usedRatio > 60 ? "bg-amber-500" : "bg-emerald-500",
                          )}
                          style={{ width: `${usedRatio}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                        <span>{zh ? "已用" : "Used"} {formatMoney(ch.used, ch.currency)}</span>
                        <span>{zh ? "总额" : "Limit"} {formatMoney(ch.total, ch.currency)}</span>
                      </div>
                    </div>
                  )}

                  {!hasBalance && ch.note && (
                    <div className="mt-1 truncate text-[10px] text-muted-foreground" title={ch.note}>
                      {ch.note}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Footer */}
      {data?.updated_at && (
        <div className="flex shrink-0 items-center justify-between border-t border-border bg-muted/20 px-3 py-1.5 text-[10px] text-muted-foreground">
          <span>{zh ? "数据来自上游 Adapter" : "Fetched via upstream adapters"}</span>
          <span className="font-mono">{new Date(data.updated_at).toLocaleTimeString()}</span>
        </div>
      )}
    </div>
  ) : null

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        title={zh ? "渠道额度监控（点击查看余额）" : "Channel Quota Monitor"}
        className={cn(
          "inline-flex h-[26px] cursor-pointer items-center gap-1 px-2 font-mono text-[11px] leading-normal transition-colors hover:bg-current/15",
          open && "bg-current/20",
        )}
      >
        <CircleDollarSign size={13} className="shrink-0" />
      </button>
      {typeof document !== "undefined" && popup ? createPortal(popup, document.body) : null}
    </>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("statusbar.right", QuotaStatusWidget, "quota-monitor.widget", 10)
}
