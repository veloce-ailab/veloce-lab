import { useState } from "react"
import { KeyRound, Loader2, Lock, Plus } from "lucide-react"
import { api } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/toast"

type AddDeviceSlotProps = {
  connectorTypes?: Array<{ id?: string; creatable?: boolean }>
  selectedTypeId?: string
  refreshDevices?: () => Promise<unknown> | void
}

function apiErrorMessage(err: unknown, fallback: string): string {
  const response = (err as { response?: { data?: { error?: string; message?: string } } })?.response
  return response?.data?.error || response?.data?.message || (err instanceof Error ? err.message : fallback)
}

export default function SshDeviceAddCard(props: Record<string, unknown>) {
  const { connectorTypes, selectedTypeId, refreshDevices } = props as AddDeviceSlotProps
  const { language } = useI18n()
  const { success, error } = useToast()
  const zh = language === "zh"

  const [label, setLabel] = useState("")
  const [host, setHost] = useState("")
  const [port, setPort] = useState("22")
  const [username, setUsername] = useState("root")
  const [authMode, setAuthMode] = useState<"password" | "key">("password")
  const [password, setPassword] = useState("")
  const [privateKey, setPrivateKey] = useState("")
  const [passphrase, setPassphrase] = useState("")
  const [cwd, setCwd] = useState("")
  const [connecting, setConnecting] = useState(false)

  if (Array.isArray(connectorTypes) && !connectorTypes.some((type) => type?.id === "ssh" && type?.creatable === true)) {
    return null
  }
  if (typeof selectedTypeId === "string" && selectedTypeId && selectedTypeId !== "ssh") {
    return null
  }

  const handleConnect = async () => {
    const trimmedHost = host.trim()
    const trimmedUser = username.trim()
    if (!trimmedHost || !trimmedUser) {
      error(zh ? "请填写主机地址和用户名" : "Host and username are required")
      return
    }
    if (authMode === "password" && !password) {
      error(zh ? "请填写登录密码" : "Password is required")
      return
    }
    if (authMode === "key" && !privateKey.trim()) {
      error(zh ? "请粘贴 SSH 私钥" : "Private key is required")
      return
    }

    setConnecting(true)
    try {
      await api.post("/user/advanced-chat/devices", {
        kind: "ssh",
        label: label.trim() || `${trimmedUser}@${trimmedHost}`,
        host: trimmedHost,
        port: Number(port) || 22,
        username: trimmedUser,
        password: authMode === "password" ? password : undefined,
        private_key: authMode === "key" ? privateKey : undefined,
        passphrase: authMode === "key" && passphrase ? passphrase : undefined,
        cwd: cwd.trim() || undefined,
      })
      setPassword("")
      setPrivateKey("")
      setPassphrase("")
      setLabel("")
      success(zh ? "SSH 设备已连接并添加到设备列表" : "SSH device connected and added")
      await refreshDevices?.()
    } catch (err) {
      error(apiErrorMessage(err, zh ? "SSH 连接失败" : "Failed to connect SSH device"))
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="space-y-4">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <label className="space-y-1 text-sm">
            <span className="font-medium">{zh ? "设备名称（可选）" : "Device name (optional)"}</span>
            <Input
              className="h-10"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={zh ? "例如：生产服务器" : "e.g. prod-server"}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{zh ? "主机地址" : "Host"}</span>
            <Input
              className="h-10"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="192.168.1.100"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{zh ? "端口" : "Port"}</span>
            <Input
              className="h-10"
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              placeholder="22"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{zh ? "用户名" : "Username"}</span>
            <Input
              className="h-10"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="root"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={authMode === "password" ? "default" : "outline"}
            size="sm"
            className="gap-1.5"
            onClick={() => setAuthMode("password")}
          >
            <Lock size={14} />
            {zh ? "密码认证" : "Password"}
          </Button>
          <Button
            type="button"
            variant={authMode === "key" ? "default" : "outline"}
            size="sm"
            className="gap-1.5"
            onClick={() => setAuthMode("key")}
          >
            <KeyRound size={14} />
            {zh ? "私钥认证" : "Private Key"}
          </Button>
        </div>

        {authMode === "password" ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[1fr_1fr_auto]">
            <label className="space-y-1 text-sm">
              <span className="font-medium">{zh ? "密码" : "Password"}</span>
              <Input
                className="h-10"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !connecting) void handleConnect()
                }}
                placeholder="••••••••"
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">{zh ? "默认目录（可选）" : "Default directory (optional)"}</span>
              <Input
                className="h-10"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder="/root"
              />
            </label>
            <div className="flex items-end">
              <Button className="w-full gap-2" onClick={() => void handleConnect()} disabled={connecting}>
                {connecting ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                {connecting ? (zh ? "连接中..." : "Connecting...") : (zh ? "添加并连接" : "Add & Connect")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block space-y-1 text-sm">
              <span className="font-medium">{zh ? "SSH 私钥 (PEM / OpenSSH)" : "SSH Private Key (PEM / OpenSSH)"}</span>
              <textarea
                className="min-h-24 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring"
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              />
            </label>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[1fr_1fr_auto]">
              <label className="space-y-1 text-sm">
                <span className="font-medium">{zh ? "私钥密码短语（可选）" : "Passphrase (optional)"}</span>
                <Input
                  className="h-10"
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder={zh ? "无密码可留空" : "Optional"}
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">{zh ? "默认目录（可选）" : "Default directory (optional)"}</span>
                <Input
                  className="h-10"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="/root"
                />
              </label>
              <div className="flex items-end">
                <Button className="w-full gap-2" onClick={() => void handleConnect()} disabled={connecting}>
                  {connecting ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                  {connecting ? (zh ? "连接中..." : "Connecting...") : (zh ? "添加并连接" : "Add & Connect")}
                </Button>
              </div>
            </div>
          </div>
        )}
    </div>
  )
}
