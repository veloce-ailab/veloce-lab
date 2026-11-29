import { useCallback, useEffect, useState } from "react"
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  TerminalSquare,
  Unplug,
  X,
} from "lucide-react"
import { api, Badge, Button, Input, useI18n, useToast } from "@velocelab/dashboard/frontend"

interface SSHCommandLog {
  id: string
  command: string
  cwd: string
  exit_code: number | null
  duration_ms: number
  stdout_preview: string
  stderr_preview: string
  source: "user" | "ai"
  executed_at: string
}

interface SSHConnectionInfo {
  id: string
  label: string
  host: string
  port: number
  username: string
  auth_method: "password" | "privateKey"
  cwd: string
  status: "connected" | "disconnected" | "error"
  connected_at: string
  last_active_at: string
  command_count: number
  last_error?: string
  recent_logs: SSHCommandLog[]
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export default function SshSidebarPanel() {
  const { language } = useI18n()
  const zh = language === "zh"
  const toast = useToast()

  const [connections, setConnections] = useState<SSHConnectionInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // Connect form state
  const [host, setHost] = useState("")
  const [port, setPort] = useState("22")
  const [username, setUsername] = useState("root")
  const [authMode, setAuthMode] = useState<"password" | "privateKey">("password")
  const [password, setPassword] = useState("")
  const [privateKey, setPrivateKey] = useState("")
  const [passphrase, setPassphrase] = useState("")
  const [label, setLabel] = useState("")
  const [cwd, setCwd] = useState("")

  // Quick exec state per connection
  const [execCommand, setExecCommand] = useState<Record<string, string>>({})
  const [execRunning, setExecRunning] = useState<Record<string, boolean>>({})

  const fetchConnections = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await api.get<{ connections: SSHConnectionInfo[] }>("/user/ssh/connections")
      setConnections(Array.isArray(data.connections) ? data.connections : [])
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchConnections()
    const timer = window.setInterval(() => {
      void fetchConnections()
    }, 4000)
    return () => window.clearInterval(timer)
  }, [fetchConnections])

  const handleConnect = async () => {
    if (!host.trim() || !username.trim()) return
    if (authMode === "password" && !password) return
    if (authMode === "privateKey" && !privateKey.trim()) return
    setConnecting(true)
    try {
      const { data } = await api.post<{ connection: SSHConnectionInfo }>("/user/ssh/connect", {
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
        ...(authMode === "password"
          ? { password }
          : { private_key: privateKey, ...(passphrase ? { passphrase } : {}) }),
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
      })
      toast.success(zh ? `已连接到 ${data.connection.label}` : `Connected to ${data.connection.label}`)
      setPassword("")
      setPrivateKey("")
      setPassphrase("")
      setLabel("")
      setShowForm(false)
      setExpandedId(data.connection.id)
      await fetchConnections()
    } catch (error) {
      const msg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error
        || (error instanceof Error ? error.message : String(error))
      toast.error(msg || (zh ? "SSH 连接失败" : "SSH connection failed"))
    } finally {
      setConnecting(false)
    }
  }

  const handleDisconnect = async (conn: SSHConnectionInfo) => {
    try {
      await api.post(`/user/ssh/connections/${encodeURIComponent(conn.id)}/disconnect`)
      toast.success(zh ? `已断开 ${conn.label}` : `Disconnected ${conn.label}`)
      if (expandedId === conn.id) setExpandedId(null)
      await fetchConnections()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (zh ? "断开失败" : "Failed to disconnect"))
    }
  }

  const handleQuickExec = async (connId: string) => {
    const cmd = (execCommand[connId] ?? "").trim()
    if (!cmd || execRunning[connId]) return
    setExecRunning((prev) => ({ ...prev, [connId]: true }))
    try {
      await api.post(`/user/ssh/connections/${encodeURIComponent(connId)}/exec`, { command: cmd })
      setExecCommand((prev) => ({ ...prev, [connId]: "" }))
      await fetchConnections()
    } catch (error) {
      const msg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error
        || (error instanceof Error ? error.message : String(error))
      toast.error(msg || (zh ? "执行失败" : "Execution failed"))
    } finally {
      setExecRunning((prev) => ({ ...prev, [connId]: false }))
    }
  }

  const copyId = (id: string) => {
    void navigator.clipboard?.writeText(id)
    setCopiedId(id)
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500)
  }

  const activeCount = connections.filter((c) => c.status === "connected").length

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {/* Header bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <Server size={14} className="text-primary" />
          <span>{zh ? "活跃连接" : "Active SSH"}</span>
          <Badge variant={activeCount > 0 ? "default" : "secondary"} className="h-4 px-1.5 font-mono text-[10px]">
            {activeCount}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            title={zh ? "刷新连接列表" : "Refresh"}
            onClick={() => void fetchConnections()}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </Button>
          <Button
            type="button"
            size="sm"
            variant={showForm ? "secondary" : "default"}
            className="h-6 gap-1 px-2 text-[11px]"
            onClick={() => setShowForm((v) => !v)}
          >
            {showForm ? <X size={11} /> : <Plus size={11} />}
            {showForm ? (zh ? "收起" : "Close") : (zh ? "新建连接" : "Connect")}
          </Button>
        </div>
      </div>

      {/* New connection form */}
      {showForm && (
        <div className="shrink-0 space-y-2 rounded-lg border border-border bg-card p-2.5 text-xs">
          <div className="grid grid-cols-3 gap-1.5">
            <Input
              className="col-span-2 h-7 text-xs"
              placeholder={zh ? "主机 IP 或域名" : "Host / IP"}
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
            <Input
              className="h-7 font-mono text-xs"
              placeholder="22"
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Input
              className="h-7 text-xs"
              placeholder={zh ? "用户名 (如 root)" : "Username"}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <Input
              className="h-7 text-xs"
              placeholder={zh ? "备注名称（可选）" : "Label (optional)"}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <Input
            className="h-7 font-mono text-xs"
            placeholder={zh ? "默认工作目录（可选，如 /srv/app）" : "Default cwd (optional)"}
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
          />
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setAuthMode("password")}
              className={`flex-1 rounded px-2 py-1 text-[11px] font-medium ${
                authMode === "password" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {zh ? "密码认证" : "Password"}
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("privateKey")}
              className={`flex-1 rounded px-2 py-1 text-[11px] font-medium ${
                authMode === "privateKey" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {zh ? "私钥认证" : "Private Key"}
            </button>
          </div>
          {authMode === "password" ? (
            <Input
              className="h-7 text-xs"
              type="password"
              placeholder={zh ? "SSH 密码" : "SSH password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          ) : (
            <div className="space-y-1.5">
              <textarea
                rows={3}
                className="w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-ring"
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
              />
              <Input
                className="h-7 text-xs"
                type="password"
                placeholder={zh ? "私钥口令（如未加密可留空）" : "Passphrase (optional)"}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />
            </div>
          )}
          <Button
            type="button"
            size="sm"
            className="h-7 w-full gap-1.5 text-xs"
            disabled={
              connecting ||
              !host.trim() ||
              !username.trim() ||
              (authMode === "password" ? !password : !privateKey.trim())
            }
            onClick={() => void handleConnect()}
          >
            {connecting ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />}
            {connecting ? (zh ? "正在连接…" : "Connecting…") : (zh ? "建立持久连接" : "Connect & Keep Alive")}
          </Button>
        </div>
      )}

      {/* Connections list */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
        {connections.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center">
            <div className="flex size-9 items-center justify-center rounded-full bg-primary/10 text-primary">
              <TerminalSquare size={18} />
            </div>
            <div className="text-xs font-medium">{zh ? "暂无活跃 SSH 连接" : "No active SSH connections"}</div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {zh
                ? "点击上方「新建连接」，或直接让 AI 调用 ssh_connect 建立持久连接，AI 即可直接远程执行命令和读写代码。"
                : "Create a connection above or ask the AI to call ssh_connect. Active connections stay alive for remote coding until disconnected."}
            </p>
          </div>
        ) : (
          connections.map((conn) => {
            const expanded = expandedId === conn.id
            const isConnected = conn.status === "connected"
            return (
              <div key={conn.id} className="rounded-lg border border-border bg-card text-xs">
                <div className="flex items-start justify-between gap-2 p-2.5">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
                    onClick={() => setExpandedId(expanded ? null : conn.id)}
                  >
                    <span className="mt-0.5 shrink-0 text-muted-foreground">
                      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-block size-2 shrink-0 rounded-full ${
                            isConnected
                              ? "bg-emerald-500 animate-pulse"
                              : conn.status === "error"
                                ? "bg-destructive"
                                : "bg-muted-foreground/40"
                          }`}
                        />
                        <span className="truncate font-medium">{conn.label}</span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        {conn.username}@{conn.host}:{conn.port}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        {conn.cwd && (
                          <span className="inline-flex max-w-full items-center gap-0.5 truncate font-mono">
                            <FolderOpen size={10} className="shrink-0" />
                            <span className="truncate">{conn.cwd}</span>
                          </span>
                        )}
                        <Badge variant="outline" className="h-4 px-1 font-mono text-[9px] font-normal">
                          {conn.command_count} {zh ? "次命令" : "cmds"}
                        </Badge>
                      </div>
                      {conn.last_error && (
                        <div className="truncate text-[10px] text-destructive">{conn.last_error}</div>
                      )}
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6"
                      title={zh ? `复制连接 ID: ${conn.id}` : `Copy ID: ${conn.id}`}
                      onClick={() => copyId(conn.id)}
                    >
                      {copiedId === conn.id ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6 text-destructive hover:text-destructive"
                      title={zh ? "断开连接" : "Disconnect"}
                      onClick={() => void handleDisconnect(conn)}
                    >
                      <Unplug size={12} />
                    </Button>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-2 border-t border-border bg-muted/20 p-2.5">
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span className="font-mono">ID: {conn.id}</span>
                      <span>{conn.auth_method === "privateKey" ? (zh ? "私钥" : "Key") : (zh ? "密码" : "Password")}</span>
                    </div>

                    {/* Quick command bar */}
                    {isConnected && (
                      <div className="flex items-center gap-1">
                        <Input
                          className="h-7 flex-1 font-mono text-[11px]"
                          placeholder={zh ? "快捷执行远程命令…" : "Run command on remote…"}
                          value={execCommand[conn.id] ?? ""}
                          onChange={(e) => setExecCommand((prev) => ({ ...prev, [conn.id]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              void handleQuickExec(conn.id)
                            }
                          }}
                        />
                        <Button
                          type="button"
                          size="icon"
                          className="size-7 shrink-0"
                          disabled={execRunning[conn.id] || !(execCommand[conn.id] ?? "").trim()}
                          onClick={() => void handleQuickExec(conn.id)}
                        >
                          {execRunning[conn.id] ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                        </Button>
                      </div>
                    )}

                    {/* Recent command history */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-medium text-muted-foreground">
                        {zh ? "最近执行记录" : "Recent Commands"}
                      </div>
                      {conn.recent_logs.length === 0 ? (
                        <div className="text-[10px] text-muted-foreground">
                          {zh ? "尚无命令执行记录" : "No commands run yet"}
                        </div>
                      ) : (
                        <div className="max-h-48 space-y-1.5 overflow-y-auto">
                          {conn.recent_logs.slice(0, 10).map((log) => (
                            <div key={log.id} className="rounded border border-border/70 bg-background p-1.5 font-mono text-[10px]">
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate font-semibold text-foreground">$ {log.command}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Badge variant="outline" className="h-3.5 px-1 text-[9px] font-normal">
                                    {log.source.toUpperCase()}
                                  </Badge>
                                  <span className={log.exit_code === 0 ? "text-emerald-500" : "text-destructive"}>
                                    {log.exit_code ?? "?"}
                                  </span>
                                  <span className="text-muted-foreground">{formatDuration(log.duration_ms)}</span>
                                </div>
                              </div>
                              {log.stdout_preview && (
                                <pre className="mt-1 max-h-20 overflow-hidden whitespace-pre-wrap break-all text-[10px] text-muted-foreground">
                                  {log.stdout_preview}
                                </pre>
                              )}
                              {log.stderr_preview && (
                                <pre className="mt-1 max-h-16 overflow-hidden whitespace-pre-wrap break-all text-[10px] text-destructive">
                                  {log.stderr_preview}
                                </pre>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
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
