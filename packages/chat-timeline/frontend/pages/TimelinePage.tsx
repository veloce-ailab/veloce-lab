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
  actorId?: string
  receiverId?: string
  parentOperationId?: string
  attributes?: Record<string, string | number | boolean>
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
  actors?: Array<{ id: string; label: string; kind: string }>
  entries: TimelineEntry[]
}

type FilterTab = "all" | "llm" | "operation" | "tool" | "reasoning" | "subagent" | "external" | "error"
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

function waterfallLane(entry: TimelineEntry): 0 | 1 | 2 {
  if (entry.kind === "llm" || entry.category === "reasoning") return 1
  if (
    entry.category === "context.inject" ||
    entry.source === "user" ||
    entry.source === "external" ||
    entry.source === "system" ||
    entry.source === "plugin"
  ) {
    // Plugin/external tool calls still belong to the tools lane.
    if (entry.category === "tool_call" || entry.category.startsWith("tool.") || entry.category === "job.output") {
      return 2
    }
    return 0
  }
  return 2
}

function waterfallBlockColor(entry: TimelineEntry): string {
  if (entry.status === "failed" || entry.status === "error") return "bg-rose-500"
  if (entry.status === "running" || entry.status === "queued") return "bg-sky-400 animate-pulse"
  const lane = waterfallLane(entry)
  if (lane === 0) {
    return entry.category === "context.inject" ? "bg-emerald-500" : "bg-blue-400"
  }
  if (lane === 1) {
    return entry.category === "reasoning" ? "bg-violet-400" : "bg-purple-500"
  }
  return "bg-amber-500"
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
  const [actorFilter, setActorFilter] = useState<string>("all")
  const [receiverFilter, setReceiverFilter] = useState<string>("all")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [search, setSearch] = useState("")
  const [selectedEntryId, setSelectedEntryId] = useState<string>("")
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("headers")
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [windowRange, setWindowRange] = useState<[number, number]>([0, 1])
  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragStateRef = useRef<{
    mode: "move" | "left" | "right" | "create"
    startX: number
    startRange: [number, number]
    anchorRatio: number
    moved: boolean
  } | null>(null)
  const [isBrushing, setIsBrushing] = useState(false)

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
    setWindowRange([0, 1])
    void loadTimeline(selectedSessionId)
  }, [selectedSessionId, loadTimeline])

  useEffect(() => {
    setWindowRange([0, 1])
  }, [selectedRunId, filterTab, actorFilter, receiverFilter, statusFilter, search])

  const hasActiveRun = useMemo(
    () => (timeline?.runs ?? []).some((run) => run.status === "running" || run.status === "queued"),
    [timeline],
  )

  useEffect(() => {
    if (!autoRefresh || !selectedSessionId || !hasActiveRun) return
    const timer = window.setInterval(() => { void loadTimeline(selectedSessionId, true) }, 2000)
    return () => window.clearInterval(timer)
  }, [autoRefresh, selectedSessionId, hasActiveRun, loadTimeline])

  const receiverOptions = useMemo(() => {
    const set = new Set<string>()
    for (const entry of timeline?.entries ?? []) {
      if (entry.receiverId) set.add(entry.receiverId)
    }
    return Array.from(set).sort()
  }, [timeline])

  const filteredEntries = useMemo(() => {
    const all = timeline?.entries ?? []
    const tokens = search.trim().split(/\s+/).filter(Boolean)
    return all.filter((entry) => {
      if (selectedRunId !== "all" && entry.runId !== selectedRunId) return false
      if (actorFilter !== "all" && (entry.actorId || "main") !== actorFilter) return false
      if (receiverFilter !== "all" && (entry.receiverId || "") !== receiverFilter) return false
      if (statusFilter !== "all" && entry.status !== statusFilter) return false
      if (filterTab === "llm" && entry.kind !== "llm") return false
      if (filterTab === "operation" && entry.kind !== "operation") return false
      if (filterTab === "tool" && !(entry.category === "tool_call" || entry.category.startsWith("tool."))) return false
      if (filterTab === "reasoning" && entry.category !== "reasoning") return false
      if (filterTab === "subagent" && entry.source !== "subagent" && !String(entry.actorId || "").startsWith("sub-")) return false
      if (filterTab === "external" && !["external", "system", "plugin", "subagent"].includes(entry.source)) return false
      if (filterTab === "error" && !["failed", "error", "cancelled"].includes(entry.status)) return false
      if (tokens.length === 0) return true
      const haystack = `${entry.name} ${entry.category} ${entry.source} ${entry.sourceId || ""} ${entry.actorId || ""} ${entry.receiverId || ""} ${entry.id} ${JSON.stringify(entry.attributes || {})} ${JSON.stringify(entry.raw || "")}`.toLowerCase()
      return tokens.every((tok) => {
        const eqIdx = tok.indexOf("=")
        if (eqIdx > 0) {
          const key = tok.slice(0, eqIdx).toLowerCase()
          const val = tok.slice(eqIdx + 1).toLowerCase()
          if (key === "actor" || key === "actorid") return String(entry.actorId || "").toLowerCase().includes(val)
          if (key === "receiver" || key === "receiverid") return String(entry.receiverId || "").toLowerCase().includes(val)
          if (key === "source") return String(entry.source || "").toLowerCase().includes(val)
          if (key === "status") return String(entry.status || "").toLowerCase().includes(val)
          if (key === "type" || key === "category") return String(entry.category || "").toLowerCase().includes(val)
          const attrMatch = Object.entries(entry.attributes || {}).some(
            ([k, v]) => k.toLowerCase() === key && String(v).toLowerCase().includes(val),
          )
          if (attrMatch) return true
        }
        return haystack.includes(tok.toLowerCase())
      })
    })
  }, [timeline, selectedRunId, filterTab, actorFilter, receiverFilter, statusFilter, search])

  const isWindowZoomed = windowRange[0] > 0.001 || windowRange[1] < 0.999

  const windowedRangeIndices = useMemo(() => {
    const total = filteredEntries.length
    if (total === 0) return { startIdx: 0, endIdx: 0 }
    const startIdx = Math.min(total - 1, Math.max(0, Math.floor(windowRange[0] * total)))
    const endIdx = Math.min(total, Math.max(startIdx + 1, Math.ceil(windowRange[1] * total)))
    return { startIdx, endIdx }
  }, [filteredEntries.length, windowRange])

  const windowedEntries = useMemo(
    () => filteredEntries.slice(windowedRangeIndices.startIdx, windowedRangeIndices.endIdx),
    [filteredEntries, windowedRangeIndices],
  )

  useEffect(() => {
    if (!isBrushing) return
    const minSpan = filteredEntries.length > 0 ? Math.max(0.02, 1 / filteredEntries.length) : 0.05
    const onMove = (event: PointerEvent) => {
      const state = dragStateRef.current
      const track = trackRef.current
      if (!state || !track) return
      const rect = track.getBoundingClientRect()
      if (rect.width <= 0) return
      if (Math.abs(event.clientX - state.startX) > 3) state.moved = true
      const dxRatio = (event.clientX - state.startX) / rect.width
      const [s, e] = state.startRange
      if (state.mode === "move") {
        const span = e - s
        let nextS = Math.max(0, Math.min(1 - span, s + dxRatio))
        setWindowRange([nextS, nextS + span])
      } else if (state.mode === "left") {
        const nextS = Math.max(0, Math.min(e - minSpan, s + dxRatio))
        setWindowRange([nextS, e])
      } else if (state.mode === "right") {
        const nextE = Math.min(1, Math.max(s + minSpan, e + dxRatio))
        setWindowRange([s, nextE])
      } else if (state.mode === "create" && state.moved) {
        const curRatio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
        const left = Math.min(state.anchorRatio, curRatio)
        const right = Math.max(state.anchorRatio, curRatio)
        setWindowRange([left, Math.max(right, Math.min(1, left + minSpan))])
      }
    }
    const onUp = () => {
      dragStateRef.current = null
      setIsBrushing(false)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
  }, [isBrushing, filteredEntries.length])

  const beginBrush = (mode: "move" | "left" | "right" | "create", event: React.PointerEvent) => {
    const track = trackRef.current
    if (!track || filteredEntries.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    const rect = track.getBoundingClientRect()
    const anchorRatio = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0
    dragStateRef.current = { mode, startX: event.clientX, startRange: windowRange, anchorRatio, moved: false }
    setIsBrushing(true)
  }

  const handleTrackWheel = (event: React.WheelEvent) => {
    const track = trackRef.current
    if (!track || filteredEntries.length === 0) return
    event.preventDefault()
    const rect = track.getBoundingClientRect()
    const cursor = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0.5
    const [s, e] = windowRange
    const span = e - s
    const factor = event.deltaY > 0 ? 1.18 : 0.85
    const minSpan = Math.max(0.02, 1 / filteredEntries.length)
    const nextSpan = Math.max(minSpan, Math.min(1, span * factor))
    const anchorInWindow = span > 0 ? Math.max(0, Math.min(1, (cursor - s) / span)) : 0.5
    let nextS = cursor - anchorInWindow * nextSpan
    let nextE = nextS + nextSpan
    if (nextS < 0) { nextS = 0; nextE = nextSpan }
    if (nextE > 1) { nextE = 1; nextS = 1 - nextSpan }
    setWindowRange([Math.max(0, nextS), Math.min(1, nextE)])
  }

  const selectedEntry = useMemo(
    () => windowedEntries.find((e) => e.id === selectedEntryId) ?? filteredEntries.find((e) => e.id === selectedEntryId) ?? (timeline?.entries ?? []).find((e) => e.id === selectedEntryId),
    [windowedEntries, filteredEntries, timeline, selectedEntryId],
  )

  // Compute waterfall bounds across visible windowed entries.
  const bounds = useMemo(() => {
    if (windowedEntries.length === 0) return { minStart: 0, maxEnd: 1, span: 1 }
    let minStart = Infinity
    let maxEnd = -Infinity
    for (const entry of windowedEntries) {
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
  }, [windowedEntries])

  const stats = useMemo(() => {
    let llmCount = 0
    let opCount = 0
    let inTokens = 0
    let outTokens = 0
    for (const entry of windowedEntries) {
      if (entry.kind === "llm") {
        llmCount += 1
        inTokens += entry.tokens?.input ?? 0
        outTokens += entry.tokens?.output ?? 0
      } else {
        opCount += 1
      }
    }
    return { llmCount, opCount, inTokens, outTokens }
  }, [windowedEntries])

  const filters: Array<{ id: FilterTab; label: string }> = [
    { id: "all", label: zh ? "全部" : "All" },
    { id: "llm", label: "LLM" },
    { id: "operation", label: "Operation" },
    { id: "tool", label: zh ? "工具" : "Tool" },
    { id: "reasoning", label: zh ? "思考" : "Reasoning" },
    { id: "subagent", label: zh ? "子代理" : "Sub-agent" },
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

        <div className="relative min-w-[150px] flex-1 max-w-xs">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={zh ? "过滤名称 / key=value（如 receiverId=main）..." : "Filter name or key=value (e.g. receiverId=main)..."}
            className="h-7 pl-7 text-xs"
          />
        </div>

        {(timeline?.actors?.length ?? 0) > 1 && (
          <select
            value={actorFilter}
            onChange={(e) => setActorFilter(e.target.value)}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
            title={zh ? "按执行者 (actorId) 筛选" : "Filter by actorId"}
          >
            <option value="all">{zh ? "全部执行者" : "All actors"}</option>
            {(timeline?.actors ?? []).map((actor) => (
              <option key={actor.id} value={actor.id}>
                {actor.kind === "main" ? (zh ? "主助理 (main)" : "Main (main)") : `${zh ? "子代理" : "Sub"}: ${actor.label}`}
              </option>
            ))}
          </select>
        )}

        {receiverOptions.length > 0 && (
          <select
            value={receiverFilter}
            onChange={(e) => setReceiverFilter(e.target.value)}
            className="h-7 max-w-[150px] rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
            title={zh ? "按接收方 (receiverId) 筛选" : "Filter by receiverId"}
          >
            <option value="all">{zh ? "全部接收方" : "All receivers"}</option>
            {receiverOptions.map((rec) => (
              <option key={rec} value={rec}>{rec}</option>
            ))}
          </select>
        )}

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none"
          title={zh ? "按状态筛选" : "Filter by status"}
        >
          <option value="all">{zh ? "全部状态" : "All status"}</option>
          <option value="completed">{zh ? "已完成" : "completed"}</option>
          <option value="running">{zh ? "运行中" : "running"}</option>
          <option value="failed">{zh ? "失败" : "failed"}</option>
          <option value="cancelled">{zh ? "已取消" : "cancelled"}</option>
        </select>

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

      {/* Compact Top 3-Lane Waterfall Overview with F12-style Sliding Window Brush */}
      <div className="flex shrink-0 flex-col border-b border-border bg-muted/20 select-none">
        <div className="flex items-stretch">
          <div className="flex shrink-0 flex-col justify-around border-r border-border/70 bg-muted/35 px-2.5 py-1.5 text-[11px] leading-none text-muted-foreground">
            <span className="flex h-4 items-center">{zh ? "输入" : "Input"}</span>
            <span className="flex h-4 items-center">{zh ? "模型" : "Model"}</span>
            <span className="flex h-4 items-center">{zh ? "工具" : "Tools"}</span>
          </div>
          <div
            ref={trackRef}
            onPointerDown={(e) => beginBrush("create", e)}
            onDoubleClick={() => setWindowRange([0, 1])}
            onWheel={handleTrackWheel}
            className="relative flex min-w-0 flex-1 cursor-crosshair items-stretch overflow-hidden px-1 py-1.5"
            title={zh ? "拖拽框选滑动窗口 · 滚轮缩放 · 双击重置" : "Drag to brush window · Wheel to zoom · Double-click to reset"}
          >
            {filteredEntries.length === 0 ? (
              <div className="flex h-12 items-center px-2 text-[11px] text-muted-foreground">
                {zh ? "暂无事件" : "No events"}
              </div>
            ) : (
              <>
                <div className="flex w-full items-stretch">
                  {filteredEntries.map((entry, idx) => {
                    const lane = waterfallLane(entry)
                    const selected = entry.id === selectedEntry?.id
                    const newRun = idx > 0 && filteredEntries[idx - 1].runId !== entry.runId
                    const tooltip = `#${idx + 1} ${entry.name}\n${entry.category} · ${entry.status} · ${formatDuration(entry.durationMs)}`
                    return (
                      <div
                        key={entry.id}
                        title={tooltip}
                        onClick={(e) => {
                          if (dragStateRef.current?.moved) return
                          e.stopPropagation()
                          setSelectedEntryId(entry.id)
                          document.getElementById(`timeline-row-${entry.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
                        }}
                        className={cn(
                          "group flex min-w-[3px] flex-1 max-w-5 flex-col justify-around transition-colors hover:bg-muted/60",
                          newRun && "border-l border-border/80",
                          selected && "bg-primary/15",
                        )}
                      >
                        {[0, 1, 2].map((row) => (
                          <span key={row} className="flex h-4 items-center justify-center px-[1px]">
                            {lane === row && (
                              <span
                                className={cn(
                                  "h-2.5 w-full max-w-[10px] min-w-[2px] rounded-[2px]",
                                  waterfallBlockColor(entry),
                                  selected && "ring-2 ring-primary ring-offset-1 ring-offset-background",
                                )}
                              />
                            )}
                          </span>
                        ))}
                      </div>
                    )
                  })}
                </div>

                {/* Left & Right Dimmed Curtains outside the sliding window */}
                <div
                  className="pointer-events-none absolute inset-y-0 left-0 bg-background/65 backdrop-blur-[0.5px]"
                  style={{ width: `${windowRange[0] * 100}%` }}
                />
                <div
                  className="pointer-events-none absolute inset-y-0 right-0 bg-background/65 backdrop-blur-[0.5px]"
                  style={{ width: `${(1 - windowRange[1]) * 100}%` }}
                />

                {/* Active Sliding Window Frame (draggable pan + left/right resize handles) */}
                <div
                  className={cn(
                    "absolute inset-y-0 border-x-2 border-primary/80 bg-primary/5",
                    isBrushing ? "cursor-grabbing" : "cursor-grab",
                  )}
                  style={{
                    left: `${windowRange[0] * 100}%`,
                    width: `${Math.max(0.5, (windowRange[1] - windowRange[0]) * 100)}%`,
                  }}
                  onPointerDown={(e) => {
                    // Only pan if user drags the window itself when zoomed; when full [0,1], let track create-brush work.
                    if (isWindowZoomed) beginBrush("move", e)
                  }}
                >
                  {/* Left Resize Handle */}
                  <div
                    role="slider"
                    aria-label={zh ? "调整窗口起点" : "Resize window start"}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(windowRange[0] * 100)}
                    onPointerDown={(e) => beginBrush("left", e)}
                    className="absolute inset-y-0 -left-1.5 z-10 flex w-3 cursor-ew-resize items-start justify-center pt-0.5"
                  >
                    <span className="h-3 w-1.5 rounded-sm bg-primary/90 shadow-xs" />
                  </div>
                  {/* Right Resize Handle */}
                  <div
                    role="slider"
                    aria-label={zh ? "调整窗口终点" : "Resize window end"}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(windowRange[1] * 100)}
                    onPointerDown={(e) => beginBrush("right", e)}
                    className="absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-ew-resize items-start justify-center pt-0.5"
                  >
                    <span className="h-3 w-1.5 rounded-sm bg-primary/90 shadow-xs" />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
        {isWindowZoomed && filteredEntries.length > 0 && (
          <div className="flex items-center justify-between border-t border-border/50 bg-muted/30 px-2.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
            <span>
              {zh ? "滑动窗口" : "Window"}: #{windowedRangeIndices.startIdx + 1} – #{windowedRangeIndices.endIdx} ({windowedEntries.length} / {filteredEntries.length})
            </span>
            <button
              type="button"
              onClick={() => setWindowRange([0, 1])}
              className="rounded px-1.5 py-0.5 text-primary hover:bg-muted"
            >
              {zh ? "重置窗口" : "Reset window"}
            </button>
          </div>
        )}
      </div>

      {/* Main DevTools Split View: side-by-side when wide, stacked top/bottom when narrow */}
      <div className={cn("flex min-h-0 flex-1 overflow-hidden", isWide ? "flex-row" : "flex-col")}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Table Header */}
          <div className={cn(
            "grid items-center border-b border-border bg-muted/40 px-2 py-1.5 font-mono text-[11px] font-medium text-muted-foreground select-none",
            isCompact
              ? "grid-cols-[minmax(120px,1fr)_56px_64px]"
              : "grid-cols-[minmax(200px,2.4fr)_84px_124px_104px_96px_76px]",
          )}>
            <div className="truncate px-1">{zh ? "名称" : "Name"}</div>
            <div className="truncate px-1">{zh ? "状态" : "Status"}</div>
            {!isCompact && <div className="truncate px-1">{zh ? "类型" : "Type"}</div>}
            {!isCompact && <div className="truncate px-1">{zh ? "发起方" : "Source"}</div>}
            {!isCompact && <div className="truncate px-1 text-right">{zh ? "大小/Tok" : "Size/Tok"}</div>}
            <div className="truncate px-1 text-right">{zh ? "耗时" : "Time"}</div>
          </div>

          {/* Table Body */}
          <div className="flex-1 overflow-y-auto font-mono text-xs">
            {windowedEntries.length === 0 ? (
              <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
                {loading
                  ? (zh ? "正在加载时间线..." : "Loading timeline...")
                  : (zh ? "当前会话暂无运行记录" : "No timeline records for this session yet.")}
              </div>
            ) : (
              windowedEntries.map((entry, idx) => {
                const st = statusMeta(entry.status)
                const selected = entry.id === selectedEntry?.id
                const sizeLabel = entry.kind === "llm" && entry.tokens
                  ? `${entry.tokens.input}/${entry.tokens.output}t`
                  : formatBytes(entry.byteSize)

                return (
                  <div
                    id={`timeline-row-${entry.id}`}
                    key={entry.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedEntryId(entry.id)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setSelectedEntryId(entry.id) }}
                    className={cn(
                      "grid cursor-pointer items-center border-b border-border/40 px-2 py-1.5 transition-colors",
                      isCompact
                        ? "grid-cols-[minmax(120px,1fr)_56px_64px]"
                        : "grid-cols-[minmax(200px,2.4fr)_84px_124px_104px_96px_76px]",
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
                      ["Actor ID", selectedEntry.actorId],
                      ["Receiver ID", selectedEntry.receiverId],
                      ["Parent Op ID", selectedEntry.parentOperationId],
                      ["Started At", formatClock(selectedEntry.startedAt)],
                      ["Finished At", formatClock(selectedEntry.finishedAt)],
                      ["Duration", formatDuration(selectedEntry.durationMs)],
                      ["Payload Size", formatBytes(selectedEntry.byteSize)],
                    ]}
                  />

                  {selectedEntry.attributes && Object.keys(selectedEntry.attributes).length > 0 && (
                    <KeyValueSection
                      title={zh ? "扩展参数 (Attributes)" : "Attributes"}
                      rows={Object.entries(selectedEntry.attributes).map(([k, v]) => [k, String(v)])}
                    />
                  )}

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
        <span>
          {isWindowZoomed ? `${windowedEntries.length} / ${filteredEntries.length}` : filteredEntries.length} {zh ? "条记录" : "entries"}
        </span>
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
