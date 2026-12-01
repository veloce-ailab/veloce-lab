import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Trash2,
  XCircle,
} from "lucide-react"
import { api, useI18n } from "@velocelab/dashboard/frontend"

export interface SubagentTask {
  id: string
  session_id: string
  parent_run_id?: string
  title: string
  task: string
  context: string
  model?: string
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | string
  result?: string
  error?: string
  created_at: string
  updated_at: string
  finished_at?: string | null
}

interface SubagentPanelProps {
  sessionId?: string
  onSendToChat?: (text: string) => void
}

type StatusFilter = "all" | "active" | "completed" | "failed"

export default function SubagentPanel({ sessionId, onSendToChat }: SubagentPanelProps) {
  const { language } = useI18n()
  const isZh = language === "zh"
  const queryClient = useQueryClient()

  const [filter, setFilter] = useState<StatusFilter>("all")
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [title, setTitle] = useState("")
  const [taskText, setTaskText] = useState("")
  const [contextText, setContextText] = useState("")
  const [formError, setFormError] = useState("")
  const [followUpText, setFollowUpText] = useState<Record<string, string>>({})

  const queryKey = ["chat-subagents", sessionId ?? ""]

  const tasksQuery = useQuery<SubagentTask[]>({
    queryKey,
    enabled: Boolean(sessionId),
    refetchInterval: (query) => {
      const list = Array.isArray(query.state.data) ? query.state.data : []
      const hasActive = list.some((t) => t.status === "queued" || t.status === "running")
      return hasActive ? 2000 : 8000
    },
    queryFn: async () => {
      if (!sessionId) return []
      const res = await api.get(`/user/chat-subagents?session_id=${encodeURIComponent(sessionId)}`)
      return Array.isArray(res.data) ? (res.data as SubagentTask[]) : []
    },
  })

  const tasks = tasksQuery.data ?? []

  const filteredTasks = useMemo(() => {
    if (filter === "all") return tasks
    if (filter === "active") return tasks.filter((t) => t.status === "queued" || t.status === "running")
    if (filter === "completed") return tasks.filter((t) => t.status === "completed")
    return tasks.filter((t) => t.status === "failed" || t.status === "cancelled")
  }, [tasks, filter])

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!sessionId) throw new Error(isZh ? "请先选择或创建一个会话" : "Please select a chat session first")
      const trimmed = taskText.trim()
      if (!trimmed) throw new Error(isZh ? "请输入子代理任务内容" : "Task content is required")
      const res = await api.post("/user/chat-subagents", {
        session_id: sessionId,
        title: title.trim() || undefined,
        task: trimmed,
        context: contextText.trim() || undefined,
      })
      return res.data as SubagentTask
    },
    onSuccess: (created) => {
      setTitle("")
      setTaskText("")
      setContextText("")
      setFormError("")
      setShowCreate(false)
      setExpandedId(created.id)
      void queryClient.invalidateQueries({ queryKey })
    },
    onError: (err: any) => {
      setFormError(err?.response?.data?.error || err?.message || (isZh ? "创建失败" : "Failed to create"))
    },
  })

  const cancelMutation = useMutation({
    mutationFn: async (id: string) => {
      await api.post(`/user/chat-subagents/${encodeURIComponent(id)}/cancel`)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  })

  const retryMutation = useMutation({
    mutationFn: async (id: string) => {
      await api.post(`/user/chat-subagents/${encodeURIComponent(id)}/retry`)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/user/chat-subagents/${encodeURIComponent(id)}`)
    },
    onSuccess: (_data, id) => {
      if (expandedId === id) setExpandedId(null)
      void queryClient.invalidateQueries({ queryKey })
    },
  })

  const followUpMutation = useMutation({
    mutationFn: async ({ id, task }: { id: string; task: string }) => {
      await api.post(`/user/chat-subagents/${encodeURIComponent(id)}/message`, { task })
    },
    onSuccess: (_data, { id }) => {
      setFollowUpText((prev) => ({ ...prev, [id]: "" }))
      void queryClient.invalidateQueries({ queryKey })
    },
  })

  const statusMeta = (status: string) => {
    switch (status) {
      case "running":
        return {
          label: isZh ? "运行中" : "Running",
          cls: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
          icon: <Loader2 size={12} className="animate-spin" />,
        }
      case "queued":
        return {
          label: isZh ? "排队中" : "Queued",
          cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
          icon: <Clock size={12} />,
        }
      case "completed":
        return {
          label: isZh ? "已完成" : "Completed",
          cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
          icon: <CheckCircle2 size={12} />,
        }
      case "cancelled":
        return {
          label: isZh ? "已取消" : "Cancelled",
          cls: "bg-muted text-muted-foreground",
          icon: <Square size={11} />,
        }
      default:
        return {
          label: isZh ? "失败" : "Failed",
          cls: "bg-destructive/15 text-destructive",
          icon: <XCircle size={12} />,
        }
    }
  }

  if (!sessionId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <Bot size={28} className="opacity-50" />
        <div>{isZh ? "请先打开一个对话会话以查看或派发子代理" : "Open a chat session to view or dispatch sub-agents"}</div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-sm">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-2 font-medium">
          <Bot size={15} />
          <span>{isZh ? "子代理" : "Sub-agents"}</span>
          <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{tasks.length}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-card px-2 text-xs font-medium hover:bg-muted"
            title={isZh ? "派发子代理任务" : "Dispatch sub-agent task"}
          >
            <Plus size={13} />
            {isZh ? "派发" : "New"}
          </button>
          <button
            type="button"
            onClick={() => void tasksQuery.refetch()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            title={isZh ? "刷新" : "Refresh"}
          >
            <RefreshCw size={13} className={tasksQuery.isFetching ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* Create Form */}
      {showCreate && (
        <div className="space-y-2 border-b border-border bg-muted/20 p-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={isZh ? "任务标题（可选）" : "Task title (optional)"}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
          />
          <textarea
            rows={3}
            value={taskText}
            onChange={(e) => setTaskText(e.target.value)}
            placeholder={isZh ? "输入要交给子代理执行的独立任务..." : "Describe the focused task for the sub-agent..."}
            className="w-full resize-none rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
          />
          <textarea
            rows={2}
            value={contextText}
            onChange={(e) => setContextText(e.target.value)}
            placeholder={isZh ? "预设上下文（可选，子代理不继承主对话历史）" : "Preset context (optional; sub-agent has no chat history)"}
            className="w-full resize-none rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
          />
          {formError && <div className="text-xs text-destructive">{formError}</div>}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false)
                setFormError("")
              }}
              className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-muted"
            >
              {isZh ? "取消" : "Cancel"}
            </button>
            <button
              type="button"
              disabled={createMutation.isPending || !taskText.trim()}
              onClick={() => createMutation.mutate()}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {createMutation.isPending && <Loader2 size={12} className="animate-spin" />}
              {isZh ? "开始执行" : "Run"}
            </button>
          </div>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5 text-xs">
        {(
          [
            ["all", isZh ? "全部" : "All"],
            ["active", isZh ? "进行中" : "Active"],
            ["completed", isZh ? "已完成" : "Done"],
            ["failed", isZh ? "异常" : "Failed"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-md px-2 py-0.5 transition-colors ${
              filter === key ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Task List */}
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {filteredTasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-muted-foreground">
            <Bot size={24} className="opacity-40" />
            <div>{isZh ? "当前会话暂无子代理任务" : "No sub-agent tasks in this session"}</div>
          </div>
        ) : (
          filteredTasks.map((task) => {
            const expanded = expandedId === task.id
            const meta = statusMeta(task.status)
            const isActive = task.status === "queued" || task.status === "running"
            return (
              <div key={task.id} className="rounded-lg border border-border bg-card">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : task.id)}
                  className="flex w-full items-start gap-2 p-2.5 text-left hover:bg-muted/40"
                >
                  <span className="mt-0.5 text-muted-foreground">
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-foreground">{task.title}</span>
                      <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                        {meta.icon}
                        {meta.label}
                      </span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{task.task}</div>
                  </div>
                </button>

                {expanded && (
                  <div className="space-y-2.5 border-t border-border p-2.5 text-xs">
                    {task.model && (
                      <div className="text-muted-foreground">
                        {isZh ? "模型" : "Model"}: <span className="font-mono text-foreground">{task.model}</span>
                      </div>
                    )}
                    <div>
                      <div className="mb-1 font-medium text-muted-foreground">{isZh ? "任务指令" : "Task"}</div>
                      <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-2 font-sans">
                        {task.task}
                      </pre>
                    </div>
                    {task.context && (
                      <div>
                        <div className="mb-1 font-medium text-muted-foreground">{isZh ? "预设上下文" : "Preset context"}</div>
                        <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-2 font-sans">
                          {task.context}
                        </pre>
                      </div>
                    )}
                    {task.result && (
                      <div>
                        <div className="mb-1 font-medium text-muted-foreground">{isZh ? "执行结果" : "Result"}</div>
                        <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-2 font-sans">
                          {task.result}
                        </pre>
                      </div>
                    )}
                    {task.error && (
                      <div className="rounded-md border border-destructive/30 bg-destructive/10 p-2 text-destructive">
                        {task.error}
                      </div>
                    )}

                    {/* Follow-up / Reuse sub-agent */}
                    {!isActive && (
                      <div className="flex items-center gap-1.5 pt-1">
                        <input
                          type="text"
                          value={followUpText[task.id] ?? ""}
                          onChange={(e) => setFollowUpText((prev) => ({ ...prev, [task.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            const text = (followUpText[task.id] ?? "").trim()
                            if (e.key === "Enter" && text && !followUpMutation.isPending) {
                              followUpMutation.mutate({ id: task.id, task: text })
                            }
                          }}
                          placeholder={isZh ? "复用此子代理，输入追问..." : "Reuse this sub-agent with a follow-up..."}
                          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary"
                        />
                        <button
                          type="button"
                          disabled={followUpMutation.isPending || !(followUpText[task.id] ?? "").trim()}
                          onClick={() => {
                            const text = (followUpText[task.id] ?? "").trim()
                            if (text) followUpMutation.mutate({ id: task.id, task: text })
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                        >
                          <Send size={11} />
                          {isZh ? "追问" : "Send"}
                        </button>
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                      {isActive && (
                        <button
                          type="button"
                          disabled={cancelMutation.isPending}
                          onClick={() => cancelMutation.mutate(task.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          <Square size={11} />
                          {isZh ? "停止" : "Cancel"}
                        </button>
                      )}
                      {(task.status === "failed" || task.status === "cancelled") && (
                        <button
                          type="button"
                          disabled={retryMutation.isPending}
                          onClick={() => retryMutation.mutate(task.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                        >
                          <RotateCcw size={11} />
                          {isZh ? "重试" : "Retry"}
                        </button>
                      )}
                      {task.status === "completed" && task.result && onSendToChat && (
                        <button
                          type="button"
                          onClick={() =>
                            onSendToChat(
                              isZh
                                ? `以下是子代理「${task.title}」的执行结果，请基于此继续：\n\n${task.result}`
                                : `Here is the result from sub-agent "${task.title}". Please continue based on it:\n\n${task.result}`,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                        >
                          <Send size={11} />
                          {isZh ? "发送到主对话" : "Send to chat"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(task.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 size={11} />
                        {isZh ? "删除" : "Delete"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
