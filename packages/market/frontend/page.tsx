import {
  ArrowLeft,
  ExternalLink,
  Puzzle,
  RefreshCw,
  Search,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  PageTitleSlot,
  ResizableSidebar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  api,
  cn,
  useEffect,
  useI18n,
  useQuery,
  useMutation,
  useQueryClient,
  useConfirmDialog,
  useSearchParams,
  useState,
} from "@velocelab/dashboard/frontend";
import { categories, isInstanceAction, type PackageAction, type RegistryIndex, type RegistryPackage } from "../src/types";
import { displayDate, filterPackages, localizedText, safeLink } from "./model";

type RequestError = Error & { response?: { status?: number; data?: { error?: string } } };
type ActionRequest = { name: string; action: PackageAction; instanceId?: string };

function RestartNotice() {
  const { t } = useI18n();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const deadline = Date.now() + 60_000;
    async function checkDashboard() {
      try {
        const { data } = await api.get("/dashboard/manifest", {
          params: { _: Date.now() }, signal: controller.signal, timeout: 3_000,
        });
        // An offline PWA or reverse proxy can return an HTML shell with HTTP 200.
        if (!controller.signal.aborted && typeof data?.revision === "string" && Array.isArray(data.entries) && Array.isArray(data.assets)) {
          window.location.reload();
          return;
        }
      } catch { /* The worker can be unreachable while restarting. */ }
      if (controller.signal.aborted) return;
      if (Date.now() >= deadline) setTimedOut(true);
      else timer = window.setTimeout(checkDashboard, 1_000);
    }
    // The previous worker schedules exit 500 ms after acknowledging the action.
    let timer = window.setTimeout(checkDashboard, 1_500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);
  return (
    <div role="status" className="space-y-2 text-sm">
      <p>{t(timedOut ? "market.restartTimeout" : "market.restarting")}</p>
      <Button variant="outline" onClick={() => window.location.reload()}>{t("market.reload")}</Button>
    </div>
  );
}

function ErrorState({ title, detail, retry }: { title: string; detail?: string; retry?: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-3 text-sm">
      <p className="text-destructive">{title}</p>
      {detail && <p className="text-muted-foreground">{detail}</p>}
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          {t("market.retry")}
        </Button>
      )}
    </div>
  );
}

