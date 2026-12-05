import {
  BookOpen,
  Brain,
  Download,
  FileDiff,
  FolderOpen,
  Globe,
  Layers,
  ListChecks,
  Plug,
  Search,
  Sparkles,
  TerminalSquare,
  Unplug,
  Wrench,
} from "lucide-react"
import type {
  DashboardContext,
  DashboardOperationDetailProps,
  DashboardOperationSnapshot,
} from "@velocelab/dashboard/frontend"
import { Collapse } from "../components/chat/Collapse"
import { ToolCallPreview } from "../components/chat/ToolCallPreview"
import { toolActivityKind } from "./tool-activity"
import type { ToolPreviewCall } from "./tool-preview"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value))

function toolCallFromOperation(operation: DashboardOperationSnapshot): ToolPreviewCall | null {
  if (operation.type !== "tool_call" && !operation.type.startsWith("tool.")) return null
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const name = typeof input.name === "string"
    ? input.name
    : operation.type.startsWith("tool.")
      ? operation.type.slice(5)
      : ""
  if (!name) return null
  const args = isRecord(input.arguments) ? input.arguments : undefined
  const result = typeof output.result === "string"
    ? output.result
    : typeof operation.output === "string"
      ? operation.output
      : operation.error
        ? JSON.stringify({ error: operation.error })
        : undefined
  const statusMap: Record<string, string> = {
    completed: "ok",
    failed: "error",
    pending_approval: "approval_required",
  }
  return {
    id: operation.id,
    name,
    ...(typeof input.server === "string" ? { server: input.server } : {}),
    ...(typeof input.tool === "string" ? { tool: input.tool } : {}),
    status: statusMap[operation.status] ?? operation.status,
    arguments: args,
    result,
  }
}

function stringArg(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key]
  return typeof value === "string" ? value.trim() : ""
}

function formatJsonBlock(value: unknown): string {
  if (value === undefined) return ""
  if (typeof value === "string") return value
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}

function ReasoningDetail({ operation, open }: DashboardOperationDetailProps) {
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const text = (typeof output.text === "string" ? output.text : typeof input.text === "string" ? input.text : "").trim()
  return (
    <Collapse open={open} className="mb-2 ml-6">
      <div className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        {text || operation.title || ""}
      </div>
    </Collapse>
  )
}

function ContextInjectDetail({ operation, language, open }: DashboardOperationDetailProps) {
  const zh = language === "zh"
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const text = (typeof output.content === "string" ? output.content : typeof input.content === "string" ? input.content : formatJsonBlock(operation.input)).trim()
  return (
    <Collapse open={open} className="mb-2 ml-6">
      <div className="mt-1.5">
        <div className="mb-1 text-[11px] font-medium text-muted-foreground">{zh ? "注入内容" : "Injected context"}</div>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs leading-relaxed">
          {text || (zh ? "（空）" : "(empty)")}
        </pre>
      </div>
    </Collapse>
  )
}

function JobOutputDetail({ operation, language, open }: DashboardOperationDetailProps) {
  const zh = language === "zh"
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const text = (typeof output.output === "string" ? output.output : typeof input.output === "string" ? input.output : formatJsonBlock(operation.output)).trim()
  return (
    <Collapse open={open} className="mb-2 ml-6">
      <div className="mt-1.5">
        <div className="mb-1 text-[11px] font-medium text-muted-foreground">{zh ? "任务输出" : "Job output"}</div>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs leading-relaxed">
          {text || (zh ? "没有输出" : "No output")}
        </pre>
      </div>
    </Collapse>
  )
}

function CommandToolDetail({ operation, language, open, onOpenChange }: DashboardOperationDetailProps) {
  const call = toolCallFromOperation(operation)
  if (!call) return null
  return <ToolCallPreview toolCall={call} kind="command" language={language} open={open} onOpenChange={onOpenChange} />
}

function makeFileToolDetail(kind: "read" | "write" | "replace") {
  return function FileToolDetail({ operation, language, open, onOpenChange }: DashboardOperationDetailProps) {
    const call = toolCallFromOperation(operation)
    if (!call) return null
    return <ToolCallPreview toolCall={call} kind={kind} language={language} open={open} onOpenChange={onOpenChange} />
  }
}

