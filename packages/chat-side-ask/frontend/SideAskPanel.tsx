import { useCallback, useEffect, useRef, useState } from "react"
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  Loader2,
  MessageSquareMore,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react"
import { api, Badge, Button, useI18n } from "@velocelab/dashboard/frontend"

export interface SideAskChatMessage {
  id: string
  role: "user" | "assistant"
  content: string
  created_at: string
  error?: boolean
}

interface MainSessionStatus {
  session_id: string
  title: string
  model_name: string
  run_mode: string
  run_status: "idle" | "queued" | "running" | "completed" | "failed" | "cancelled"
  active_run_count: number
  total_runs: number
  message_count: number
  elapsed_ms: number
  error_message: string
  latest_activity: string
}

interface SideAskPanelProps {
  sessionId?: string
  tabId?: string
  fallbackModel?: string
  initialMessages?: SideAskChatMessage[]
  onPersistMessages?: (messages: SideAskChatMessage[]) => void
}

function createMessageId() {
  return `sa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

function formatElapsed(ms: number): string {
  if (!ms || ms < 1000) return ""
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.floor((ms % 60_000) / 1000)
  return `${mins}m ${secs}s`
}

export default function SideAskPanel({
  sessionId,
  tabId,
  fallbackModel,
  initialMessages,
  onPersistMessages,
}: SideAskPanelProps) {
  const { language } = useI18n()
  const zh = language === "zh"
  const [messages, setMessages] = useState<SideAskChatMessage[]>(() =>
    Array.isArray(initialMessages) ? initialMessages : [],
  )
  const [input, setInput] = useState("")
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState<MainSessionStatus | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tabId)

  useEffect(() => {
    if (lastTabIdRef.current !== tabId) {
      lastTabIdRef.current = tabId
      setMessages(Array.isArray(initialMessages) ? initialMessages : [])
    }
  }, [tabId, initialMessages])

  const fetchStatus = useCallback(async () => {
    if (!sessionId) return
    setStatusLoading(true)
    try {
      const { data } = await api.get<MainSessionStatus>("/user/chat-side-ask/status", {
        params: { session_id: sessionId },
      })
      setStatus(data)
    } catch {
      // Ignore transient polling failures
    } finally {
      setStatusLoading(false)
    }
  }, [sessionId])

  useEffect(() => {
    void fetchStatus()
  }, [fetchStatus])

  const isMainActive = status?.run_status === "running" || status?.run_status === "queued"
  useEffect(() => {
    if (!sessionId) return
    const timer = window.setInterval(() => {
      void fetchStatus()
    }, isMainActive ? 2500 : 10_000)
    return () => window.clearInterval(timer)
  }, [sessionId, isMainActive, fetchStatus])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [messages.length, sending])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const effectiveModel = status?.model_name || fallbackModel || ""

  const persist = useCallback(
    (next: SideAskChatMessage[]) => {
      onPersistMessages?.(next.slice(-40))
    },
    [onPersistMessages],
  )

  const handleStop = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
  }

  const handleClear = () => {
    if (sending) handleStop()
    setMessages([])
    persist([])
  }

  const sendMessage = async (rawText?: string) => {
    const text = (rawText ?? input).trim()
    if (!text || !sessionId || sending) return
    if (rawText === undefined) setInput("")

    const userMsg: SideAskChatMessage = {
      id: createMessageId(),
      role: "user",
      content: text,
      created_at: new Date().toISOString(),
    }
    const assistantId = createMessageId()
    const assistantPlaceholder: SideAskChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      created_at: new Date().toISOString(),
    }

    const historyForApi = [...messages.filter((m) => !m.error), userMsg].map((m) => ({
      role: m.role,
      content: m.content,
    }))

    const optimistic = [...messages, userMsg, assistantPlaceholder]
    setMessages(optimistic)
    setSending(true)

    const controller = new AbortController()
    abortRef.current = controller

    let accumulated = ""
    let failedError = ""

    try {
      const response = await fetch("/api/user/chat-side-ask/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        credentials: "same-origin",
        body: JSON.stringify({
          session_id: sessionId,
          model: effectiveModel || undefined,
          messages: historyForApi,
          stream: true,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const errPayload = await response.json().catch(() => ({})) as { error?: string }
        throw new Error(errPayload.error || `HTTP ${response.status}`)
      }

      const contentType = response.headers.get("content-type") || ""
      if (contentType.includes("text/event-stream") && response.body) {
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let currentEvent = "message"

        const processBlock = (block: string) => {
          const lines = block.split(/\r?\n/)
          let eventName = currentEvent
          const dataLines: string[] = []
          for (const line of lines) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim()
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
          }
          if (!dataLines.length) return
          let payload: Record<string, unknown> = {}
          try {
            payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>
          } catch {
            return
          }
          if (eventName === "status" && payload.status && typeof payload.status === "object") {
            setStatus(payload.status as MainSessionStatus)
          } else if (eventName === "delta" && typeof payload.delta === "string") {
            accumulated += payload.delta
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m)),
            )
          } else if (eventName === "done" && typeof payload.content === "string" && !accumulated) {
            accumulated = payload.content
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m)),
            )
          } else if (eventName === "error") {
            failedError = String(payload.error || (zh ? "请求失败" : "Request failed"))
          }
        }

        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split(/\r?\n\r?\n/)
          buffer = parts.pop() ?? ""
          for (const part of parts) {
            if (part.trim()) processBlock(part)
          }
        }
        if (buffer.trim()) processBlock(buffer)
      } else {
        const data = (await response.json()) as { content?: string; status?: MainSessionStatus; error?: string }
        if (data.status) setStatus(data.status)
        if (data.error) failedError = data.error
        else accumulated = String(data.content ?? "")
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        failedError = error instanceof Error ? error.message : String(error)
      }
    } finally {
      abortRef.current = null
      setSending(false)
      const finalAssistant: SideAskChatMessage = {
        ...assistantPlaceholder,
        content: failedError
          ? `${zh ? "错误：" : "Error: "}${failedError}`
          : accumulated || (zh ? "（无回复）" : "(No response)"),
        error: Boolean(failedError),
      }
      setMessages((prev) => {
        const next = prev.map((m) => (m.id === assistantId ? finalAssistant : m))
        persist(next)
        return next
      })
      void fetchStatus()
    }
  }

  const quickPrompts = zh
    ? [
        "主对话现在执行到哪一步了？",
        "总结一下目前主对话的进展",
        "刚才有没有报错或卡住的地方？",
        "帮我分析一下当前思路",
      ]
    : [
        "What is the main chat doing right now?",
        "Summarize the current progress",
        "Did anything fail or get stuck?",
        "Explain the current approach",
      ]

  const statusMeta = (() => {
    const s = status?.run_status ?? "idle"
    if (s === "running") {
      return {
        label: zh ? "主对话运行中" : "Running",
        dot: "bg-emerald-500 animate-pulse",
        icon: <Loader2 size={12} className="animate-spin text-emerald-500" />,
      }
    }
    if (s === "queued") {
      return {
        label: zh ? "排队中" : "Queued",
        dot: "bg-amber-500 animate-pulse",
        icon: <Clock size={12} className="text-amber-500" />,
      }
    }
    if (s === "failed") {
      return {
        label: zh ? "最近失败" : "Failed",
        dot: "bg-destructive",
        icon: <AlertCircle size={12} className="text-destructive" />,
      }
    }
    if (s === "completed") {
      return {
        label: zh ? "已完成" : "Completed",
        dot: "bg-sky-500",
        icon: <CheckCircle2 size={12} className="text-sky-500" />,
      }
    }
    return {
      label: zh ? "空闲" : "Idle",
      dot: "bg-muted-foreground/50",
      icon: <Activity size={12} className="text-muted-foreground" />,
    }
  })()

  if (!sessionId) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
        {zh ? "请先打开一个主对话会话" : "Open a conversation first"}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {/* Live main-session execution status bar */}
      <div className="shrink-0 rounded-lg border border-border bg-muted/30 p-2.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {statusMeta.icon}
            <span className="font-medium">{statusMeta.label}</span>
            {status?.elapsed_ms ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {formatElapsed(status.elapsed_ms)}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-6"
              title={zh ? "刷新主对话状态" : "Refresh status"}
              onClick={() => void fetchStatus()}
            >
              <RefreshCw size={12} className={statusLoading ? "animate-spin" : ""} />
            </Button>
            {messages.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6"
                title={zh ? "清空侧边对话" : "Clear side chat"}
                onClick={handleClear}
              >
                <Trash2 size={12} />
              </Button>
            )}
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className="gap-1 font-mono text-[10px] font-normal">
            <Cpu size={10} />
            {effectiveModel || (zh ? "未选择模型" : "No model")}
          </Badge>
          <Badge variant="secondary" className="text-[10px] font-normal">
            {zh ? "纯对话 · 无工具" : "Chat only · No tools"}
          </Badge>
        </div>

        {status?.latest_activity ? (
          <div
            className="mt-1.5 truncate text-[11px] text-muted-foreground"
            title={status.latest_activity}
          >
            {status.latest_activity}
          </div>
        ) : null}
      </div>

      {/* Messages area */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5">
        {messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-2 py-6 text-center">
            <div className="flex size-9 items-center justify-center rounded-full bg-primary/10 text-primary">
              <MessageSquareMore size={18} />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-medium">{zh ? "侧边问话" : "Side Ask"}</div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {zh
                  ? "与主对话共享同一个模型，仅进行纯对话交流，同时实时掌握主对话的执行进度与上下文。"
                  : "Uses the same model as the main chat in chat-only mode while tracking the main session's live execution status."}
              </p>
            </div>
            <div className="mt-1 flex w-full flex-col gap-1.5">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={!effectiveModel || sending}
                  onClick={() => void sendMessage(prompt)}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                >
                  <Sparkles size={12} className="shrink-0 text-primary/70" />
                  <span className="truncate">{prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === "user" ? "items-end" : "items-start"}`}
            >
              <div
                className={`max-w-[92%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-xs leading-relaxed ${
                  msg.role === "user"
                    ? "bg-primary text-primary-foreground"
                    : msg.error
                      ? "border border-destructive/30 bg-destructive/10 text-destructive"
                      : "border border-border bg-card text-foreground"
                }`}
              >
                {msg.content || (sending ? <Loader2 size={13} className="animate-spin text-muted-foreground" /> : "")}
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="shrink-0 rounded-xl border border-border bg-card p-2">
        <textarea
          rows={2}
          value={input}
          disabled={!effectiveModel}
          placeholder={
            effectiveModel
              ? (zh ? "问问主对话的进展或讨论问题…（Enter 发送）" : "Ask about the main chat… (Enter to send)")
              : (zh ? "请先在主对话中选择模型" : "Select a model in the main chat first")
          }
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void sendMessage()
            }
          }}
          className="w-full resize-none bg-transparent text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="truncate text-[10px] text-muted-foreground">
            {zh ? "实时同步主对话状态 · 不触发工具" : "Live main status · No tools"}
          </span>
          {sending ? (
            <Button type="button" size="sm" variant="destructive" className="h-7 gap-1 px-2.5 text-xs" onClick={handleStop}>
              <Square size={11} />
              {zh ? "停止" : "Stop"}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={!input.trim() || !effectiveModel}
              onClick={() => void sendMessage()}
            >
              <Send size={11} />
              {zh ? "发送" : "Send"}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
