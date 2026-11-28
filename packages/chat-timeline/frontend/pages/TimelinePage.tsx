import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  Activity,
  Brain,
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  ListChecks,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
  X,
} from "lucide-react"
import { api, Button, cn, Input, useI18n } from "@velocelab/dashboard/frontend"

interface SessionItem {
  id: string
  title: string
  model_name: string
  run_mode: string
  updated_at: string
  run_count: number
  active: boolean
}

interface FormatInspection {
  kind: string
  byteSize: number
  summary: string
  fields?: Array<{ key: string; type: string }>
}

interface OperationSnapshotData {
  id: string
  type: string
  source: string
  sourceId?: string
  round: number
  status: string
  title?: string
  meta?: string[]
  input?: unknown
  output?: unknown
  error?: string
  createdAt?: string
  updatedAt?: string
}

interface TimelineEntry {
  id: string
  runId: string
  round: number
  kind: "llm" | "operation"
  name: string
  category: string
  status: string
  source: string
  sourceId?: string
  startedAt: string
  finishedAt?: string
  durationMs: number
  byteSize: number
  tokens?: { input: number; output: number; cached: number }
  llm?: {
    model: string
    channelType: string
    stream: boolean
    firstTokenMs?: number
    finishReason?: string
    messageCount?: number
    toolCount?: number
    contentLength?: number
    toolCallCount?: number
    reasoningLength?: number
    error?: string
  }
  operation?: {
    snapshot: OperationSnapshotData
    registered: boolean
    definitionDescription?: string
    inputFormat: FormatInspection
    outputFormat: FormatInspection
  }
  raw: unknown
}

interface RunSummary {
  id: string
  status: string
  mode: string
  current_round: number
  tool_calls: number
  first_token_ms: number
  started_at: string
  finished_at: string | null
  error_message: string
}

interface TimelineResponse {
  session: { id: string; title: string; model_name: string; run_mode: string; updated_at: string }
  registered_operations: Array<{ type: string; description: string }>
  runs: RunSummary[]
  entries: TimelineEntry[]
}

type FilterTab = "all" | "llm" | "operation" | "tool" | "reasoning" | "external" | "error"
type InspectorTab = "headers" | "payload" | "response" | "raw"

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms"
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatClock(iso?: string): string {
  if (!iso) return "-"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) +
    "." + String(d.getMilliseconds()).padStart(3, "0")
}

function prettyJson(value: unknown): string {
  if (value === undefined) return "undefined"
  if (typeof value === "string") {
    const trimmed = value.trim()
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try { return JSON.stringify(JSON.parse(trimmed), null, 2) } catch { return value }
    }
    return value
  }
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}

function statusMeta(status: string) {
  if (status === "completed" || status === "ok") return { label: "200", text: "completed", cls: "text-emerald-600 dark:text-emerald-400" }
  if (status === "running" || status === "queued") return { label: "102", text: status, cls: "text-sky-600 dark:text-sky-400" }
  if (status === "pending_approval" || status === "approval_required") return { label: "202", text: "approval", cls: "text-amber-600 dark:text-amber-400" }
  if (status === "cancelled") return { label: "499", text: "cancelled", cls: "text-muted-foreground" }
  return { label: "500", text: status || "failed", cls: "text-rose-600 dark:text-rose-400" }
}

function waterfallColor(entry: TimelineEntry): string {
  if (entry.status === "failed" || entry.status === "error") return "bg-rose-500/85"
  if (entry.kind === "llm") return "bg-violet-500/85"
  if (entry.category === "reasoning") return "bg-amber-500/85"
  if (entry.category === "context.inject") return "bg-emerald-500/85"
  if (entry.category === "job.output") return "bg-cyan-500/85"
  if (entry.category === "tool_call" || entry.category.startsWith("tool.")) return "bg-blue-500/85"
  return "bg-teal-500/85"
}

