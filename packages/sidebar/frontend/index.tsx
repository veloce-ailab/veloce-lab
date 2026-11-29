import { useEffect, useSyncExternalStore, useState } from "react"
import { createPortal } from "react-dom"
import { Maximize2, Minimize2, PanelRightClose, PanelRightOpen, X } from "lucide-react"
import { api, Button, DashboardSlot, isDesktopTarget, ResizableSidebar, useI18n, type DashboardContext } from "@velocelab/dashboard/frontend"

let open = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const snapshot = () => open
function useOpen() { return useSyncExternalStore(subscribe, snapshot, snapshot) }

type Tab = { id: string; type: string; label: string; state?: Record<string, unknown> }
type SidebarProps = Record<string, unknown> & { session?: { id?: string } }

function SidebarToggle(props: Record<string, unknown>) {
  const visible = useOpen()
  const { language } = useI18n()
  if (!(props as SidebarProps).session?.id) return null
  const label = language === "zh" ? (visible ? "收起工具" : "工具") : (visible ? "Close tools" : "Tools")
  return <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => { open = !open; listeners.forEach((listener) => listener()) }} aria-label={label} title={label} aria-expanded={visible} aria-controls="chat-right-sidebar">{visible ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}</Button>
}

function Sidebar(data: Record<string, unknown>) {
  const sessionID = (data as SidebarProps).session?.id || ""
  const visible = useOpen()
  const { language } = useI18n()
  const zh = language === "zh"
  const desktop = isDesktopTarget()
  const topOffset = desktop ? "top-14" : "top-[4.5rem]"
  const panelHeight = desktop ? "h-[calc(100dvh-4rem)]" : "h-[calc(100dvh-5rem)]"
  useEffect(() => {
    if (!visible) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      open = false
      listeners.forEach((listener) => listener())
    }
    window.addEventListener("keydown", closeOnEscape)
    return () => window.removeEventListener("keydown", closeOnEscape)
  }, [visible])
  const [activeTab, setActiveTab] = useState("home")
  const [tabs, setTabs] = useState<Tab[]>([])
  const [ready, setReady] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenLeft, setFullscreenLeft] = useState(8)
  useEffect(() => {
    if (!visible || !fullscreen) return
    const updateBounds = () => {
      const inset = document.querySelector('[data-slot="sidebar-inset"]')
      if (inset) {
        const rect = inset.getBoundingClientRect()
        setFullscreenLeft(Math.max(8, Math.round(rect.left)))
      } else {
        setFullscreenLeft(8)
      }
    }
    updateBounds()
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateBounds) : null
    const inset = document.querySelector('[data-slot="sidebar-inset"]')
    if (inset && observer) observer.observe(inset)
    window.addEventListener("resize", updateBounds)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", updateBounds)
    }
  }, [visible, fullscreen])
  useEffect(() => {
    let active = true
    setTabs([]); setActiveTab("home"); setReady(false)
    if (!sessionID) return () => { active = false }
    void api.get("/sidebar/tabs", { params: { session_id: sessionID } }).then(({ data: result }) => {
      if (!active) return
      setTabs(Array.isArray(result.tabs) ? result.tabs : [])
      setActiveTab(result.activeTab || "home")
    }).catch(() => { if (active) { setTabs([]); setActiveTab("home") } }).finally(() => { if (active) setReady(true) })
    return () => { active = false }
  }, [sessionID])
  const selectTab = (id: string) => { setActiveTab(id); if (sessionID) void api.put("/sidebar/tabs/active", { session_id: sessionID, active_tab: id }) }
  const createTab = async (type: string, label: string, state: Record<string, unknown> = {}, requestedID?: string) => {
    if (!sessionID) return ""
    const { data: tab } = await api.post("/sidebar/tabs", { id: requestedID, session_id: sessionID, type, label, state })
    setTabs((current) => [...current, tab]); setActiveTab(tab.id)
    return tab.id as string
  }
  const updateTab = async (id: string, state: Record<string, unknown>, label?: string) => {
    if (!sessionID) return
    const { data: updated } = await api.put(`/sidebar/tabs/${encodeURIComponent(id)}`, { session_id: sessionID, state, label })
    setTabs((current) => current.map((tab) => tab.id === id ? updated : tab))
  }
  const closeTab = async (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    await api.delete(`/sidebar/tabs/${encodeURIComponent(id)}`, { params: { session_id: sessionID } })
    setTabs((current) => current.filter((tab) => tab.id !== id))
    if (activeTab === id) selectTab(tabs[index - 1]?.id ?? tabs[index + 1]?.id ?? "home")
  }
  useEffect(() => {
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; label?: string }>).detail
      if (!detail?.type) return
      open = true
      listeners.forEach((listener) => listener())
      if (!sessionID) return
      const existing = tabs.find((tab) => tab.type === detail.type)
      if (existing) selectTab(existing.id)
      else void createTab(detail.type, detail.label || detail.type)
    }
    const onToggleFullscreen = () => {
      open = true
      listeners.forEach((listener) => listener())
      setFullscreen((current) => !current)
    }
    window.addEventListener("veloce:sidebar-open-tab", onOpenTab)
    window.addEventListener("veloce:sidebar-toggle-fullscreen", onToggleFullscreen)
    return () => {
      window.removeEventListener("veloce:sidebar-open-tab", onOpenTab)
      window.removeEventListener("veloce:sidebar-toggle-fullscreen", onToggleFullscreen)
    }
  }, [sessionID, tabs])
  if (!sessionID) return null
  const active = tabs.find((tab) => tab.id === activeTab)
  const tabData = { ...data, activeTab, tabs, activeTabState: active?.state ?? {}, onSelectTab: selectTab, onCreateTab: createTab, onUpdateTab: updateTab, onCloseTab: closeTab }
  const panel = <>
    <ResizableSidebar
      storageKey="chat-workspace"
      side="right"
      defaultWidth={360}
      minWidth={288}
      maxWidth={Infinity}
      resizable={!fullscreen}
      style={fullscreen ? { left: fullscreenLeft, right: 8, width: "auto" } : undefined}
      className={`fixed ${topOffset} bottom-2 right-2 z-50 flex ${panelHeight} max-w-[calc(100vw-1rem)] origin-right rounded-2xl shadow-lg transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none ${visible ? "scale-100 opacity-100" : "pointer-events-none scale-[0.98] opacity-0"}`}
    >
    <aside id="chat-right-sidebar" aria-label={zh ? "工具" : "Tools"} aria-hidden={!visible} inert={!visible || undefined} className="flex h-full min-h-0 w-full flex-col overflow-y-auto overscroll-contain rounded-2xl border border-border bg-background p-3">
      <div className="mb-3 flex shrink-0 items-center justify-between border-b border-border pb-2">
        <span className="text-sm font-semibold">{zh ? "工具" : "Tools"}</span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label={fullscreen ? (zh ? "退出全屏" : "Exit fullscreen") : (zh ? "全屏显示" : "Fullscreen")}
            title={fullscreen ? (zh ? "退出全屏" : "Exit fullscreen") : (zh ? "全屏显示" : "Fullscreen")}
            onClick={() => setFullscreen((current) => !current)}
          >
            {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={zh ? "关闭工具" : "Close tools"} onClick={() => { open = false; listeners.forEach((listener) => listener()) }}><X size={16} /></Button>
        </div>
      </div>
      <div className="mb-3 flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border pb-2" role="tablist">
        <button type="button" role="tab" aria-selected={activeTab === "home"} className={`flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium ${activeTab === "home" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`} onClick={() => selectTab("home")}>{zh ? "主页" : "Home"}</button>
        {tabs.map((tab) => <span key={tab.id} className={`flex shrink-0 items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium ${activeTab === tab.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}><button type="button" role="tab" aria-selected={activeTab === tab.id} onClick={() => selectTab(tab.id)}>{tab.label}</button><button type="button" aria-label={zh ? "关闭标签页" : "Close tab"} title={zh ? "关闭标签页" : "Close tab"} onClick={() => void closeTab(tab.id)}><X size={13} /></button></span>)}
        <button type="button" role="tab" aria-selected={activeTab === "new"} className={`flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium ${activeTab === "new" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`} onClick={() => selectTab("new")}>{zh ? "新建" : "New"}</button>
      </div>
      <DashboardSlot name="chat.sidebar.panels" scope="/chat" data={tabData} className={activeTab === "home" ? "flex min-h-0 flex-col gap-3" : "hidden"} />
      <DashboardSlot name="chat.sidebar.tab-types" scope="/chat" data={tabData} className={activeTab === "new" ? "flex min-h-0 flex-col gap-2" : "hidden"} />
      {ready && <DashboardSlot name="chat.sidebar.tab-content" scope="/chat" data={tabData} className={activeTab !== "home" && activeTab !== "new" ? "flex min-h-0 flex-1 flex-col gap-3" : "hidden"} />}
    </aside>
    </ResizableSidebar>
  </>
  return typeof document === "undefined" ? panel : createPortal(panel, document.body)
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("frame.right-sidebar", Sidebar, "sidebar.chat", 0, "/chat")
  ctx.slot("chat.toolbar.sidebar", SidebarToggle, "sidebar.toggle", 0, "/chat")
  ctx.paletteCommand({
    id: "sidebar.toggle",
    category: (lang) => (lang === "zh" ? "工具栏" : "Sidebar"),
    title: (lang) => (lang === "zh" ? "打开/收起右侧工具栏" : "Toggle right tools sidebar"),
    keywords: ["sidebar", "tools", "panel", "工具栏", "侧边栏"],
    icon: PanelRightOpen,
    run: () => {
      open = !open
      listeners.forEach((listener) => listener())
    },
    order: 30,
  })
  ctx.paletteCommand({
    id: "sidebar.fullscreen",
    category: (lang) => (lang === "zh" ? "工具栏" : "Sidebar"),
    title: (lang) => (lang === "zh" ? "切换右侧工具栏全屏" : "Toggle right sidebar fullscreen"),
    keywords: ["sidebar", "fullscreen", "maximize", "全屏", "工具栏"],
    icon: Maximize2,
    run: () => {
      window.dispatchEvent(new CustomEvent("veloce:sidebar-toggle-fullscreen"))
    },
    order: 31,
  })
}