function GenericToolDetail({ operation, language, open }: DashboardOperationDetailProps) {
  const zh = language === "zh"
  const call = toolCallFromOperation(operation)
  const argsText = formatJsonBlock(call?.arguments ?? operation.input)
  const resultText = (call?.result ?? formatJsonBlock(operation.output) ?? "").trim()
  return (
    <Collapse open={open} className="mb-2 ml-6">
      {argsText && (
        <>
          <div className="mt-2 text-[11px] font-medium text-muted-foreground">{zh ? "参数" : "Arguments"}</div>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-xs">{argsText}</pre>
        </>
      )}
      <div className="mt-2">
        <div className="mb-1 text-[11px] font-medium text-muted-foreground">{zh ? "结果" : "Result"}</div>
        {resultText ? (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs leading-relaxed">{resultText}</pre>
        ) : (
          <div className="rounded bg-muted px-3 py-2 text-xs text-muted-foreground">{zh ? "无返回内容" : "Empty response"}</div>
        )}
      </div>
      {operation.error && (
        <div className="mt-2 rounded bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">{operation.error}</div>
      )}
    </Collapse>
  )
}

function toolKindOf(operation: DashboardOperationSnapshot) {
  const call = toolCallFromOperation(operation)
  return call ? toolActivityKind(call) : ""
}

/**
 * Registers the built-in operation renderers through the exact same public
 * `ctx.operationRenderer(...)` API that external plugins use.
 */
function ContextCompactDetail({ operation, language, open }: DashboardOperationDetailProps) {
  const zh = language === "zh"
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const summary = typeof output.summary === "string" ? output.summary.trim() : ""
  const isReplace = operation.type === "context_compact.replace"
  return (
    <Collapse open={open} className="mb-2 ml-6">
      <div className="mt-1.5 space-y-2 rounded-md border border-border/60 bg-muted/40 p-2.5 text-xs">
        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
          {isReplace ? (
            <>
              <span>{zh ? "替换消息数" : "Replaced"}: {Number(input.replaced_message_count ?? 0)}</span>
              <span>{zh ? "压缩前" : "Before"}: ~{Number(input.previous_estimated_tokens ?? 0)} tok</span>
              <span>{zh ? "压缩后" : "After"}: ~{Number(output.new_estimated_tokens ?? 0)} tok</span>
              <span className="text-emerald-600 dark:text-emerald-400">
                {zh ? "节省" : "Saved"}: ~{Number(output.saved_tokens ?? 0)} tok
              </span>
            </>
          ) : (
            <>
              {typeof output.model === "string" && output.model && <span>{zh ? "模型" : "Model"}: {output.model}</span>}
              <span>{zh ? "输入消息" : "Messages"}: {Number(input.message_count ?? 0)}</span>
              {Number(output.input_tokens ?? 0) > 0 && <span>in: {Number(output.input_tokens)}</span>}
              {Number(output.output_tokens ?? 0) > 0 && <span>out: {Number(output.output_tokens)}</span>}
            </>
          )}
        </div>
        {summary && (
          <div>
            <div className="mb-1 text-[11px] font-medium text-muted-foreground">
              {isReplace ? (zh ? "生效的替换上下文" : "Active replacement context") : (zh ? "模型生成的压缩摘要" : "Generated compact summary")}
            </div>
            <div className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-background/80 p-2 text-xs leading-relaxed text-foreground">
              {summary}
            </div>
          </div>
        )}
      </div>
    </Collapse>
  )
}

