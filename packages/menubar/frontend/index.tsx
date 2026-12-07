import { useEffect, useMemo, useState } from "react"
import {
  api,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  frameHome,
  nav,
  navItemLabel,
  paletteCommands,
  subscribeExtensions,
  useI18n,
  type DashboardContext,
} from "@velocelab/dashboard/frontend"

type MenuBarAction =
  | { kind: "open-tab"; path: string; title?: string }
  | { kind: "command"; commandId: string }
  | { kind: "event"; name: string; detail?: Record<string, unknown> }
  | { kind: "url"; url: string }

interface MenuBarItem {
  id: string
  label: string
  labelZh?: string
  group?: string
  order?: number
  shortcut?: string
  action: MenuBarAction
}

interface MenuBarMenu {
  id: string
  label: string
  labelZh?: string
  mnemonic?: string
  order?: number
  items: MenuBarItem[]
}

type MenuBarRegistrationDetail = { menu?: MenuBarMenu; menuId?: string; item?: MenuBarItem }

function readQueuedRegistrations(): MenuBarRegistrationDetail[] {
  if (typeof window === "undefined") return []
  const queue = (window as unknown as { __veloceMenuBarRegistrations?: MenuBarRegistrationDetail[] }).__veloceMenuBarRegistrations
  return Array.isArray(queue) ? queue : []
}

function applyRegistration(prev: MenuBarMenu[], detail: MenuBarRegistrationDetail): MenuBarMenu[] {
  if (detail.menu) {
    return [...prev.filter((m) => m.id !== detail.menu!.id), detail.menu!]
  }
  if (detail.menuId && detail.item) {
    const existing = prev.find((m) => m.id === detail.menuId)
    if (existing) {
      return prev.map((m) =>
        m.id === detail.menuId
          ? { ...m, items: [...m.items.filter((i) => i.id !== detail.item!.id), detail.item!] }
          : m,
      )
    }
    return [...prev, { id: detail.menuId!, label: detail.menuId!, order: 50, items: [detail.item!] }]
  }
  return prev
}

function executeAction(action: MenuBarAction, language: string) {
  if (action.kind === "open-tab") {
    window.dispatchEvent(
      new CustomEvent("veloce:framework-open-tab", {
        detail: { path: action.path, title: action.title },
      }),
    )
    return
  }
  if (action.kind === "event") {
    window.dispatchEvent(new CustomEvent(action.name, { detail: action.detail, cancelable: true }))
    return
  }
  if (action.kind === "url") {
    window.open(action.url, "_blank", "noopener,noreferrer")
    return
  }
  if (action.kind === "command") {
    const cmd = paletteCommands().find((item) => item.id === action.commandId)
    if (cmd?.run) {
      void cmd.run({
        language,
        pathname: window.location.pathname,
        navigate: (path) =>
          window.dispatchEvent(
            new CustomEvent("veloce:framework-open-tab", { detail: { path } }),
          ),
        close: () => undefined,
      })
    } else if (cmd?.path) {
      window.dispatchEvent(
        new CustomEvent("veloce:framework-open-tab", { detail: { path: cmd.path } }),
      )
    }
  }
}

