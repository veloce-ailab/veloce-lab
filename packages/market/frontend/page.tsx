import {
  ArrowLeft,
  Download,
  ExternalLink,
  PackageMinus,
  Power,
  Puzzle,
  RefreshCw,
  Search,
  Badge,
  Button,
  Card,
  CardContent,
  BadgeCheck,
  BookOpen,
  Brain,
  Ellipsis,
  Folder,
  Gauge,
  GitBranch,
  GitCommitVertical,
  Globe,
  KeyRound,
  Laptop,
  MessageCircleQuestion,
  Server,
  Shield,
  Terminal,
  Trash2,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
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
  if (!timedOut) return null;
  return (
    <div role="status" className="space-y-2 text-sm">
      <p>{t("market.restartTimeout")}</p>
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

const registryIcons = new Map(Object.entries({
  server: Server, laptop: Laptop, terminal: Terminal, "message-circle-question": MessageCircleQuestion,
  "git-commit-vertical": GitCommitVertical, "git-branch": GitBranch, folder: Folder, gauge: Gauge,
  globe: Globe, "book-open": BookOpen, brain: Brain, shield: Shield, "key-round": KeyRound,
}));

function PackageDetail({ item, indexItem, canManage, canConfigure, busy, onAction }: {
  item: RegistryPackage;
  indexItem?: RegistryPackage;
  canManage: boolean;
  canConfigure: boolean;
  busy: boolean;
  onAction: (action: PackageAction, item: RegistryPackage, instanceId?: string) => void;
}) {
  const { t, language } = useI18n();
  const title = localizedText(item.title, language) || item.name;
  const description = localizedText(item.description, language);
  const Icon = registryIcons.get(item.icon ?? "");
  const iconUrl = safeLink(item.icon);
  const published = displayDate(item.publishedAt ?? (indexItem?.version === item.version ? indexItem.publishedAt : undefined), language);
  const downloads = item.downloadsMonthly ?? indexItem?.downloadsMonthly;
  const tags = [...new Set([...(item.tags ?? indexItem?.tags ?? []), ...item.keywords])];
  const links = ([
    ["homepage", item.homepage], ["repository", item.repository], ["npm", item.npmUrl],
  ] as const).map(([label, value]) => ({ label, href: safeLink(value) })).filter(link => link.href);
  const facts = [
    ["installedVersion", item.currentVersion],
    ["releaseVersion", !item.localOnly && item.version !== item.currentVersion ? item.version : undefined],
    ["category", !item.localOnly || item.category !== "other" ? t(`market.categories.${item.category}`) : undefined],
    ["license", item.license], ["published", published], ["downloads", downloads?.toLocaleString(language)],
  ].filter(([, value]) => value);
  const peers = Object.entries(item.peerDependencies ?? {});
  const services = item.depend ?? [];
  const dependencies = item.installedDependencies ?? [];
  const instances = item.instances ?? [];
  const mainInstance = instances.length === 1 && instances[0].id === item.name ? instances[0] : undefined;
  const otherDependents = item.requiredBy?.filter(name => !mainInstance?.requiredBy.includes(name)) ?? [];
  const showInstances = instances.length > 0 && !mainInstance;
  const showDependencies = peers.length > 0 || services.length > 0 || dependencies.length > 0;
  const showDetails = facts.length > 0 || links.length > 0 || tags.length > 0;
  const canDelete = canConfigure && !!mainInstance;
  const canUninstall = canManage && item.canUninstall;
  const toggle = (instance: (typeof instances)[number], primary = false) => (
    <Button size="sm" variant={primary ? "default" : "outline"}
      disabled={busy || instance.requiredBy.length > 0 || (!instance.enabled && !item.installed)}
      onClick={() => onAction(instance.enabled ? "disable" : "enable", item, instance.id)}>
      <Power aria-hidden="true" data-icon="inline-start" />
      {t(instance.enabled ? "market.disable" : "market.enable")}
    </Button>
  );
  const requiredBy = (names: string[]) => names.length > 0 && (
    <p className="market-detail-note">{t("market.requiredBy")} {names.join(", ")}</p>
  );

  return (
    <article className="market-detail-container">
      <header className="market-detail-header">
        {Icon && <span className="market-package-icon" aria-hidden="true"><Icon /></span>}
        {iconUrl && <img key={iconUrl} className="market-package-icon" alt="" src={iconUrl} referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.hidden = true; }} />}
        <div className="min-w-0 flex-1">
          <h1 className="market-package-title">{title}</h1>
          <div className="market-byline">
            {item.author && <span>{item.author}</span>}
            <span>{t(item.official ? "market.official" : "market.community")}</span>
            {item.verified && <span className="market-verified"><BadgeCheck size={14} />{t("market.verified")}</span>}
            {title !== item.name && <code>{item.name}</code>}
          </div>
          {description && <p className="market-summary">{description}</p>}
          <div className="market-action-bar">
            <Badge variant="secondary">
              {t(mainInstance ? mainInstance.enabled ? "market.enabled" : "market.disabled" : item.installed ? "market.downloaded" : "market.notDownloaded")}
            </Badge>
            {mainInstance && !item.installed && <Badge variant="outline">{t("market.notDownloaded")}</Badge>}
            {item.builtin && <Badge variant="outline" title={t("market.builtinHint")}>{t("market.builtin")}</Badge>}
            {canConfigure && mainInstance && toggle(mainInstance, true)}
            {canConfigure && item.installed && !instances.length && (
              <Button size="sm" disabled={busy} onClick={() => onAction("enable", item)}>
                <Power aria-hidden="true" data-icon="inline-start" />{t("market.enableDefault")}
              </Button>
            )}
            {canManage && !item.installed && !item.localOnly && !item.builtin && (
              <Button size="sm" disabled={busy} onClick={() => onAction("download", item)}>
                <Download aria-hidden="true" data-icon="inline-start" />{t("market.download")}
              </Button>
            )}
            {item.updateAvailable && !item.builtin && (
              canManage && item.canUpdate
                ? <Button size="sm" disabled={busy} onClick={() => onAction("update", item)}>
                    <RefreshCw aria-hidden="true" data-icon="inline-start" />{t("market.update")} · v{item.version}
                  </Button>
                : <Badge variant="outline">{t("market.updates")}</Badge>
            )}
            {(canDelete || canUninstall) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon-sm" variant="outline" disabled={busy} aria-label={t("market.moreActions")}><Ellipsis /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {canDelete && <DropdownMenuItem variant="destructive" disabled={mainInstance.requiredBy.length > 0}
                    onSelect={() => onAction("delete", item, mainInstance.id)}><Trash2 aria-hidden="true" />{t("market.delete")}</DropdownMenuItem>}
                  {canUninstall && <DropdownMenuItem variant="destructive" onSelect={() => onAction("uninstall", item)}>
                    <PackageMinus aria-hidden="true" />{t("market.uninstall")}
                  </DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {mainInstance && requiredBy(mainInstance.requiredBy)}
          {canManage && !item.builtin && item.installed && !item.canUninstall && (!mainInstance?.requiredBy.length || otherDependents.length > 0) && (
            <p className="market-detail-note">{t(otherDependents.length ? "market.uninstallRequiredBy" : "market.transitiveHint")} {otherDependents.join(", ")}</p>
          )}
          {!!item.updateConflicts?.length && <p className="market-detail-note">{t("market.incompatible")} {item.updateConflicts.join(", ")}</p>}
        </div>
      </header>
      <PageTitleSlot />
      <div className={cn("market-detail-body", (showInstances || showDependencies) && showDetails && "market-detail-columns")}>
        {(showInstances || showDependencies) && (
          <div className="market-detail-sections">
            {showInstances && (
              <section>
                <h2>{t("market.instances")}</h2>
                {instances.map(instance => (
                  <div key={instance.id} className="market-instance">
                    <div className="market-instance-row">
                      <code>{instance.id}</code>
                      <Badge variant="secondary">{t(instance.enabled ? "market.enabled" : "market.disabled")}</Badge>
                      {canConfigure && <>
                        {toggle(instance)}
                        <Button size="sm" variant="ghost" disabled={busy || instance.requiredBy.length > 0}
                          onClick={() => onAction("delete", item, instance.id)}>
                          <Trash2 aria-hidden="true" data-icon="inline-start" />{t("market.delete")}
                        </Button>
                      </>}
                    </div>
                    {requiredBy(instance.requiredBy)}
                  </div>
                ))}
              </section>
            )}
            {services.length > 0 && <section><h2>{t("market.services")}</h2>
              <div className="market-tags">{services.map(service => <Badge key={service} variant="outline">{service}</Badge>)}</div>
            </section>}
            {peers.length > 0 && <section><h2>{t("market.dependencies")}</h2>
              <dl className="market-facts">{peers.map(([name, range]) => <div key={name}><dt><code>{name}</code></dt><dd><code>{range}</code></dd></div>)}</dl>
            </section>}
            {dependencies.length > 0 && <section><h2>{t("market.installedDependencies")}</h2>
              <ul className="market-dependency-list">{dependencies.map(name => <li key={name}><code>{name}</code></li>)}</ul>
            </section>}
          </div>
        )}
        {showDetails && (
          <aside className="market-detail-sections market-package-info">
            {facts.length > 0 && <section><h2>{t("market.details")}</h2>
              <dl className="market-facts">{facts.map(([key, value]) => <div key={key}><dt>{t(`market.${key}`)}</dt><dd>{value}</dd></div>)}</dl>
            </section>}
            {links.length > 0 && <section><h2>{t("market.links")}</h2>
              <div className="market-links">{links.map(({ label, href }) => (
                <a key={label} href={href} target="_blank" rel="noopener noreferrer">{t(`market.${label}`)}<ExternalLink size={13} /></a>
              ))}</div>
            </section>}
            {tags.length > 0 && <section><h2>{t("market.tags")}</h2>
              <div className="market-tags">{tags.map(tag => <Badge key={tag} variant="secondary">{tag}</Badge>)}</div>
            </section>}
          </aside>
        )}
      </div>
    </article>
  );
}

type MarketProps = { tabPath?: string; tabId?: string; onOpenTab?: (path: string, title: string) => void };
export default function Market({ tabPath, tabId, onOpenTab }: MarketProps = {}) {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [routeParams, setParams] = useSearchParams();
  const tabUrl = tabId && tabPath ? new URL(tabPath, "http://localhost") : undefined;
  const [sidebarParams, setSidebarParams] = useState(() => new URLSearchParams());
  const params = onOpenTab ? sidebarParams : tabUrl?.searchParams ?? routeParams;
  const detailOnly = !onOpenTab && params.get("view") === "detail" && params.has("package");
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
    if (onOpenTab) setSidebarParams(next);
    else if (tabUrl) {
      tabUrl.search = next.toString();
      window.dispatchEvent(new CustomEvent("veloce:framework-update-tab-path", {
        detail: { tabId, path: `${tabUrl.pathname}${tabUrl.search}${tabUrl.hash}` },
      }));
    } else {
      setParams(next, { replace });
    }
  };
  const list = useQuery<RegistryIndex>({
    queryKey: ["market", "packages"],
    queryFn: async ({ signal }) => (await api.get("/market/packages", { signal })).data,
    staleTime: 60_000,
    retry: 1,
  });
  const visible = filterPackages(list.data?.packages ?? [], query, category, source, status);
  const name = selected || (!onOpenTab && visible[0]?.name) || "";
  const detail = useQuery<RegistryPackage, RequestError>({
    queryKey: ["market", "package", name],
    queryFn: async ({ signal }) => (await api.get("/market/package", { params: { name }, signal })).data,
    enabled: !onOpenTab && Boolean(name),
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
        {!onOpenTab && <h2 className="flex items-center gap-2 text-sm font-medium">
            <Puzzle size={16} />
            {t("market.title")}
        </h2>}
        <div className="flex items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-8" aria-label={t("market.search")} placeholder={t("market.search")}
              value={query} onChange={(event) => updateParam("q", event.target.value, true)} />
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("market.refresh")}
            title={t("market.refresh")}
            disabled={list.isFetching}
            onClick={() => {
              void list.refetch();
              if (name && !onOpenTab) void detail.refetch();
            }}
          >
            <RefreshCw size={16} className={cn(list.isFetching && "animate-spin")} />
          </Button>
        </div>
        <details className="market-search-help">
          <summary>{t("market.searchHelp")}</summary>
          <p>{t("market.searchHint")}</p>
          <p>{t("market.searchNumbers")}</p>
        </details>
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
          const title = localizedText(item.title, language);
          const source = t(item.official ? "market.official" : "market.community");
          const packageBadge = item.localOnly && !item.currentVersion ? source : `v${item.version} · ${source}`;
          const state = !item.installed ? "notDownloaded"
            : item.instances?.some(instance => instance.enabled) ? "enabled"
            : item.instances?.length ? "disabled" : "downloaded";
          const stateLabel = t(`market.${state}`);
          return (
            <button
              key={item.name}
              type="button"
              aria-current={name === item.name ? "true" : undefined}
              onClick={() => {
                updateParam("package", item.name);
                onOpenTab?.(`/chat/market?${new URLSearchParams({ view: "detail", package: item.name })}`, title || item.name);
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
                name === item.name ? "bg-primary text-primary-foreground" : "hover:bg-muted",
              )}
            >
              <span role="img" aria-label={stateLabel} title={stateLabel} className={cn(
                "h-2 w-2 shrink-0 rounded-full ring-1 ring-current",
                state === "enabled" ? "bg-emerald-500" : state === "notDownloaded" ? "bg-muted-foreground/40" : "bg-amber-500",
              )} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {title || item.name}
                </span>
                {title && title !== item.name && <span className={cn(
                  "block truncate font-mono text-xs",
                  name === item.name ? "text-primary-foreground/70" : "text-muted-foreground",
                )}>
                  {item.name}
                </span>}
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

  if (onOpenTab) return listBody;
  return (
    <div className="flex h-full min-h-0">
      {confirmDialog}
      {!detailOnly && <>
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
      </>}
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
          {!detailOnly && <div className="lg:hidden">
            <Button variant="outline" className="gap-2" onClick={() => updateParam("package", "")}>
              <ArrowLeft size={16} />
              {t("market.back")}
            </Button>
          </div>}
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
            <PackageDetail item={detail.data} indexItem={list.data?.packages.find(item => item.name === name)} canManage={list.data?.canManage === true} canConfigure={list.data?.canConfigure === true} busy={operation.isPending || operation.isSuccess} onAction={onAction} />
          ) : null}
        </div>
      </section>
    </div>
  );
}