function ToolMountDetail({ operation, language, open }: DashboardOperationDetailProps) {
  const zh = language === "zh"
  const input = isRecord(operation.input) ? operation.input : {}
  const output = isRecord(operation.output) ? operation.output : {}
  const isMount = operation.type === "tools.mount"
  const names = (Array.isArray(output.mounted)
    ? output.mounted
    : Array.isArray(output.unmounted)
      ? output.unmounted
      : Array.isArray(input.tools)
        ? input.tools
        : []
  ).map(String)
  const reason = typeof input.reason === "string" ? input.reason.trim() : ""
  const activeCount = Number(output.active_count ?? input.active_count ?? 0)
  return (
    <Collapse open={open} className="mb-2 ml-6">
      <div className="mt-1.5 space-y-2 rounded-md border border-border/60 bg-muted/40 p-2.5 text-xs">
        {reason && <div className="text-muted-foreground">{reason}</div>}
        <div className="flex flex-wrap gap-1.5">
          {names.map((name) => (
            <span
              key={name}
              className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                isMount
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }`}
            >
              {isMount ? "+" : "-"} {name}
            </span>
          ))}
        </div>
        {activeCount > 0 && (
          <div className="font-mono text-[10px] text-muted-foreground">
            {zh ? `当前会话可用工具总数: ${activeCount}` : `Active session tools: ${activeCount}`}
          </div>
        )}
      </div>
    </Collapse>
  )
}

export function registerBuiltinOperationRenderers(ctx: DashboardContext) {
  ctx.operationRenderer({
    id: "builtin.reasoning",
    match: "reasoning",
    priority: 10,
    icon: Brain,
    categoryLabel: (_op, lang) => (lang === "zh" ? "思考" : "Thinking"),
    summaryText: (op) => {
      if (op.title) return op.title
      const input = isRecord(op.input) ? op.input : {}
      const text = typeof input.text === "string" ? input.text : ""
      return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 140) || ""
    },
    DetailComponent: ReasoningDetail,
  })

  ctx.operationRenderer({
    id: "builtin.context.inject",
    match: "context.inject",
    priority: 10,
    icon: Download,
    categoryLabel: (_op, lang) => (lang === "zh" ? "上下文注入" : "Context injected"),
    summaryText: (op) => {
      if (op.title) return op.title
      const input = isRecord(op.input) ? op.input : {}
      return typeof input.content === "string" ? input.content.replace(/\s+/g, " ").trim().slice(0, 140) : ""
    },
    metaLabels: (op) => {
      if (op.meta?.length) return op.meta
      const input = isRecord(op.input) ? op.input : {}
      return typeof input.label === "string" && input.label ? [input.label] : op.sourceId ? [op.sourceId] : []
    },
    DetailComponent: ContextInjectDetail,
  })

  ctx.operationRenderer({
    id: "builtin.job.output",
    match: "job.output",
    priority: 10,
    icon: ListChecks,
    categoryLabel: (_op, lang) => (lang === "zh" ? "读取任务输出" : "Read job output"),
    summaryText: (op) => {
      if (op.title) return op.title
      const input = isRecord(op.input) ? op.input : {}
      return typeof input.jobId === "string" ? input.jobId : ""
    },
    metaLabels: (op, lang) => {
      if (op.meta?.length) return op.meta
      const zh = lang === "zh"
      const input = isRecord(op.input) ? op.input : {}
      const status = typeof input.status === "string" ? input.status : op.status
      if (status === "completed" || status === "ok") return [zh ? "已完成" : "Completed"]
      if (status === "running") return [zh ? "运行中" : "Running"]
      if (status === "failed" || status === "error") return [zh ? "失败" : "Failed"]
      return status ? [status] : []
    },
    DetailComponent: JobOutputDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tool.command",
    match: (op) => toolKindOf(op) === "command",
    priority: 10,
    icon: TerminalSquare,
    categoryLabel: (_op, lang) => (lang === "zh" ? "运行命令" : "Run command"),
    summaryText: (op) => {
      if (op.title) return op.title
      const call = toolCallFromOperation(op)
      return stringArg(call?.arguments, "description") || stringArg(call?.arguments, "command") || stringArg(call?.arguments, "cmd")
    },
    DetailComponent: CommandToolDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tool.read",
    match: (op) => toolKindOf(op) === "read",
    priority: 10,
    icon: BookOpen,
    categoryLabel: (_op, lang) => (lang === "zh" ? "读取文件" : "Read file"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "path"),
    detailMode: "dialog",
    DetailComponent: makeFileToolDetail("read"),
  })

  ctx.operationRenderer({
    id: "builtin.tool.write",
    match: (op) => toolKindOf(op) === "write",
    priority: 10,
    icon: FileDiff,
    categoryLabel: (_op, lang) => (lang === "zh" ? "修改文件" : "Write file"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "path"),
    detailMode: "dialog",
    DetailComponent: makeFileToolDetail("write"),
  })

  ctx.operationRenderer({
    id: "builtin.tool.replace",
    match: (op) => toolKindOf(op) === "replace",
    priority: 10,
    icon: FileDiff,
    categoryLabel: (_op, lang) => (lang === "zh" ? "修改文件" : "Edit file"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "path"),
    detailMode: "dialog",
    DetailComponent: makeFileToolDetail("replace"),
  })

  ctx.operationRenderer({
    id: "builtin.tool.list",
    match: (op) => toolKindOf(op) === "list",
    priority: 10,
    icon: FolderOpen,
    categoryLabel: (_op, lang) => (lang === "zh" ? "浏览文件" : "List files"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "path") || ".",
    DetailComponent: GenericToolDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tool.search",
    match: (op) => toolKindOf(op) === "search",
    priority: 10,
    icon: Search,
    categoryLabel: (_op, lang) => (lang === "zh" ? "搜索" : "Search"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "query"),
    DetailComponent: GenericToolDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tool.fetch",
    match: (op) => toolKindOf(op) === "fetch",
    priority: 10,
    icon: Globe,
    categoryLabel: (_op, lang) => (lang === "zh" ? "读取网页" : "Fetch page"),
    summaryText: (op) => op.title || stringArg(toolCallFromOperation(op)?.arguments, "url"),
    DetailComponent: GenericToolDetail,
  })

  ctx.operationRenderer({
    id: "builtin.context_compact.request",
    match: (op) => op.type === "context_compact.request",
    priority: 25,
    icon: Sparkles,
    categoryLabel: (_op, lang) => (lang === "zh" ? "压缩模型请求" : "Compact request"),
    summaryText: (op, lang) => {
      const input = isRecord(op.input) ? op.input : {}
      const output = isRecord(op.output) ? op.output : {}
      const model = typeof output.model === "string" ? output.model : (typeof input.model === "string" ? input.model : op.title || "")
      const count = Number(input.message_count ?? 0)
      if (lang === "zh") return [model, count ? `汇总 ${count} 条消息` : ""].filter(Boolean).join(" · ")
      return [model, count ? `${count} messages` : ""].filter(Boolean).join(" · ")
    },
    DetailComponent: ContextCompactDetail,
  })

  ctx.operationRenderer({
    id: "builtin.context_compact.replace",
    match: (op) => op.type === "context_compact.replace",
    priority: 25,
    icon: Layers,
    categoryLabel: (_op, lang) => (lang === "zh" ? "上下文替换" : "Context replaced"),
    summaryText: (op, lang) => {
      const input = isRecord(op.input) ? op.input : {}
      const output = isRecord(op.output) ? op.output : {}
      const count = Number(input.replaced_message_count ?? 0)
      const saved = Number(output.saved_tokens ?? 0)
      if (lang === "zh") {
        return `已替换此前 ${count} 条消息${saved > 0 ? ` · 节省约 ${saved} tokens` : ""}`
      }
      return `Replaced ${count} messages${saved > 0 ? ` · saved ~${saved} tokens` : ""}`
    },
    DetailComponent: ContextCompactDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tools.mount",
    match: (op) => op.type === "tools.mount",
    priority: 25,
    icon: Plug,
    categoryLabel: (_op, lang) => (lang === "zh" ? "挂载工具" : "Tools mounted"),
    summaryText: (op, lang) => {
      const input = isRecord(op.input) ? op.input : {}
      const names = Array.isArray(input.tools) ? input.tools.map(String) : []
      const reason = typeof input.reason === "string" ? input.reason.trim() : ""
      if (lang === "zh") return [`+${names.length} 个工具`, reason || names.slice(0, 3).join(", ")].filter(Boolean).join(" · ")
      return [`+${names.length} tools`, reason || names.slice(0, 3).join(", ")].filter(Boolean).join(" · ")
    },
    DetailComponent: ToolMountDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tools.unmount",
    match: (op) => op.type === "tools.unmount",
    priority: 25,
    icon: Unplug,
    categoryLabel: (_op, lang) => (lang === "zh" ? "卸载工具" : "Tools unmounted"),
    summaryText: (op, lang) => {
      const input = isRecord(op.input) ? op.input : {}
      const names = Array.isArray(input.tools) ? input.tools.map(String) : []
      const reason = typeof input.reason === "string" ? input.reason.trim() : ""
      if (lang === "zh") return [`-${names.length} 个工具`, reason || names.slice(0, 3).join(", ")].filter(Boolean).join(" · ")
      return [`-${names.length} tools`, reason || names.slice(0, 3).join(", ")].filter(Boolean).join(" · ")
    },
    DetailComponent: ToolMountDetail,
  })

  ctx.operationRenderer({
    id: "builtin.tool.generic",
    match: (op) => op.type === "tool_call" || op.type.startsWith("tool."),
    priority: -10,
    icon: Wrench,
    categoryLabel: (_op, lang) => (lang === "zh" ? "调用工具" : "Tool call"),
    summaryText: (op) => {
      if (op.title) return op.title
      const call = toolCallFromOperation(op)
      if (!call) return op.type
      return call.server && call.tool ? `${call.server} / ${call.tool}` : call.name
    },
    DetailComponent: GenericToolDetail,
  })
}
