import { useState } from "react"
import { TerminalSquare } from "lucide-react"
import { Button, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"
import { ConnectorTerminalWindow, type ConnectorTerminalCopy } from "./ConnectorTerminalWindow"
import type { ChatSlotData } from "@velocelab/advanced-chat/frontend/slots"

function TerminalPanel(props: Record<string, unknown>) {
  const { device, session } = props as ChatSlotData
  const { language } = useI18n()
  const copy = language === "zh" ? zhConnectorTerminalCopy : enConnectorTerminalCopy
  const [mode, setMode] = useState<"closed" | "inline" | "window">("closed")
  return <section className="rounded-md border border-border bg-card p-3 shadow-sm">
    <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><TerminalSquare size={16} />{copy.title}</div>
    <div className="flex gap-2">
      <Button variant="outline" size="sm" className="min-w-0 flex-1" disabled={!device?.online} title={device?.online ? copy.openTerminal : copy.deviceRequired} onClick={() => setMode(mode === "inline" ? "closed" : "inline")}>{mode === "inline" ? copy.close : copy.openTerminal}</Button>
      <Button variant="outline" size="sm" disabled={!device?.online} onClick={() => setMode(mode === "window" ? "closed" : "window")}>{language === "zh" ? "独立窗口" : "Window"}</Button>
    </div>
    {mode !== "closed" && device && <div className="mt-2"><ConnectorTerminalWindow key={`${device.id}:${session?.connector_workspace_path}:${mode}`} inline={mode === "inline"} deviceID={device.id} deviceName={device.name} deviceOS={device.os} workspacePath={session?.connector_workspace_path || ""} copy={copy} onClose={() => setMode("closed")} /></div>}
  </section>
}

function Terminal(props: Record<string, unknown>) {
  const data = props as ChatSlotData
  return <TerminalPanel key={`${data.session?.id}:${data.device?.id}:${data.session?.connector_workspace_path}`} {...data} />
}

function TerminalTabType(props: Record<string, unknown>) {
  const { onCreateTab } = props as { onCreateTab?: (type: string, label: string) => void }
  const { language } = useI18n()
  return <button type="button" className="flex w-full items-center gap-2 rounded-md border border-border bg-card p-3 text-left text-sm font-medium hover:bg-muted" onClick={() => onCreateTab?.("terminal", language === "zh" ? "终端" : "Terminal")}><TerminalSquare size={16} />{language === "zh" ? "终端" : "Terminal"}</button>
}

function TerminalTabContent(props: Record<string, unknown>) {
  const tabs = props.tabs as Array<{ id: string; type: string; state?: Record<string, unknown> }> | undefined
  const activeID = String(props.activeTab ?? "")
  const data = props as ChatSlotData
  const terminalTabs = tabs?.filter((tab) => tab.type === "terminal") || []
  if (terminalTabs.length === 0) return null
  return (
    <>
      {terminalTabs.map((tab) => {
        const deviceID = (typeof tab.state?.deviceId === "string" && tab.state.deviceId) || data.device?.id || ""
        const deviceName = (typeof tab.state?.deviceName === "string" && tab.state.deviceName) || data.device?.name || ""
        const deviceOS = (typeof tab.state?.deviceOS === "string" && tab.state.deviceOS) || data.device?.os || ""
        const workspacePath =
          (typeof tab.state?.workspacePath === "string" ? tab.state.workspacePath : undefined) ??
          data.session?.connector_workspace_path ??
          ""
        const isVisible = tab.id === activeID
        if (!deviceID) {
          return isVisible ? (
            <div key={tab.id} className="rounded-md border border-border bg-card p-4 text-sm text-muted-foreground">
              {(data as any).language === "zh" ? "请先选择一台在线设备。" : "Select an online device first."}
            </div>
          ) : null
        }
        return (
          <div key={tab.id} className={isVisible ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
            <ConnectorTerminalWindow
              key={tab.id}
              inline
              deviceID={deviceID}
              deviceName={deviceName}
              deviceOS={deviceOS}
              workspacePath={workspacePath}
              copy={data.language === "zh" ? zhConnectorTerminalCopy : enConnectorTerminalCopy}
              onClose={() => data.onCloseTab?.(tab.id)}
            />
          </div>
        )
      })}
    </>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("chat.sidebar.panels", Terminal, "chat-terminal.panel", 30, "/chat")
  ctx.slot("chat.sidebar.tab-types", TerminalTabType, "chat-terminal.tab-type", 30, "/chat")
  ctx.slot("chat.sidebar.tab-content", TerminalTabContent, "chat-terminal.tab-content", 30, "/chat")

  if (typeof window !== "undefined") {
    const registration = {
      menu: {
        id: "terminal",
        label: "Terminal",
        labelZh: "终端",
        mnemonic: "T",
        order: 40,
        items: [
          {
            id: "terminal.new",
            label: "New Terminal",
            labelZh: "新建终端",
            group: "1_new",
            order: 10,
            shortcut: "Ctrl+Shift+`",
            action: {
              kind: "event",
              name: "veloce:bottombar-create-tab",
              detail: { type: "terminal", label: "终端" },
            },
          },
          {
            id: "terminal.toggle-panel",
            label: "Toggle Terminal Panel",
            labelZh: "切换终端面板",
            group: "2_panel",
            order: 20,
            shortcut: "Ctrl+J",
            action: { kind: "event", name: "veloce:bottombar-toggle" },
          },
        ],
      },
    }
    const win = window as unknown as { __veloceMenuBarRegistrations?: unknown[]; __veloceTerminalShortcutBound?: boolean }
    win.__veloceMenuBarRegistrations = [...(win.__veloceMenuBarRegistrations || []), registration]
    window.dispatchEvent(new CustomEvent("veloce:menubar-register", { detail: registration }))

    if (!win.__veloceTerminalShortcutBound) {
      win.__veloceTerminalShortcutBound = true
      window.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && (event.key === "`" || event.key === "~" || event.code === "Backquote")) {
          event.preventDefault()
          window.dispatchEvent(
            new CustomEvent("veloce:bottombar-create-tab", {
              detail: { type: "terminal", label: "终端" },
            }),
          )
        }
      })
    }
  }
}

const zhConnectorTerminalCopy: ConnectorTerminalCopy & { openTerminal: string; deviceRequired: string } = {
  openTerminal: "打开终端",
  deviceRequired: "请先选择一台在线设备。",
  title: "终端",
  connecting: "正在连接设备终端…",
  connectFailed: "无法打开设备终端",
  disconnected: "终端已断开",
  inputPlaceholder: "输入命令后回车执行",
  inputPlaceholderClosed: "终端不可用",
  maximize: "最大化",
  restore: "还原",
  close: "关闭",
  restart: "重启终端",
  clear: "清屏",
  truncatedNotice: "较早的输出已被截断",
  exitedWithCode: "终端已退出（退出码 {code}）",
}

const enConnectorTerminalCopy: typeof zhConnectorTerminalCopy = {
  openTerminal: "Open terminal",
  deviceRequired: "Select an online device first.",
  title: "Terminal",
  connecting: "Connecting to the device terminal…",
  connectFailed: "Failed to open the device terminal",
  disconnected: "Terminal disconnected",
  inputPlaceholder: "Type a command and press Enter",
  inputPlaceholderClosed: "Terminal unavailable",
  maximize: "Maximize",
  restore: "Restore",
  close: "Close",
  restart: "Restart terminal",
  clear: "Clear",
  truncatedNotice: "Earlier output was truncated",
  exitedWithCode: "Terminal exited with code {code}",
}
