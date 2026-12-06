import { useEffect, useMemo, useState } from "react"
import { NavLink, useLocation } from "react-router-dom"
import { LayoutGrid } from "lucide-react"
import { cn } from "@/lib/utils"
import { DashboardSlot } from "@/lib/slots"
import { useI18n } from "@/lib/i18n"
import { nav, subscribeExtensions } from "@/extension"
import { navItemLabel, type DashboardIconComponent, type DashboardNavItem } from "@/runtime"

interface ActivityGroup {
  id: string
  label: string
  order: number
  icon: DashboardIconComponent
  items: DashboardNavItem[]
}

function groupNavItems(
  items: DashboardNavItem[],
  t: (key: string) => string,
  zh: boolean,
): ActivityGroup[] {
  const map = new Map<string, ActivityGroup>()
  for (const item of items) {
    const rawGroup = item.group
    const groupId = typeof rawGroup === "string" ? rawGroup : rawGroup?.id || "general"
    let group = map.get(groupId)
    if (!group) {
      const label =
        typeof rawGroup === "object" && rawGroup
          ? rawGroup.labelKey
            ? t(rawGroup.labelKey)
            : rawGroup.label || groupId
          : groupId === "general"
            ? zh
              ? "导航"
              : "Explorer"
            : groupId
      const order =
        typeof rawGroup === "object" && rawGroup?.order !== undefined
          ? rawGroup.order
          : groupId === "general"
            ? 0
            : 50
      group = {
        id: groupId,
        label,
        order,
        icon: item.icon || LayoutGrid,
        items: [],
      }
      map.set(groupId, group)
    } else {
      if (typeof rawGroup === "object" && rawGroup) {
        if (rawGroup.labelKey) group.label = t(rawGroup.labelKey)
        else if (rawGroup.label) group.label = rawGroup.label
        if (rawGroup.order !== undefined) group.order = rawGroup.order
      }
      if (group.icon === LayoutGrid && item.icon) group.icon = item.icon
    }
    group.items.push(item)
  }
  return [...map.values()].sort((a, b) => a.order - b.order)
}

export function Sidebar({ className, onNavigate }: { className?: string; onNavigate?: () => void }) {
  const [, refresh] = useState(0)
  const { t, language } = useI18n()
  const location = useLocation()
  const zh = language === "zh"

  useEffect(() => subscribeExtensions(() => refresh((value) => value + 1)), [])
  const extensionItems = nav()
  const groups = useMemo(
    () => groupNavItems(extensionItems, t, zh),
    [extensionItems, t, zh],
  )

  const matchedGroupId = useMemo(() => {
    for (const group of groups) {
      if (group.items.some((item) => location.pathname === item.path || location.pathname.startsWith(`${item.path}/`))) {
        return group.id
      }
    }
    return groups[0]?.id || "general"
  }, [groups, location.pathname])

  const [activeGroupId, setActiveGroupId] = useState(matchedGroupId)
  const [panelCollapsed, setPanelCollapsed] = useState(false)

  useEffect(() => {
    if (!groups.some((g) => g.id === activeGroupId)) {
      setActiveGroupId(matchedGroupId)
    }
  }, [groups, activeGroupId, matchedGroupId])

  const activeGroup = groups.find((g) => g.id === activeGroupId) || groups[0]

  return (
    <aside
      className={cn(
        "flex h-full min-w-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground select-none",
        className,
      )}
    >
      {/* VS Code Activity Bar (left icon rail) */}
      <div className="flex w-12 shrink-0 flex-col items-center border-r border-sidebar-border/80 bg-sidebar py-1.5">
        <div className="flex w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
          {groups.map((group) => {
            const Icon = group.icon
            const isActive = !panelCollapsed && activeGroup?.id === group.id
            return (
              <button
                key={group.id}
                type="button"
                title={group.label}
                aria-label={group.label}
                aria-pressed={isActive}
                onClick={() => {
                  if (activeGroup?.id === group.id) {
                    setPanelCollapsed((v) => !v)
                  } else {
                    setActiveGroupId(group.id)
                    setPanelCollapsed(false)
                  }
                }}
                className={cn(
                  "relative flex h-11 w-full items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
                  isActive
                    ? "text-sidebar-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:bg-primary"
                    : "text-sidebar-foreground/55 hover:text-sidebar-foreground",
                )}
              >
                <Icon size={20} strokeWidth={1.75} />
              </button>
            )
          })}
        </div>

        {/* Activity Bar Bottom (profile / settings slot) */}
        <DashboardSlot
          name="sidebar.footer"
          className="mt-auto flex w-full shrink-0 flex-col items-center gap-1 border-t border-sidebar-border/60 pt-2"
        />
      </div>

      {/* VS Code Primary Side Bar (section list) */}
      {!panelCollapsed && activeGroup && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-sidebar-border/70 px-3">
            <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-sidebar-foreground/70">
              {activeGroup.label}
            </span>
          </div>

          <nav className="min-h-0 flex-1 overflow-y-auto py-1.5">
            <DashboardSlot name="sidebar.navigation.before" />
            <div className="space-y-0.5">
              {activeGroup.items.map((item) => (
                <NavLink
                  key={item.id}
                  to={item.path}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      "relative flex h-8 min-w-0 items-center gap-2.5 px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring",
                      isActive
                        ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-primary"
                        : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                    )
                  }
                >
                  {item.icon ? <item.icon size={15} className="shrink-0 opacity-85" /> : null}
                  <span className="min-w-0 truncate">{navItemLabel(item, t)}</span>
                </NavLink>
              ))}
            </div>
            <DashboardSlot name="sidebar.navigation.after" />
          </nav>
        </div>
      )}
    </aside>
  )
}