function MenuBar() {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const [, refresh] = useState(0)
  const [remoteMenus, setRemoteMenus] = useState<MenuBarMenu[]>([])
  const [clientMenus, setClientMenus] = useState<MenuBarMenu[]>(() =>
    readQueuedRegistrations().reduce((acc, item) => applyRegistration(acc, item), [] as MenuBarMenu[]),
  )
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)

  useEffect(() => subscribeExtensions(() => refresh((v) => v + 1)), [])

  useEffect(() => {
    let active = true
    void api
      .get("/menubar/menus")
      .then(({ data }) => {
        if (!active) return
        setRemoteMenus(Array.isArray(data?.menus) ? data.menus : [])
      })
      .catch(() => {
        if (active) setRemoteMenus([])
      })
    return () => {
      active = false
    }
  }, [])

  // Allow frontend plugins to register extra menus or items dynamically
  useEffect(() => {
    const onRegister = (event: Event) => {
      const detail = (event as CustomEvent<MenuBarRegistrationDetail>).detail
      if (!detail) return
      setClientMenus((prev) => applyRegistration(prev, detail))
    }
    window.addEventListener("veloce:menubar-register", onRegister)
    return () => window.removeEventListener("veloce:menubar-register", onRegister)
  }, [])

  const homePath = frameHome("chat", "")

  const mergedMenus = useMemo<MenuBarMenu[]>(() => {
    const goNavItems: MenuBarItem[] = nav("chat").map((item, idx) => ({
      id: `go:${item.path}`,
      label: navItemLabel(item, t),
      group: "pages",
      order: 10 + idx,
      action: { kind: "open-tab", path: item.path, title: navItemLabel(item, t) },
    }))

    const builtins: MenuBarMenu[] = [
      {
        id: "file",
        label: "File",
        labelZh: "文件",
        mnemonic: "F",
        order: 10,
        items: [
          ...(homePath
            ? [
                {
                  id: "file.new-tab",
                  label: "New Tab",
                  labelZh: "新建标签页",
                  group: "1_new",
                  order: 10,
                  shortcut: "Ctrl+N",
                  action: { kind: "open-tab", path: `${homePath}?new_session=1`, title: zh ? "新对话" : "New Chat" } as MenuBarAction,
                },
              ]
            : []),
          {
            id: "file.settings",
            label: "Preferences / Settings",
            labelZh: "首选项 / 设置",
            group: "2_prefs",
            order: 20,
            shortcut: "Ctrl+,",
            action: { kind: "event", name: "veloce:framework-open-settings" },
          },
          {
            id: "file.reload",
            label: "Reload Window",
            labelZh: "重新加载窗口",
            group: "3_window",
            order: 90,
            shortcut: "Ctrl+R",
            action: { kind: "command", commandId: "app.reload" },
          },
        ],
      },
      {
        id: "edit",
        label: "Edit",
        labelZh: "编辑",
        mnemonic: "E",
        order: 15,
        items: [
          {
            id: "edit.undo",
            label: "Undo",
            labelZh: "撤销",
            group: "1_undo",
            order: 10,
            shortcut: "Ctrl+Z",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "undo" } },
          },
          {
            id: "edit.redo",
            label: "Redo",
            labelZh: "重做",
            group: "1_undo",
            order: 20,
            shortcut: "Ctrl+Y",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "redo" } },
          },
          {
            id: "edit.cut",
            label: "Cut",
            labelZh: "剪切",
            group: "2_clipboard",
            order: 30,
            shortcut: "Ctrl+X",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "cut" } },
          },
          {
            id: "edit.copy",
            label: "Copy",
            labelZh: "复制",
            group: "2_clipboard",
            order: 40,
            shortcut: "Ctrl+C",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "copy" } },
          },
          {
            id: "edit.paste",
            label: "Paste",
            labelZh: "粘贴",
            group: "2_clipboard",
            order: 50,
            shortcut: "Ctrl+V",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "paste" } },
          },
          {
            id: "edit.select-all",
            label: "Select All",
            labelZh: "全选",
            group: "3_select",
            order: 60,
            shortcut: "Ctrl+A",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "selectAll" } },
          },
          {
            id: "edit.find",
            label: "Find",
            labelZh: "查找",
            group: "4_find",
            order: 70,
            shortcut: "Ctrl+F",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "find" } },
          },
          {
            id: "edit.replace",
            label: "Replace",
            labelZh: "替换",
            group: "4_find",
            order: 80,
            shortcut: "Ctrl+H",
            action: { kind: "event", name: "veloce:menubar-edit", detail: { command: "replace" } },
          },
        ],
      },
      {
        id: "view",
        label: "View",
        labelZh: "查看",
        mnemonic: "V",
        order: 20,
        items: [
          {
            id: "view.palette",
            label: "Command Palette...",
            labelZh: "命令面板...",
            group: "1_palette",
            order: 10,
            shortcut: "Ctrl+K",
            action: { kind: "event", name: "veloce:framework-open-search" },
          },
          {
            id: "view.left-sidebar",
            label: "Toggle Primary Side Bar",
            labelZh: "切换主侧边栏",
            group: "2_layout",
            order: 20,
            shortcut: "Ctrl+B",
            action: { kind: "event", name: "veloce:framework-toggle-left-sidebar" },
          },
          {
            id: "view.right-sidebar",
            label: "Toggle Secondary Side Bar",
            labelZh: "切换辅助侧边栏",
            group: "2_layout",
            order: 30,
            shortcut: "Ctrl+Alt+B",
            action: { kind: "command", commandId: "sidebar.toggle" },
          },
          {
            id: "view.bottom-panel",
            label: "Toggle Panel",
            labelZh: "切换底栏面板",
            group: "2_layout",
            order: 40,
            shortcut: "Ctrl+J",
            action: { kind: "event", name: "veloce:bottombar-toggle" },
          },
        ],
      },
      {
        id: "go",
        label: "Go",
        labelZh: "转到",
        mnemonic: "G",
        order: 30,
        items: goNavItems,
      },
      {
        id: "help",
        label: "Help",
        labelZh: "帮助",
        mnemonic: "H",
        order: 90,
        items: [
          {
            id: "help.settings",
            label: "About / Settings",
            labelZh: "关于与设置",
            group: "1_about",
            order: 10,
            action: { kind: "event", name: "veloce:framework-open-settings" },
          },
        ],
      },
    ]

    const map = new Map<string, MenuBarMenu>()
    for (const m of builtins) {
      map.set(m.id, { ...m, items: [...m.items] })
    }
    for (const extra of [...remoteMenus, ...clientMenus]) {
      const existing = map.get(extra.id)
      if (existing) {
        const itemMap = new Map(existing.items.map((i) => [i.id, i]))
        for (const item of extra.items || []) itemMap.set(item.id, item)
        existing.items = [...itemMap.values()].sort((a, b) => (a.order ?? 50) - (b.order ?? 50))
        if (extra.label) existing.label = extra.label
        if (extra.labelZh) existing.labelZh = extra.labelZh
      } else {
        map.set(extra.id, {
          ...extra,
          items: [...(extra.items || [])].sort((a, b) => (a.order ?? 50) - (b.order ?? 50)),
        })
      }
    }
    return [...map.values()]
      .filter((m) => m.items.length > 0)
      .sort((a, b) => (a.order ?? 50) - (b.order ?? 50))
  }, [remoteMenus, clientMenus, homePath, t, zh])

  // Handle built-in Edit menu commands on the active element / clipboard
  useEffect(() => {
    const onEdit = async (event: Event) => {
      if (event.defaultPrevented) return
      const cmd = (event as CustomEvent<{ command?: string }>).detail?.command
      if (!cmd) return
      if (cmd === "paste") {
        try {
          const text = await navigator.clipboard.readText()
          if (text && !document.execCommand("insertText", false, text)) {
            const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
            if (active && typeof active.value === "string" && active.selectionStart !== null) {
              const start = active.selectionStart
              const end = active.selectionEnd ?? start
              active.setRangeText(text, start, end, "end")
              active.dispatchEvent(new Event("input", { bubbles: true }))
            }
          }
        } catch {
          document.execCommand("paste")
        }
        return
      }
      if (cmd === "copy" || cmd === "cut") {
        const selected = window.getSelection()?.toString() || ""
        if (selected && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(selected).catch(() => undefined)
        }
      }
      try {
        document.execCommand(cmd)
      } catch {
        // ignore
      }
    }
    window.addEventListener("veloce:menubar-edit", onEdit)
    return () => window.removeEventListener("veloce:menubar-edit", onEdit)
  }, [])

  // Alt+<mnemonic> opens the matching menu (VS Code style)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const key = event.key.toUpperCase()
      if (key.length !== 1) return
      const matched = mergedMenus.find((m) => (m.mnemonic || m.label[0] || "").toUpperCase() === key)
      if (matched) {
        event.preventDefault()
        setOpenMenuId((cur) => (cur === matched.id ? null : matched.id))
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [mergedMenus])

  return (
    <nav
      aria-label={zh ? "菜单栏" : "Menu Bar"}
      className="hidden items-center gap-0.5 select-none sm:flex"
    >
      {mergedMenus.map((menu) => {
        const baseTitle = zh ? menu.labelZh || menu.label : menu.label
        const mnemonic = menu.mnemonic || (menu.label ? menu.label[0].toUpperCase() : "")
        const title = zh && mnemonic ? `${baseTitle}(${mnemonic})` : baseTitle
        let lastGroup = ""
        return (
          <DropdownMenu
            key={menu.id}
            modal={false}
            open={openMenuId === menu.id}
            onOpenChange={(nextOpen) => setOpenMenuId(nextOpen ? menu.id : openMenuId === menu.id ? null : openMenuId)}
          >
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onPointerEnter={() => {
                  if (openMenuId !== null && openMenuId !== menu.id) {
                    setOpenMenuId(menu.id)
                  }
                }}
                className="flex h-6 items-center rounded px-2 text-xs text-foreground/85 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-muted data-[state=open]:text-foreground"
              >
                {title}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-48">
              {menu.items.map((item, idx) => {
                const group = item.group || ""
                const needSeparator = idx > 0 && group !== lastGroup
                lastGroup = group
                const label = zh ? item.labelZh || item.label : item.label
                return (
                  <div key={item.id}>
                    {needSeparator && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      onSelect={() => {
                        if (item.id === "file.reload") {
                          window.location.reload()
                          return
                        }
                        executeAction(item.action, language)
                      }}
                      className="flex items-center justify-between gap-4 text-xs"
                    >
                      <span className="truncate">{label}</span>
                      {item.shortcut && (
                        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                          {item.shortcut}
                        </span>
                      )}
                    </DropdownMenuItem>
                  </div>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      })}
    </nav>
  )
}

export default function apply(ctx: DashboardContext) {
  ctx.slot("header.brand.after", MenuBar, "menubar.top", 0)
}
