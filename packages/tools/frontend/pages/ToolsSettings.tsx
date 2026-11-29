import { useMemo } from "react"
import { Loader2, Plug, Wrench } from "lucide-react"
import { Badge, Card, CardContent, CardHeader, CardTitle, api, useI18n, useQuery } from "@velocelab/dashboard/frontend"

interface Tool { name: string; description: string; parameters: Record<string, unknown>; deferred?: boolean }

export default function ToolsSettings() {
  const { t, language } = useI18n()
  const zh = language === "zh"
  const tools = useQuery<{ tools: Tool[] }>({ queryKey: ["tools", "registered"], queryFn: async () => (await api.get("/tools")).data })
  const registered = useMemo(() => tools.data?.tools ?? [], [tools.data])
  return <div className="space-y-6">
    <div>
      <h1 className="flex items-center gap-2 text-3xl font-bold"><Wrench size={22} />{t("tools.title")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {zh
          ? "查看已注册的聊天工具。工具由插件按会话状态动态插拔（含按需挂载与运行时临时工具）。"
          : "Registered chat tools. Plugins dynamically mount and unmount tools per session at runtime."}
      </p>
    </div>
    <Card><CardHeader><CardTitle className="text-base">{t("tools.registered")} ({registered.length})</CardTitle></CardHeader><CardContent className="space-y-2">
      {tools.isLoading && <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 size={16} className="animate-spin" />{t("tools.loading")}</div>}
      {!tools.isLoading && !registered.length && <p className="py-6 text-sm text-muted-foreground">{t("tools.empty")}</p>}
      {registered.map((tool) => <div key={tool.name} className="flex items-start gap-3 rounded-md border p-3">
        {tool.deferred ? <Plug size={17} className="mt-0.5 shrink-0 text-primary/70" /> : <Wrench size={17} className="mt-0.5 shrink-0 text-muted-foreground" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-medium">{tool.name}</span>
            <Badge variant={tool.deferred ? "outline" : "secondary"}>
              {tool.deferred ? (zh ? "按需动态挂载" : "Deferred / Dynamic") : (zh ? "默认挂载" : "Default")}
            </Badge>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{tool.description}</p>
        </div>
      </div>)}
    </CardContent></Card>
  </div>
}