function PackageDetail({ item, canManage, canConfigure, busy, onAction }: {
  item: RegistryPackage;
  canManage: boolean;
  canConfigure: boolean;
  busy: boolean;
  onAction: (action: PackageAction, item: RegistryPackage, instanceId?: string) => void;
}) {
  const { t, language } = useI18n();
  const published = displayDate(item.publishedAt, language);
  const links = ([
    ["npm", item.npmUrl],
    ["homepage", item.homepage],
    ["repository", item.repository],
  ] as const)
    .map(([label, value]) => ({ label, href: safeLink(value) }))
    .filter((link) => link.href);
  const metadata = [
    ["version", item.version],
    ["category", t(`market.categories.${item.category}`)],
    ["author", item.author],
    ["license", item.license],
    ["published", published],
    ["downloads", item.downloadsMonthly?.toLocaleString(language)],
  ].filter(([, value]) => value);
  const peers = Object.entries(item.peerDependencies ?? {});
  const services = item.depend ?? [];
  const hasDependencies = peers.length > 0 || services.length > 0;

  return (
    <article className="market-detail-container space-y-5">
      <header className="min-w-0 space-y-3">
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-3xl font-bold">
            <span className="min-w-0 break-words">
              {localizedText(item.title, language) || item.name}
            </span>
            <Badge variant="secondary">
              {item.official ? t("market.official") : t("market.community")}
            </Badge>
          </h1>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
            {item.name}
          </p>
        </div>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
          {localizedText(item.description, language) || t("market.noDescription")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">
            {item.installed ? `${t("market.downloaded")} · v${item.currentVersion}` : t("market.notDownloaded")}
          </Badge>
          {item.updateAvailable && <Badge>{t("market.updates")}</Badge>}
        </div>
        {item.builtin && <p className="text-xs text-muted-foreground">{t("market.builtinHint")}</p>}
        {canManage && !item.builtin && (
          <div className="flex flex-wrap gap-2">
            {!item.installed && !item.localOnly && (
              <Button disabled={busy} onClick={() => onAction("download", item)}>{t("market.download")}</Button>
            )}
            {item.canUpdate && (
              <Button disabled={busy} onClick={() => onAction("update", item)}>{t("market.update")}</Button>
            )}
            {item.canUninstall && (
              <Button variant="destructive" disabled={busy} onClick={() => onAction("uninstall", item)}>{t("market.uninstall")}</Button>
            )}
            {item.installed && !item.canUninstall && (
              <p className="text-xs text-muted-foreground">{t("market.transitiveHint")} {item.requiredBy?.join(", ")}</p>
            )}
            {!!item.updateConflicts?.length && <p className="text-xs text-muted-foreground">{t("market.incompatible")} {item.updateConflicts.join(", ")}</p>}
          </div>
        )}
        {(item.installed || !!item.instances?.length) && (
          <section className="space-y-2" aria-label={t("market.instances")}>
            <h2 className="text-sm font-medium">{t("market.instances")}</h2>
            {item.instances?.length ? item.instances.map(instance => (
              <div key={instance.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-xs">{instance.id}</span>
                  <Badge variant="outline">{t(instance.enabled ? "market.enabled" : "market.disabled")}</Badge>
                  {canConfigure && <>
                    <Button size="sm" variant="outline" disabled={busy || instance.requiredBy.length > 0 || (!instance.enabled && !item.installed)}
                      onClick={() => onAction(instance.enabled ? "disable" : "enable", item, instance.id)}>
                      {t(instance.enabled ? "market.disable" : "market.enable")}
                    </Button>
                    <Button size="sm" variant="destructive" disabled={busy || instance.requiredBy.length > 0}
                      onClick={() => onAction("delete", item, instance.id)}>{t("market.delete")}</Button>
                  </>}
                </div>
                {instance.requiredBy.length > 0 && <p className="text-xs text-muted-foreground">{t("market.requiredBy")} {instance.requiredBy.join(", ")}</p>}
              </div>
            )) : canConfigure ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onAction("enable", item)}>{t("market.enableDefault")}</Button>
            ) : <p className="text-xs text-muted-foreground">{t("market.noInstances")}</p>}
          </section>
        )}
        {item.keywords.length > 0 && (
          <div aria-label={t("market.keywords")} className="flex flex-wrap gap-2">
            {item.keywords.map((keyword, index) => (
              <Badge
                variant="outline"
                key={`${keyword}-${index}`}
                className="h-auto max-w-full whitespace-normal break-all"
              >
                {keyword}
              </Badge>
            ))}
          </div>
        )}
        {links.length > 0 && (
          <div aria-label={t("market.links")} className="flex flex-wrap gap-2">
            {links.map(({ label, href }) => (
              <Button key={label} variant="outline" asChild>
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {t(`market.${label}`)}
                  <ExternalLink size={16} />
                </a>
              </Button>
            ))}
          </div>
        )}
      </header>

      <PageTitleSlot />

      <div className={cn("grid min-w-0 items-start gap-4", hasDependencies && "market-detail-columns")}>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{t("market.details")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-3 text-sm">
              {metadata.map(([key, value]) => (
                <div key={key} className="market-metadata-row grid min-w-0 gap-3">
                  <dt className="text-muted-foreground">{t(`market.${key}`)}</dt>
                  <dd className="min-w-0 break-all">{value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        {hasDependencies && (
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="text-base">
                {t(peers.length ? "market.dependencies" : "market.services")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {peers.length > 0 && (
                <dl className="space-y-3 text-sm">
                  {peers.map(([name, version]) => (
                    <div key={name} className="flex min-w-0 flex-wrap justify-between gap-x-4 gap-y-1">
                      <dt className="min-w-0 break-all font-mono">{name}</dt>
                      <dd className="min-w-0 break-all font-mono text-muted-foreground">{version}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {services.length > 0 && (
                <div className="space-y-2">
                  {peers.length > 0 && (
                    <p className="text-sm text-muted-foreground">{t("market.services")}</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {services.map((name, index) => (
                      <Badge
                        key={`${name}-${index}`}
                        variant="outline"
                        className="h-auto max-w-full whitespace-normal break-all font-mono text-xs"
                      >
                        {name}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </article>
  );
}

export default function Market() {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const category = categories.includes(params.get("category") as typeof categories[number])
    ? params.get("category")!
    : "";
  const rawSource = params.get("source");
  const source = rawSource === "official" || rawSource === "community" ? rawSource : "";
  const rawStatus = params.get("status") ?? "";
  const status = ["downloaded", "notDownloaded", "updates"].includes(rawStatus) ? rawStatus : "";
  const selected = params.get("package") ?? "";
  const updateParam = (name: string, value: string, replace = false) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace });
  };
  const list = useQuery<RegistryIndex>({
    queryKey: ["market", "packages"],
    queryFn: async ({ signal }) => (await api.get("/market/packages", { signal })).data,
    staleTime: 60_000,
    retry: 1,
  });
  const visible = filterPackages(list.data?.packages ?? [], query, category, source, status);
  const name = selected || visible[0]?.name || "";
  const detail = useQuery<RegistryPackage, RequestError>({
    queryKey: ["market", "package", name],
    queryFn: async ({ signal }) => (await api.get("/market/package", { params: { name }, signal })).data,
    enabled: Boolean(name),
    staleTime: 60_000,
    retry: (count, error) => ![400, 404].includes(error.response?.status ?? 0) && count < 1,
  });
  const detailStatus = detail.error?.response?.status;
  const operation = useMutation<{ restartRequired: boolean }, RequestError, ActionRequest>({
    mutationFn: async (body) => (await api.post("/market/package/action", body, { timeout: 360_000 })).data,
    onError: () => { void client.invalidateQueries({ queryKey: ["market"] }); },
  });
  const onAction = async (action: PackageAction, item: RegistryPackage, instanceId?: string) => {
    if (operation.isPending || operation.isSuccess) return;
    const accepted = await confirm({
      title: `${t(`market.${action}`)} · ${instanceId ?? item.name}`,
      description: t(action === "uninstall" || isInstanceAction(action) ? `market.${action}Confirm` : "market.operationConfirm"),
      confirmLabel: t(`market.${action}`),
      destructive: action === "uninstall" || action === "delete",
    });
    if (accepted) operation.mutate({ action, name: item.name, instanceId });
  };
  const listBody = (
    <aside className="flex h-full min-h-0 w-full flex-col border-r bg-card">
      <div className="market-filter-container shrink-0 space-y-2 border-b px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle size={16} />
            {t("market.title")}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("market.refresh")}
            title={t("market.refresh")}
            disabled={list.isFetching}
            onClick={() => {
              void list.refetch();
              if (name) void detail.refetch();
            }}
          >
            <RefreshCw size={16} className={cn(list.isFetching && "animate-spin")} />
          </Button>
        </div>
        <div className="relative">
          <Search
            size={15}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            className="pl-8"
            aria-label={t("market.search")}
            placeholder={t("market.search")}
            value={query}
            onChange={(event) => updateParam("q", event.target.value, true)}
          />
        </div>
        <div className="market-filters grid min-w-0 gap-2">
          <Select
            value={category || "all"}
            onValueChange={(value) => updateParam("category", value === "all" ? "" : value, true)}
          >
            <SelectTrigger className="min-w-0 w-full" aria-label={t("market.category")}>
              <SelectValue className="min-w-0 flex-1">
                <span className="min-w-0 truncate">
                  {category ? t(`market.categories.${category}`) : t("market.allCategories")}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("market.allCategories")}</SelectItem>
              {categories.map((value) => (
                <SelectItem key={value} value={value}>{t(`market.categories.${value}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={source || "all"}
            onValueChange={(value) => updateParam("source", value === "all" ? "" : value, true)}
          >
            <SelectTrigger className="min-w-0 w-full" aria-label={t("market.source")}>
              <SelectValue className="min-w-0 flex-1">
                <span className="min-w-0 truncate">
                  {source ? t(`market.${source}`) : t("market.allSources")}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("market.allSources")}</SelectItem>
              <SelectItem value="official">{t("market.official")}</SelectItem>
              <SelectItem value="community">{t("market.community")}</SelectItem>
            </SelectContent>
          </Select>
          <Select value={status || "all"} onValueChange={(value) => updateParam("status", value === "all" ? "" : value, true)}>
            <SelectTrigger className="min-w-0 w-full" aria-label={t("market.downloadStatus")}>
              <SelectValue className="min-w-0 flex-1">
                <span className="min-w-0 truncate">{t(status ? `market.${status}` : "market.allPackages")}</span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("market.allPackages")}</SelectItem>
              <SelectItem value="downloaded">{t("market.downloaded")}</SelectItem>
              <SelectItem value="notDownloaded">{t("market.notDownloaded")}</SelectItem>
              <SelectItem value="updates">{t("market.updates")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!list.isLoading && !list.isError && (
          <p className="text-xs text-muted-foreground">
            {visible.length} {t("market.matches")}
          </p>
        )}
      </div>

      <nav aria-label={t("market.title")} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {list.isLoading ? (
          <div role="status" aria-label={t("market.loading")} className="space-y-2 p-1">
            {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-11 w-full" />)}
          </div>
        ) : list.isError ? (
          <div className="p-3">
            <ErrorState
              title={t("market.listFailed")}
              detail={t("market.unavailable")}
              retry={() => { void list.refetch(); }}
            />
          </div>
        ) : visible.length === 0 ? (
          <div className="space-y-2 p-3 text-sm text-muted-foreground">
            <p>{t("market.empty")}</p>
            <p>{t(list.data?.packages.length ? "market.emptyHint" : "market.registryEmpty")}</p>
          </div>
        ) : visible.map((item) => {
          const packageBadge = `v${item.version} · ${item.official ? t("market.official") : t("market.community")}`;
          return (
            <button
              key={item.name}
              type="button"
              aria-current={name === item.name ? "true" : undefined}
              onClick={() => updateParam("package", item.name)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
                name === item.name ? "bg-primary text-primary-foreground" : "hover:bg-muted",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {localizedText(item.title, language) || item.name}
                </span>
                <span className={cn(
                  "block truncate font-mono text-xs",
                  name === item.name ? "text-primary-foreground/70" : "text-muted-foreground",
                )}>
                  {item.name}
                </span>
              </span>
              <Badge
                variant="secondary"
                title={packageBadge}
                className={cn(
                  "market-row-badge shrink-0 text-xs",
                  name === item.name && "border-transparent bg-primary-foreground/15 text-primary-foreground",
                )}
              >
                <span className="min-w-0 truncate">{packageBadge}</span>
              </Badge>
            </button>
          );
        })}
      </nav>

      {list.data && (
        <div className="shrink-0 border-t px-3 py-3 text-xs text-muted-foreground">
          {t("market.updated")} {displayDate(list.data.updatedAt, language) || "—"}
        </div>
      )}
    </aside>
  );

  return (
    <div className="flex h-full min-h-0">
      {confirmDialog}
      <ResizableSidebar
        storageKey="market-list"
        side="left"
        defaultWidth={300}
        minWidth={220}
        maxWidth={440}
        className="hidden lg:block lg:h-full"
      >
        {listBody}
      </ResizableSidebar>
      <div className={cn("min-h-0 w-full lg:hidden", selected ? "hidden" : "block")}>
        {listBody}
      </div>
      <section
        aria-label={t("market.details")}
        className={cn("min-w-0 flex-1 overflow-y-auto", selected ? "block" : "hidden lg:block")}
      >
        <div className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8">
          {list.data?.registryUnavailable && (
            <p role="status" className="text-sm text-muted-foreground">{t("market.localFallback")}</p>
          )}
          {list.data && !list.data.canManage && (
            <p className="text-sm text-muted-foreground">{list.data.canConfigure ? "" : t("market.readOnly")} {list.data.managementReason}</p>
          )}
          {operation.isPending && (
            <p role="status" className="text-sm">{t("market.operating")} {operation.variables.name}</p>
          )}
          {operation.isError && (
            <ErrorState title={t("market.operationFailed")} detail={`${operation.variables.name}: ${operation.error.response?.data?.error || t("market.operationUnknown")}`} />
          )}
          {operation.isSuccess && operation.data.restartRequired && <RestartNotice />}
          <div className="lg:hidden">
            <Button variant="outline" className="gap-2" onClick={() => updateParam("package", "")}>
              <ArrowLeft size={16} />
              {t("market.back")}
            </Button>
          </div>
          {!name ? (
            <p className="text-sm text-muted-foreground">{t("market.select")}</p>
          ) : detail.isLoading ? (
            <div role="status" aria-label={t("market.loading")} className="space-y-6">
              <Skeleton className="market-detail-skeleton h-12" />
              <Card>
                <CardContent className="space-y-3">
                  {[0, 1, 2].map((key) => <Skeleton key={key} className="h-12 w-full" />)}
                </CardContent>
              </Card>
            </div>
          ) : detail.isError ? (
            <ErrorState
              title={t(detailStatus === 404 ? "market.notFound" : detailStatus === 400 ? "market.invalidName" : "market.detailFailed")}
              detail={detailStatus === 404 || detailStatus === 400 ? undefined : t("market.unavailable")}
              retry={detailStatus === 404 || detailStatus === 400 ? undefined : () => { void detail.refetch(); }}
            />
          ) : detail.data ? (
            <PackageDetail item={detail.data} canManage={list.data?.canManage === true} canConfigure={list.data?.canConfigure === true} busy={operation.isPending || operation.isSuccess} onAction={onAction} />
          ) : null}
        </div>
      </section>
    </div>
  );
}