function EntryIcon({ entry }: { entry: TimelineEntry }) {
  if (entry.kind === "llm") return <Cpu size={13} className="shrink-0 text-violet-500" />
  if (entry.category === "reasoning") return <Brain size={13} className="shrink-0 text-amber-500" />
  if (entry.category === "context.inject") return <Download size={13} className="shrink-0 text-emerald-500" />
  if (entry.category === "job.output") return <ListChecks size={13} className="shrink-0 text-cyan-500" />
  if (entry.category === "tool_call" || entry.category.startsWith("tool.")) return <Wrench size={13} className="shrink-0 text-blue-500" />
  return <Sparkles size={13} className="shrink-0 text-teal-500" />
}

function JsonViewer({ data, emptyLabel }: { data: unknown; emptyLabel: string }) {
  const [copied, setCopied] = useState(false)
  const text = useMemo(() => (data === undefined ? "" : prettyJson(data)), [data])

  const onCopy = () => {
    if (!text) return
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(() => undefined)
  }

  if (!text) {
    return <div className="p-4 text-xs text-muted-foreground">{emptyLabel}</div>
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex items-center justify-end border-b border-border/70 bg-muted/30 px-2.5 py-1">
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {copied ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
          {copied ? "Copied" : "Copy JSON"}
        </button>
      </div>
      <pre className="flex-1 overflow-auto p-3 font-mono text-[11.5px] leading-relaxed text-foreground select-text">
        {text}
      </pre>
    </div>
  )
}

function KeyValueSection({ title, rows }: { title: string; rows: Array<[string, string | number | undefined | null]> }) {
  const visible = rows.filter(([, val]) => val !== undefined && val !== null && val !== "")
  if (visible.length === 0) return null
  return (
    <div className="border-b border-border/70 px-3 py-2.5">
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
      <dl className="space-y-1 font-mono text-[11.5px]">
        {visible.map(([key, value]) => (
          <div key={key} className="grid grid-cols-[120px_minmax(0,1fr)] gap-2">
            <dt className="truncate text-muted-foreground">{key}:</dt>
            <dd className="break-all text-foreground">{String(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function FormatSchemaBlock({ title, format }: { title: string; format: FormatInspection }) {
  return (
    <div className="border-b border-border/70 px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</span>
        <span className="font-mono text-[11px] text-muted-foreground">{format.kind} · {formatBytes(format.byteSize)}</span>
      </div>
      <div className="mb-1.5 rounded bg-muted/50 px-2 py-1 font-mono text-[11px] text-foreground break-all">
        {format.summary}
      </div>
      {format.fields && format.fields.length > 0 && (
        <div className="space-y-0.5 pl-1 font-mono text-[11px]">
          {format.fields.map((field) => (
            <div key={field.key} className="flex items-center justify-between gap-2">
              <span className="truncate text-foreground/90">{field.key}</span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{field.type}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export interface TimelinePageProps {
  sessionId?: string
  embedded?: boolean
}

export default function TimelinePage({ sessionId: propSessionId, embedded = false }: TimelinePageProps = {}) {
  const { sessionId: routeSessionId } = useParams<{ sessionId?: string }>()
  const navigate = useNavigate()
  const { language } = useI18n()
  const zh = language === "zh"
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(960)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = () => setContainerWidth(el.clientWidth || 960)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const isWide = containerWidth >= 760
  const isCompact = containerWidth < 520

  const [sessions, setSessions] = useState<SessionItem[]>([])
  const [selectedSessionId, setSelectedSessionId] = useState<string>(propSessionId || routeSessionId || "")
  const [selectedRunId, setSelectedRunId] = useState<string>("all")
  const [timeline, setTimeline] = useState<TimelineResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [filterTab, setFilterTab] = useState<FilterTab>("all")
  const [search, setSearch] = useState("")
  const [selectedEntryId, setSelectedEntryId] = useState<string>("")
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("headers")
  const [autoRefresh, setAutoRefresh] = useState(true)

  const loadSessions = useCallback(async () => {
    try {
      const res = await api.get<{ sessions: SessionItem[] }>("/user/chat-timeline/sessions")
      const list = res.data?.sessions ?? []
      setSessions(list)
      if (!propSessionId && !routeSessionId && !selectedSessionId && list.length > 0) {
        setSelectedSessionId(list[0].id)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [propSessionId, routeSessionId, selectedSessionId])

  const loadTimeline = useCallback(async (sid: string, silent = false) => {
    if (!sid) return
    if (!silent) setLoading(true)
    setError("")
    try {
      const res = await api.get<TimelineResponse>(`/user/chat-timeline/sessions/${encodeURIComponent(sid)}`)
      setTimeline(res.data)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!embedded) void loadSessions()
  }, [embedded, loadSessions])

  useEffect(() => {
    if (propSessionId) setSelectedSessionId(propSessionId)
    else if (routeSessionId) setSelectedSessionId(routeSessionId)
  }, [propSessionId, routeSessionId])

  useEffect(() => {
    if (!selectedSessionId) return
    setSelectedRunId("all")
    setSelectedEntryId("")
    void loadTimeline(selectedSessionId)
  }, [selectedSessionId, loadTimeline])

  const hasActiveRun = useMemo(
    () => (timeline?.runs ?? []).some((run) => run.status === "running" || run.status === "queued"),
    [timeline],
  )

  useEffect(() => {
    if (!autoRefresh || !selectedSessionId || !hasActiveRun) return
    const timer = window.setInterval(() => { void loadTimeline(selectedSessionId, true) }, 2000)
    return () => window.clearInterval(timer)
  }, [autoRefresh, selectedSessionId, hasActiveRun, loadTimeline])

  const filteredEntries = useMemo(() => {
    const all = timeline?.entries ?? []
    const q = search.trim().toLowerCase()
    return all.filter((entry) => {
      if (selectedRunId !== "all" && entry.runId !== selectedRunId) return false
      if (filterTab === "llm" && entry.kind !== "llm") return false
      if (filterTab === "operation" && entry.kind !== "operation") return false
      if (filterTab === "tool" && !(entry.category === "tool_call" || entry.category.startsWith("tool."))) return false
      if (filterTab === "reasoning" && entry.category !== "reasoning") return false
      if (filterTab === "external" && !["external", "system", "plugin"].includes(entry.source)) return false
      if (filterTab === "error" && !["failed", "error", "cancelled"].includes(entry.status)) return false
      if (!q) return true
      const haystack = `${entry.name} ${entry.category} ${entry.source} ${entry.sourceId || ""} ${entry.id} ${JSON.stringify(entry.raw || "")}`.toLowerCase()
      return haystack.includes(q)
    })
  }, [timeline, selectedRunId, filterTab, search])

  const selectedEntry = useMemo(
    () => filteredEntries.find((e) => e.id === selectedEntryId) ?? (timeline?.entries ?? []).find((e) => e.id === selectedEntryId),
    [filteredEntries, timeline, selectedEntryId],
  )

  // Compute waterfall bounds across visible entries.
  const bounds = useMemo(() => {
    if (filteredEntries.length === 0) return { minStart: 0, maxEnd: 1, span: 1 }
    let minStart = Infinity
    let maxEnd = -Infinity
    for (const entry of filteredEntries) {
      const start = Date.parse(entry.startedAt)
      if (!Number.isFinite(start)) continue
      const end = entry.finishedAt && Number.isFinite(Date.parse(entry.finishedAt))
        ? Math.max(start + entry.durationMs, Date.parse(entry.finishedAt))
        : start + Math.max(entry.durationMs, 1)
      if (start < minStart) minStart = start
      if (end > maxEnd) maxEnd = end
    }
    if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) return { minStart: 0, maxEnd: 1, span: 1 }
    return { minStart, maxEnd, span: Math.max(1, maxEnd - minStart) }
  }, [filteredEntries])

  const stats = useMemo(() => {
    let llmCount = 0
    let opCount = 0
    let inTokens = 0
    let outTokens = 0
    for (const entry of filteredEntries) {
      if (entry.kind === "llm") {
        llmCount += 1
        inTokens += entry.tokens?.input ?? 0
        outTokens += entry.tokens?.output ?? 0
      } else {
        opCount += 1
      }
    }
    return { llmCount, opCount, inTokens, outTokens }
  }, [filteredEntries])

  const filters: Array<{ id: FilterTab; label: string }> = [
    { id: "all", label: zh ? "全部" : "All" },
    { id: "llm", label: "LLM" },
    { id: "operation", label: "Operation" },
    { id: "tool", label: zh ? "工具" : "Tool" },
    { id: "reasoning", label: zh ? "思考" : "Reasoning" },
    { id: "external", label: zh ? "外源/系统" : "External" },
    { id: "error", label: zh ? "错误" : "Errors" },
  ]

  return (
    <div ref={containerRef} className={cn("flex h-full min-h-0 flex-col bg-background text-foreground", embedded && "rounded-lg border border-border overflow-hidden")}>
      {/* Chrome DevTools Top Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/30 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Activity size={14} className="text-primary" />
          <span>{zh ? "时间线" : "Timeline"}</span>
        </div>

        {!embedded && (
          <select
            value={selectedSessionId}
            onChange={(e) => {
              const next = e.target.value
              setSelectedSessionId(next)
              navigate(`/chat/timeline/${encodeURIComponent(next)}`, { replace: true })
            }}
            className="h-7 max-w-[220px] rounded border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            aria-label={zh ? "选择会话" : "Select session"}
          >
            {sessions.length === 0 && <option value="">{zh ? "暂无会话" : "No sessions"}</option>}
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.active ? "● " : ""}{s.title} ({s.run_count})
              </option>
            ))}
          </select>
        )}

        {(timeline?.runs?.length ?? 0) > 1 && (
          <select
            value={selectedRunId}
            onChange={(e) => setSelectedRunId(e.target.value)}
            className="h-7 max-w-[170px] rounded border border-border bg-background px-2 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            aria-label={zh ? "筛选运行" : "Filter run"}
          >
            <option value="all">{zh ? `全部运行 (${timeline?.runs.length ?? 0})` : `All runs (${timeline?.runs.length ?? 0})`}</option>
            {timeline?.runs.map((run, idx) => (
              <option key={run.id} value={run.id}>
                Run #{idx + 1} · {run.status} ({run.id.slice(0, 8)})
              </option>
            ))}
          </select>
        )}

        <div className="relative min-w-[130px] flex-1 max-w-xs">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={zh ? "过滤名称 / 类型 / JSON..." : "Filter name, type, JSON..."}
            className="h-7 pl-7 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {filters.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterTab(tab.id)}
              className={cn(
                "rounded px-1.5 py-0.5 text-[11px] transition-colors",
                filterTab === tab.id
                  ? "bg-primary text-primary-foreground font-medium"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="h-3 w-3 accent-primary"
            />
            <span>{zh ? "自动" : "Auto"}</span>
          </label>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => { if (!embedded) void loadSessions(); if (selectedSessionId) void loadTimeline(selectedSessionId) }}
            disabled={loading}
          >
            <RefreshCw size={12} className={cn("mr-1", loading && "animate-spin")} />
            {zh ? "刷新" : "Refresh"}
          </Button>
          {!embedded && selectedSessionId && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => navigate(`/chat/session/${encodeURIComponent(selectedSessionId)}`)}
            >
              <ExternalLink size={12} className="mr-1" />
              {zh ? "回到会话" : "Open chat"}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {error}
        </div>
      )}

      {/* Main DevTools Split View: side-by-side when wide, stacked top/bottom when narrow */}
      <div className={cn("flex min-h-0 flex-1 overflow-hidden", isWide ? "flex-row" : "flex-col")}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Table Header */}
          <div className={cn(
            "grid items-center border-b border-border bg-muted/40 px-2 py-1.5 font-mono text-[11px] font-medium text-muted-foreground select-none",
            isCompact
              ? "grid-cols-[minmax(120px,1fr)_56px_64px]"
              : "grid-cols-[minmax(180px,2fr)_72px_110px_92px_88px_72px_minmax(120px,1.3fr)]",
          )}>
            <div className="truncate px-1">{zh ? "名称" : "Name"}</div>
            <div className="truncate px-1">{zh ? "状态" : "Status"}</div>
            {!isCompact && <div className="truncate px-1">{zh ? "类型" : "Type"}</div>}
            {!isCompact && <div className="truncate px-1">{zh ? "发起方" : "Source"}</div>}
            {!isCompact && <div className="truncate px-1 text-right">{zh ? "大小/Tok" : "Size/Tok"}</div>}
            <div className="truncate px-1 text-right">{zh ? "耗时" : "Time"}</div>
            {!isCompact && (
              <div className="flex items-center justify-between px-2">
                <span>{zh ? "瀑布流" : "Waterfall"}</span>
                <span className="text-[10px] opacity-70">{formatDuration(bounds.span)}</span>
              </div>
            )}
          </div>

          {/* Table Body */}
          <div className="flex-1 overflow-y-auto font-mono text-xs">
            {filteredEntries.length === 0 ? (
              <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
                {loading
                  ? (zh ? "正在加载时间线..." : "Loading timeline...")
                  : (zh ? "当前会话暂无运行记录" : "No timeline records for this session yet.")}
              </div>
            ) : (
              filteredEntries.map((entry, idx) => {
                const st = statusMeta(entry.status)
                const selected = entry.id === selectedEntry?.id
                const startMs = Date.parse(entry.startedAt)
                const offsetPct = Number.isFinite(startMs)
                  ? Math.max(0, Math.min(100, ((startMs - bounds.minStart) / bounds.span) * 100))
                  : 0
                const widthPct = Math.max(1.2, Math.min(100 - offsetPct, (Math.max(entry.durationMs, 1) / bounds.span) * 100))
                const sizeLabel = entry.kind === "llm" && entry.tokens
                  ? `${entry.tokens.input}/${entry.tokens.output}t`
                  : formatBytes(entry.byteSize)

                return (
                  <div
                    key={entry.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedEntryId(entry.id)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSelectedEntryId(entry.id) }}
                    className={cn(
                      "grid cursor-pointer items-center border-b border-border/40 px-2 py-1.5 transition-colors",
                      isCompact
                        ? "grid-cols-[minmax(120px,1fr)_56px_64px]"
                        : "grid-cols-[minmax(180px,2fr)_72px_110px_92px_88px_72px_minmax(120px,1.3fr)]",
                      idx % 2 === 1 && !selected && "bg-muted/15",
                      selected ? "bg-primary/15 text-foreground" : "hover:bg-muted/45",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-1.5 px-1">
                      <EntryIcon entry={entry} />
                      <span className="truncate font-sans text-xs font-medium" title={entry.name}>{entry.name}</span>
                    </div>
                    <div className={cn("truncate px-1 text-[11px]", st.cls)} title={entry.status}>
                      {st.label}{!isCompact && <span className="ml-1 opacity-75">{st.text}</span>}
                    </div>
                    {!isCompact && (
                      <div className="truncate px-1 text-[11px] text-muted-foreground" title={entry.category}>
                        {entry.category}
                      </div>
                    )}
                    {!isCompact && (
                      <div className="truncate px-1 text-[11px] text-muted-foreground" title={entry.sourceId ? `${entry.source}:${entry.sourceId}` : entry.source}>
                        {entry.source}{entry.sourceId ? `/${entry.sourceId}` : ""}
                      </div>
                    )}
                    {!isCompact && (
                      <div className="truncate px-1 text-right text-[11px] tabular-nums text-muted-foreground">
                        {sizeLabel}
                      </div>
                    )}
                    <div className="truncate px-1 text-right text-[11px] tabular-nums text-muted-foreground">
                      {formatDuration(entry.durationMs)}
                    </div>
                    {!isCompact && (
                      <div
                        className="relative mx-2 h-4 overflow-hidden rounded-sm bg-muted/30"
                        title={`Start: ${formatClock(entry.startedAt)} | Duration: ${formatDuration(entry.durationMs)}`}
                      >
                        <div className="pointer-events-none absolute inset-y-0 left-1/4 border-l border-border/40" />
                        <div className="pointer-events-none absolute inset-y-0 left-2/4 border-l border-border/40" />
                        <div className="pointer-events-none absolute inset-y-0 left-3/4 border-l border-border/40" />
                        <div
                          className={cn("absolute top-0.5 bottom-0.5 rounded-[2px]", waterfallColor(entry))}
                          style={{ left: `${offsetPct}%`, width: `${widthPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* Chrome DevTools Inspector Drawer */}
        {selectedEntry && (
          <aside className={cn(
            "flex flex-col bg-card",
            isWide
              ? "w-[44%] min-w-[340px] max-w-[680px] border-l border-border"
              : "h-[52%] min-h-[220px] border-t border-border",
          )}>
            {/* Inspector Tabs Header */}
            <div className="flex items-center justify-between border-b border-border bg-muted/30 px-2 py-1">
              <div className="flex items-center gap-1">
                {([
                  ["headers", zh ? "概览 (Headers)" : "Headers"],
                  ["payload", zh ? "输入 (Payload)" : "Payload"],
                  ["response", zh ? "输出 (Response)" : "Response"],
                  ["raw", "Raw JSON"],
                ] as Array<[InspectorTab, string]>).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setInspectorTab(id)}
                    className={cn(
                      "rounded px-2.5 py-1 text-xs transition-colors",
                      inspectorTab === id
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntryId("")}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={zh ? "关闭详情" : "Close inspector"}
              >
                <X size={14} />
              </button>
            </div>

            {/* Inspector Body */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {inspectorTab === "headers" && (
                <div>
                  <KeyValueSection
                    title={zh ? "通用信息 (General)" : "General"}
                    rows={[
                      ["ID", selectedEntry.id],
                      ["Run ID", selectedEntry.runId],
                      ["Kind", selectedEntry.kind],
                      ["Category / Type", selectedEntry.category],
                      ["Round", selectedEntry.round],
                      ["Status", selectedEntry.status],
                      ["Initiator", selectedEntry.sourceId ? `${selectedEntry.source} (${selectedEntry.sourceId})` : selectedEntry.source],
                      ["Started At", formatClock(selectedEntry.startedAt)],
                      ["Finished At", formatClock(selectedEntry.finishedAt)],
                      ["Duration", formatDuration(selectedEntry.durationMs)],
                      ["Payload Size", formatBytes(selectedEntry.byteSize)],
                    ]}
                  />

                  {selectedEntry.kind === "llm" && selectedEntry.llm && (
                    <KeyValueSection
                      title={zh ? "LLM 调用详情" : "LLM Round Details"}
                      rows={[
                        ["Model", selectedEntry.llm.model],
                        ["Channel Type", selectedEntry.llm.channelType],
                        ["Stream", selectedEntry.llm.stream ? "true" : "false"],
                        ["Finish Reason", selectedEntry.llm.finishReason],
                        ["First Token (TTFT)", selectedEntry.llm.firstTokenMs !== undefined ? formatDuration(selectedEntry.llm.firstTokenMs) : undefined],
                        ["Input Tokens", selectedEntry.tokens?.input],
                        ["Output Tokens", selectedEntry.tokens?.output],
                        ["Cached Tokens", selectedEntry.tokens?.cached],
                        ["Messages Count", selectedEntry.llm.messageCount],
                        ["Tools Count", selectedEntry.llm.toolCount],
                        ["Tool Calls Emitted", selectedEntry.llm.toolCallCount],
                        ["Content Length", selectedEntry.llm.contentLength],
                        ["Reasoning Length", selectedEntry.llm.reasoningLength],
                        ["Error", selectedEntry.llm.error],
                      ]}
                    />
                  )}

                  {selectedEntry.kind === "operation" && selectedEntry.operation && (
                    <>
                      <KeyValueSection
                        title={zh ? "Operation 类型与元信息" : "Operation Specification"}
                        rows={[
                          ["Operation ID", selectedEntry.operation.snapshot.id],
                          ["Operation Type", selectedEntry.operation.snapshot.type],
                          ["Registry Status", selectedEntry.operation.registered ? (zh ? "已注册 (Registered)" : "Registered") : (zh ? "动态/未注册 (Generic)" : "Dynamic / Generic")],
                          ["Definition", selectedEntry.operation.definitionDescription],
                          ["Source", selectedEntry.operation.snapshot.source],
                          ["Source ID", selectedEntry.operation.snapshot.sourceId],
                          ["Title", selectedEntry.operation.snapshot.title],
                          ["Meta Tags", selectedEntry.operation.snapshot.meta?.join(", ")],
                          ["Error", selectedEntry.operation.snapshot.error],
                        ]}
                      />
                      <FormatSchemaBlock
                        title={zh ? "输入格式 (Input Schema)" : "Input Format"}
                        format={selectedEntry.operation.inputFormat}
                      />
                      <FormatSchemaBlock
                        title={zh ? "输出格式 (Output Schema)" : "Output Format"}
                        format={selectedEntry.operation.outputFormat}
                      />
                    </>
                  )}
                </div>
              )}

              {inspectorTab === "payload" && (
                <JsonViewer
                  data={selectedEntry.kind === "operation" ? selectedEntry.operation?.snapshot.input : selectedEntry.llm}
                  emptyLabel={zh ? "该记录无输入数据" : "No payload data"}
                />
              )}

              {inspectorTab === "response" && (
                <JsonViewer
                  data={
                    selectedEntry.kind === "operation"
                      ? (selectedEntry.operation?.snapshot.error
                          ? { error: selectedEntry.operation.snapshot.error, output: selectedEntry.operation.snapshot.output }
                          : selectedEntry.operation?.snapshot.output)
                      : { tokens: selectedEntry.tokens, finishReason: selectedEntry.llm?.finishReason, error: selectedEntry.llm?.error }
                  }
                  emptyLabel={zh ? "该记录无输出数据" : "No response data"}
                />
              )}

              {inspectorTab === "raw" && (
                <JsonViewer
                  data={selectedEntry.raw}
                  emptyLabel={zh ? "无原始数据" : "No raw JSON"}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Chrome DevTools Bottom Status Bar */}
      <div className="flex flex-wrap items-center gap-4 border-t border-border bg-muted/30 px-3 py-1 font-mono text-[11px] text-muted-foreground">
        <span>{filteredEntries.length} {zh ? "条记录" : "entries"}</span>
        <span>LLM: {stats.llmCount}</span>
        <span>Operations: {stats.opCount}</span>
        <span>Tokens: {stats.inTokens} in / {stats.outTokens} out</span>
        <span>{zh ? "总跨度" : "Span"}: {formatDuration(bounds.span)}</span>
        {timeline?.registered_operations && (
          <span className="ml-auto hidden sm:inline">
            {zh ? "已注册 Operation 种类" : "Registered Op Types"}: {timeline.registered_operations.map((o) => o.type).join(", ")}
          </span>
        )}
      </div>
    </div>
  )
}
