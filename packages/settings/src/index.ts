import { Context, Schema, Session, resolveDescription } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/user";
import type { UserService } from "@velocelab/user";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export const depend = ["dashboard", "user"];
export const provide = ["settings"];

/** A configuration schema as yumeri's `Schema` serialises to JSON. */
export interface PluginConfigSchema {
  type: string;
  description?: string;
  i18nKey?: string;
  isRequired?: boolean;
  defaultValue?: unknown;
  properties?: Record<string, PluginConfigSchema>;
  items?: PluginConfigSchema;
  enum?: unknown[];
}

interface PluginModuleMeta {
  config?: PluginConfigSchema;
  depend?: string[];
  optional?: string[];
  provide?: string[];
  minimumPermissionLevel?: number;
}

interface PluginConfigEntry {
  id: string;
  moduleName: string;
  config: Record<string, unknown>;
  configKey: string;
  enabled: boolean;
  legacy: boolean;
}

interface ConfigLayerMeta {
  kind: "bundle" | "main" | "patch" | "cli-bundle" | "cli-patch" | "override";
  source: string;
  data?: Record<string, unknown>;
}

/**
 * The part of the yumeri plugin loader this page drives. The loader owns the
 * configuration file (or override patch when bundles/patches are active):
 * `saveConfig` writes the in-memory document (or minimal override diff) back,
 * a disabled plugin is stored under a `~` prefixed key, and `pluginStatus` is
 * rebuilt from those keys on every start.
 */
interface PluginLoader {
  config: { plugins?: Record<string, Record<string, unknown>>; [key: string]: unknown };
  baseConfig?: { plugins?: Record<string, Record<string, unknown>>; [key: string]: unknown };
  rawMainConfig?: Record<string, unknown>;
  configPath?: string;
  overridePath?: string;
  hasConfigLayers?: boolean;
  configLayers?: ConfigLayerMeta[];
  pluginStatus: Record<string, string>;
  plugins: Record<string, PluginModuleMeta>;
  getPluginEntry(pluginId: string): PluginConfigEntry | undefined;
  getPluginConfig(pluginId: string): Record<string, unknown> | undefined;
  setPluginConfig(pluginId: string, config: Record<string, unknown>, merge?: boolean): boolean;
  setPluginEnabled(pluginId: string, enabled: boolean): boolean;
  addPluginConfig(pluginId: string, options?: { module?: string; config?: Record<string, unknown>; enabled?: boolean }): boolean;
  removePluginConfig(pluginId: string): boolean;
  saveConfig(options?: { target?: "override" | "main" }): Promise<void>;
  reloadPlugin(name: string): Promise<void>;
  unloadPlugin(name: string): Promise<void>;
  loadSinglePlugin(name: string, triggerPendingCheck?: boolean, onlypending?: boolean, requireOptionalDependencies?: boolean): Promise<boolean>;
}

function isLayeredConfig(loader: PluginLoader): boolean {
  return Boolean(loader.hasConfigLayers && loader.overridePath);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(objB, key) && deepEqual(objA[key], objB[key]));
}

function findPluginKeyInMap(plugins: Record<string, unknown> | undefined, id: string): string | undefined {
  if (!plugins || !id) return undefined;
  if (Object.prototype.hasOwnProperty.call(plugins, id)) return id;
  if (Object.prototype.hasOwnProperty.call(plugins, `~${id}`)) return `~${id}`;
  return undefined;
}

function getOverrideState(loader: PluginLoader, entry: PluginConfigEntry): { inBase: boolean; overridden: boolean } {
  if (!isLayeredConfig(loader)) return { inBase: true, overridden: false };
  const basePlugins = loader.baseConfig?.plugins;
  const baseKey = findPluginKeyInMap(basePlugins, entry.id);
  if (!baseKey) return { inBase: false, overridden: true };
  const baseVal = basePlugins?.[baseKey];
  const currentVal = loader.config.plugins?.[entry.configKey];
  return {
    inBase: true,
    overridden: baseKey !== entry.configKey || !deepEqual(baseVal, currentVal),
  };
}

function resolveOverridePath(loader: PluginLoader): string | undefined {
  if (loader.overridePath) return loader.overridePath;
  if (!loader.configPath) return undefined;
  const dir = dirname(loader.configPath);
  const ext = extname(loader.configPath);
  const base = basename(loader.configPath, ext);
  return join(dir, `${base}.override.json`);
}

/**
 * Copy-on-Write override persistence: always write only the specifically
 * modified plugin(s) into `overridePath`, never mutating the base `yumeri.json`
 * and never dumping other plugins whose in-memory defaults were populated by
 * `fallback()`.
 */
async function savePluginChange(loader: PluginLoader, changedIds: string[]): Promise<void> {
  const targetOverridePath = resolveOverridePath(loader);
  if (!targetOverridePath) {
    throw new Error("Override configuration path is not available");
  }
  let override: Record<string, unknown> = {};
  if (existsSync(targetOverridePath)) {
    try {
      const parsed = JSON.parse(readFileSync(targetOverridePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        override = parsed as Record<string, unknown>;
      }
    } catch {
      override = {};
    }
  }
  const overridePlugins: Record<string, unknown> =
    override.plugins && typeof override.plugins === "object" && !Array.isArray(override.plugins)
      ? { ...(override.plugins as Record<string, unknown>) }
      : {};
  const basePlugins = loader.baseConfig?.plugins;
  const currentPlugins = loader.config.plugins;
  for (const rawId of changedIds) {
    const id = rawId.startsWith("~") ? rawId.slice(1) : rawId;
    delete overridePlugins[id];
    delete overridePlugins[`~${id}`];
    const baseKey = findPluginKeyInMap(basePlugins, id);
    const currentKey = findPluginKeyInMap(currentPlugins, id);
    if (!currentKey) {
      if (baseKey) overridePlugins[id] = null;
      continue;
    }
    const currentVal = currentPlugins?.[currentKey];
    if (baseKey === currentKey && deepEqual(basePlugins?.[baseKey], currentVal)) {
      continue;
    }
    overridePlugins[currentKey] = structuredClone(currentVal);
  }
  if (Object.keys(overridePlugins).length > 0) {
    override.plugins = overridePlugins;
  } else {
    delete override.plugins;
  }
  mkdirSync(dirname(targetOverridePath), { recursive: true });
  writeFileSync(targetOverridePath, `${JSON.stringify(override, null, 2)}\n`, "utf8");
}

function resolvePluginEntry(loader: PluginLoader, rawKey: string): PluginConfigEntry {
  const disabled = rawKey.startsWith("~");
  const id = disabled ? rawKey.slice(1) : rawKey;
  const fromLoader = loader.getPluginEntry?.(id);
  if (fromLoader) {
    return {
      ...fromLoader,
      config: fromLoader.config && typeof fromLoader.config === "object" && !Array.isArray(fromLoader.config)
        ? fromLoader.config
        : {},
    };
  }
  const value = loader.config.plugins?.[rawKey];
  const isInstance = Boolean(value && typeof value === "object" && !Array.isArray(value) && typeof value.module === "string");
  return {
    id,
    moduleName: isInstance ? String(value!.module) : id,
    config: pluginEntryConfig(value),
    configKey: rawKey,
    enabled: !disabled,
    legacy: !isInstance,
  };
}

function setPluginEntryConfig(loader: PluginLoader, key: string, config: Record<string, unknown>) {
  const id = key.startsWith("~") ? key.slice(1) : key;
  if (loader.setPluginConfig?.(id, config)) return;
  const plugins = loader.config.plugins!;
  const current = plugins[key];
  if (current && typeof current.module === "string") {
    plugins[key] = { ...current, config };
    return;
  }
  plugins[key] = config;
}

function pluginEntryConfig(value: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!value || Array.isArray(value)) return {};
  if (typeof value.module === "string") {
    return value.config && typeof value.config === "object" && !Array.isArray(value.config)
      ? value.config as Record<string, unknown>
      : {};
  }
  return value;
}

function validPackageName(name: string): boolean {
  return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name);
}

function packageManager(): { command: string; args: (spec: string) => string[] } {
  let manager = "";
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { packageManager?: string };
    manager = pkg.packageManager?.split("@")[0] ?? "";
  } catch { /* Fall back to lockfiles when package.json is absent. */ }
  if (!manager) {
    if (existsSync(join(process.cwd(), "yarn.lock"))) manager = "yarn";
    else if (existsSync(join(process.cwd(), "pnpm-lock.yaml"))) manager = "pnpm";
    else if (existsSync(join(process.cwd(), "bun.lockb")) || existsSync(join(process.cwd(), "bun.lock"))) manager = "bun";
    else manager = "npm";
  }
  if (manager === "yarn") return { command: "yarn", args: (spec) => ["add", "--exact", spec] };
  if (manager === "pnpm") return { command: "pnpm", args: (spec) => ["add", "-w", "--save-exact", spec] };
  if (manager === "bun") return { command: "bun", args: (spec) => ["add", "--exact", spec] };
  return { command: "npm", args: (spec) => ["install", "--save-exact", spec] };
}

function packageSpec(name: string, version: string): string {
  return `${name}@${version}`;
}

/** Key a plugin is stored under, whether it is currently enabled or disabled. */
function configKey(loader: PluginLoader, name: string): string | undefined {
  const plugins = loader.config.plugins;
  if (!plugins || !name) return undefined;
  if (name in plugins) return name;
  return `~${name}` in plugins ? `~${name}` : undefined;
}

/**
 * Plugins the loader would unload together with this one. Disabling cascades
 * through `depend`, so the list is reported ahead of the action: without it,
 * turning off a package others build on silently takes them down too, this
 * settings page included.
 */
function dependentsOf(target: string, entries: Array<{ name: string; enabled: boolean; depend: string[]; provide: string[] }>): string[] {
  // `depend` and `provide` are service names, not package names, so the two
  // lists meet in the middle: a plugin is a dependent when one of the services
  // it depends on is provided by the target.
  const dependentsOfService = new Map<string, string[]>();
  for (const entry of entries) {
    for (const service of entry.depend) {
      dependentsOfService.set(service, [...(dependentsOfService.get(service) ?? []), entry.name]);
    }
  }
  const known = new Map(entries.map((entry) => [entry.name, entry]));
  const found = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const current = known.get(queue.shift()!);
    if (!current) continue;
    for (const service of current.provide) {
      for (const dependent of dependentsOfService.get(service) ?? []) {
        if (dependent === target || found.has(dependent)) continue;
        if (!known.get(dependent)?.enabled) continue;
        found.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return [...found];
}

function optionalDependentsOf(target: string, entries: Array<{ name: string; enabled: boolean; optional: string[]; provide: string[] }>): string[] {
  const targetEntry = entries.find((entry) => entry.name === target);
  if (!targetEntry || targetEntry.provide.length === 0) return [];
  const provided = new Set(targetEntry.provide);
  return entries
    .filter((entry) => entry.name !== target && entry.optional.some((service) => provided.has(service)))
    .map((entry) => entry.name);
}

function requestLanguages(session: Session): string[] {
  return session.languages;
}

function localizedSchema(schema: PluginConfigSchema, core: ReturnType<Context["getCore"]>, langs: string[]): PluginConfigSchema {
  const localized: PluginConfigSchema = { ...schema };
  const description = resolveDescription(schema as Schema<any>, core.i18n, langs);
  if (description !== undefined) localized.description = description;
  if (schema.properties) localized.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [key, localizedSchema(child, core, langs)]));
  if (schema.items) localized.items = localizedSchema(schema.items, core, langs);
  return localized;
}


async function describePlugin(loader: PluginLoader, name: string, moduleName = name): Promise<PluginModuleMeta> {
  const loaded = loader.plugins[name];
  if (loaded) return loaded;
  try {
    const module = (await import(moduleName)) as PluginModuleMeta & { default?: PluginModuleMeta };
    const fallback = module.default && typeof module.default === "object" ? module.default : {};
    return {
      config: module.config ?? fallback.config,
      depend: module.depend ?? fallback.depend ?? [],
      optional: module.optional ?? fallback.optional ?? [],
      provide: module.provide ?? fallback.provide ?? [],
      minimumPermissionLevel: module.minimumPermissionLevel ?? fallback.minimumPermissionLevel,
    };
  } catch {
    return { depend: [], optional: [], provide: [] };
  }
}

export function apply(ctx: Context) {
  // The settings shell and its pages live in this plugin, so the labels it
  // renders are registered here as well. Section labels are declared by the
  // contributing package itself (`group: { id, labelKey, order }`);
  // `settings.group.<id>` only backstops the shell's own `general` bucket and
  // any section a contribution joined without declaring a label.
  ctx.i18n({
    settings: {
      title: { zh: "设置", en: "Settings", ja: "設定" },
      sidebar: { zh: "设置导航", en: "Settings navigation", ja: "設定ナビゲーション" },
      account: { zh: "账户", en: "Account", ja: "アカウント" },
      openMenu: { zh: "打开设置菜单", en: "Open settings menu", ja: "設定メニューを開く" },
      closeMenu: { zh: "关闭设置菜单", en: "Close settings menu", ja: "設定メニューを閉じる" },
      proxy: { zh: "网络代理", en: "Network proxy", ja: "ネットワークプロキシ" },
      theme: { zh: "主题设置", en: "Theme", ja: "テーマ設定" },
      about: { zh: "软件信息", en: "About", ja: "ソフトウェア情報" },
      plugins: {
        title: { zh: "插件", en: "Plugins", ja: "プラグイン" },
        list: { zh: "插件列表", en: "Plugin list", ja: "プラグイン一覧" },
        installTitle: { zh: "安装插件", en: "Install plugin", ja: "プラグインをインストール" },
        install: { zh: "安装", en: "Install", ja: "インストール" },
        installDescription: { zh: "输入 npm 包名并选择版本。安装完成后框架会自动重启，插件会以禁用状态加入列表。", en: "Enter an npm package name and choose a version. The framework restarts after installation and adds the plugin disabled.", ja: "npm パッケージ名とバージョンを入力してください。インストール後にフレームワークが再起動し、プラグインは無効状態で追加されます。" },
        packageName: { zh: "包名", en: "Package name", ja: "パッケージ名" },
        version: { zh: "版本", en: "Version", ja: "バージョン" },
        loadingVersions: { zh: "正在加载版本列表…", en: "Loading versions…", ja: "バージョン一覧を読み込み中…" },
        versionsUnavailable: { zh: "无法加载版本列表，可直接输入版本后重试。", en: "Versions could not be loaded; enter a version and try again.", ja: "バージョン一覧を取得できません。バージョンを入力して再試行してください。" },
        cancel: { zh: "取消", en: "Cancel", ja: "キャンセル" },
        installing: { zh: "安装中…", en: "Installing…", ja: "インストール中…" },
        installRestart: { zh: "插件已写入配置并保持禁用，框架正在重启。重启后可在列表中启用。", en: "The plugin was added as disabled. The framework is restarting; enable it from the list after restart.", ja: "プラグインを無効状態で設定に追加しました。フレームワークを再起動しています。再起動後に一覧から有効化できます。" },
        search: { zh: "搜索插件", en: "Search plugins", ja: "プラグインを検索" },
        empty: { zh: "没有匹配的插件", en: "No plugin matches", ja: "一致するプラグインがありません" },
        select: {
          zh: "从左侧选择一个插件查看它的配置。",
          en: "Select a plugin to view and edit its configuration.",
          ja: "左側からプラグインを選ぶと設定を表示します。",
        },
        status: {
          enabled: { zh: "已启用", en: "Enabled", ja: "有効" },
          pending: { zh: "未加载", en: "Not loaded", ja: "未読み込み" },
          disabled: { zh: "已禁用", en: "Disabled", ja: "無効" },
        },
        enable: { zh: "启用", en: "Enable", ja: "有効化" },
        disable: { zh: "禁用", en: "Disable", ja: "無効化" },
        reload: { zh: "重载", en: "Reload", ja: "再読み込み" },
        save: { zh: "保存", en: "Save", ja: "保存" },
        saved: { zh: "配置已保存", en: "Configuration saved", ja: "設定を保存しました" },
        enabled: { zh: "插件已启用", en: "Plugin enabled", ja: "プラグインを有効化しました" },
        disabled: { zh: "插件已禁用", en: "Plugin disabled", ja: "プラグインを無効化しました" },
        reloaded: { zh: "插件已重载", en: "Plugin reloaded", ja: "プラグインを再読み込みしました" },
        failed: { zh: "操作失败", en: "The operation failed", ja: "操作に失敗しました" },
        loadFailed: { zh: "加载插件列表失败", en: "Could not load the plugin list", ja: "プラグイン一覧を読み込めませんでした" },
        pendingHint: {
          zh: "这个插件是启用的,但没有加载起来,通常是因为依赖没有满足。",
          en: "The plugin is enabled but did not load, usually because a dependency is missing.",
          ja: "有効ですが読み込まれていません。多くの場合、依存関係が満たされていません。",
        },
        unloaded: {
          zh: "依赖它的插件一并卸载",
          en: "Plugins depending on it were unloaded as well",
          ja: "依存するプラグインも併せて解除されました",
        },
        confirmDisable: {
          zh: "禁用后该插件会被立即卸载,依赖它的插件也会一并卸载。",
          en: "Disabling unloads the plugin immediately, together with the plugins that depend on it.",
          ja: "無効化すると即座に解除され、依存するプラグインも解除されます。",
        },
        confirmDisableDependents: {
          zh: "这些插件会同时被卸载",
          en: "These plugins will be unloaded as well",
          ja: "次のプラグインも併せて解除されます",
        },
        dependents: {
          zh: "会随它一起卸载",
          en: "Unloaded with it",
          ja: "併せて解除されるもの",
        },
        dependentsSelf: {
          zh: "包含当前这个设置页面,禁用后需要改配置文件才能恢复。",
          en: "This includes the page you are on, so recovering it means editing the configuration file.",
          ja: "この設定ページ自身が含まれるため、復旧には設定ファイルの編集が必要です。",
        },
        noSchema: {
          zh: "该插件没有导出配置 schema。",
          en: "This plugin does not declare a configuration schema.",
          ja: "このプラグインは設定スキーマを公開していません。",
        },
        noOptions: {
          zh: "该插件没有可配置项。",
          en: "This plugin has no configurable options.",
          ja: "設定できる項目はありません。",
        },
        required: { zh: "必填", en: "Required", ja: "必須" },
        defaultValue: { zh: "默认", en: "Default", ja: "既定値" },
        invalidJson: { zh: "JSON 格式不正确", en: "Invalid JSON", ja: "JSON の形式が不正です" },
        addItem: { zh: "添加一项", en: "Add item", ja: "項目を追加" },
        removeItem: { zh: "移除", en: "Remove", ja: "削除" },
        dependsOn: { zh: "依赖", en: "Depends on", ja: "依存" },
        optionalDependsOn: { zh: "可选依赖", en: "Optional", ja: "任意依存" },
        optionalDependents: { zh: "可选依赖此插件（不会随其卸载）", en: "Optionally uses this (stays loaded)", ja: "任意依存元（解除されません）" },
        provides: { zh: "提供", en: "Provides", ja: "提供" },
        instanceModule: { zh: "模块", en: "Module", ja: "モジュール" },
        overrideMode: {
          zh: "分层配置模式（变更将写入覆写文件）",
          en: "Layered config mode (changes are saved to the override file)",
          ja: "レイヤー設定モード（変更はオーバーライドファイルに保存されます）",
        },
        overrideFile: { zh: "覆写文件", en: "Override file", ja: "オーバーライドファイル" },
        layersCount: { zh: "配置层", en: "Layers", ja: "レイヤー" },
        overridden: { zh: "已覆写", en: "Overridden", ja: "上書き済み" },
        overrideOnly: { zh: "仅覆写层", en: "Override only", ja: "オーバーライドのみ" },
        resetOverride: { zh: "重置覆写", en: "Reset override", ja: "上書きをリセット" },
        resetOverrideDone: { zh: "已重置为基线配置", en: "Reset to base configuration", ja: "ベース設定にリセットしました" },
        confirmResetOverride: {
          zh: "将清除该插件在覆写文件中的修改，恢复为基线配置（bundle/主配置/patch）。",
          en: "This clears override changes for this plugin and restores its base configuration (bundles/main/patches).",
          ja: "このプラグインのオーバーライド変更を消去し、ベース設定（bundle/メイン/patch）に戻します。",
        },
      },
      group: {
        account: { zh: "账户", en: "Account", ja: "アカウント" },
        general: { zh: "通用", en: "General", ja: "一般" },
        ai: { zh: "智能体", en: "Agents", ja: "エージェント" },
        chat: { zh: "聊天", en: "Chat", ja: "チャット" },
        extensions: { zh: "扩展", en: "Extensions", ja: "拡張機能" },
        system: { zh: "系统", en: "System", ja: "システム" },
      },
    },
  });
  ctx.component.dashboard.addEntry({
    id: "settings",
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/settings.js", import.meta.url).pathname,
    plugin: "settings",
  });

  // Plugin management is driven through the loader the framework already
  // exposes, so the configuration file stays the only place that records which
  // plugins are enabled: `~name` means disabled, and every action here saves
  // before it acts.
  const loader = () => (ctx.getCore() as unknown as { loader?: PluginLoader }).loader;
  const user = ctx.component.user as UserService;
  const requireAdmin = (session: Session) => user.require(session, 100);

  // Who is allowed to reach these routes is not decided here: access control is
  // a layer in front of the application, and duplicating a permission check in
  // the plugin that happens to own the page only spreads the rule around.

  // A malformed or empty body is a client mistake, not a server fault, so it is
  // reported as a missing argument rather than allowed to throw.
  const readBody = async (session: Session) => {
    try {
      const parsed = await session.parseRequestBody();
      return (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  };

  const unavailable = (session: Session) => {
    session.status = 503;
    session.respond({ error: "Plugin loader is not available" }, "json");
  };

  ctx.route("/api/settings/plugins").methods("GET").action(async (session: Session) => {
    if (!requireAdmin(session)) return;
    const current = loader();
    if (!current) return unavailable(session);
    const plugins = current.config.plugins ?? {};
    const listed = await Promise.all(Object.keys(plugins).map(async (key) => {
      const entry = resolvePluginEntry(current, key);
      const name = entry.id;
      const moduleName = entry.moduleName;
      const meta = await describePlugin(current, name, moduleName);
      const overrideState = getOverrideState(current, entry);
      return {
        name,
        module: moduleName,
        legacy: entry.legacy,
        title: ctx.getCore().getShortPluginName(moduleName),
        enabled: entry.enabled,
        status: current.pluginStatus[name] ?? (entry.enabled ? "pending" : "disabled"),
        inBase: overrideState.inBase,
        overridden: overrideState.overridden,
        depend: meta.depend ?? [],
        optional: meta.optional ?? [],
        provide: meta.provide ?? [],
        minimumPermissionLevel: Math.max(0, Number(meta.minimumPermissionLevel) || 0),
        schema: meta.config ? localizedSchema(meta.config, ctx.getCore(), requestLanguages(session)) : null,
        config: entry.config,
      };
    }));
    const activeServices = new Set(
      listed.filter((entry) => entry.status === "enabled").flatMap((entry) => entry.provide),
    );
    // Enabled plugins first, then alphabetically, so the ones actually running
    // are the ones in view.
    listed.sort((left, right) => Number(right.enabled) - Number(left.enabled) || left.name.localeCompare(right.name));
    session.respond({
      configMeta: {
        layered: isLayeredConfig(current),
        configPath: current.configPath ?? null,
        overridePath: current.overridePath ?? null,
        layers: (current.configLayers ?? []).map((layer) => ({
          kind: layer.kind,
          source: layer.source,
        })),
      },
      plugins: listed.map((entry) => ({
        ...entry,
        optionalStatus: Object.fromEntries(entry.optional.map((service) => [service, activeServices.has(service)])),
        dependents: dependentsOf(entry.name, listed),
        optionalDependents: optionalDependentsOf(entry.name, listed),
      })),
    }, "json");
  });

  ctx.route("/api/settings/plugins/versions").methods("GET").action(async (session: Session, query: URLSearchParams) => {
    if (!requireAdmin(session)) return;
    const name = String(query.get("name") ?? "").trim();
    if (!validPackageName(name)) {
      session.status = 400;
      session.respond({ error: "Invalid package name" }, "json");
      return;
    }
    try {
      const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
      if (!response.ok) throw new Error(`Registry returned ${response.status}`);
      const metadata = await response.json() as { versions?: Record<string, unknown>; "dist-tags"?: Record<string, string> };
      const versions = Object.keys(metadata.versions ?? {}).sort((left, right) => right.localeCompare(left, undefined, { numeric: true })).slice(0, 100);
      session.respond({ versions, distTags: metadata["dist-tags"] ?? {} }, "json");
    } catch (error) {
      session.status = 502;
      session.respond({ error: error instanceof Error ? error.message : "Could not query npm registry" }, "json");
    }
  });

  ctx.route("/api/settings/plugins/install").methods("POST").action(async (session: Session) => {
    if (!requireAdmin(session)) return;
    const current = loader();
    if (!current) return unavailable(session);
    const body = await readBody(session);
    const name = String(body.name ?? "").trim();
    const version = String(body.version ?? "latest").trim() || "latest";
    if (!validPackageName(name) || !/^[a-z0-9][a-z0-9._+\-/*^~<>=| ]*$/i.test(version)) {
      session.status = 400;
      session.respond({ error: "Invalid package name or version" }, "json");
      return;
    }
    const spec = packageSpec(name, version);
    const manager = packageManager();
    try {
      await run(manager.command, manager.args(spec), { cwd: process.cwd(), timeout: 300_000, maxBuffer: 2 * 1024 * 1024 });
    } catch (error) {
      const detail = error as { stderr?: string; message?: string };
      session.status = 502;
      session.respond({ error: (detail.stderr || detail.message || "Package installation failed").trim() }, "json");
      return;
    }
    // New plugins are deliberately disabled until the next worker starts. This
    // prevents a half-installed dependency graph from changing the live app.
    if (current.getPluginEntry(name)) {
      current.setPluginEnabled(name, false);
    } else {
      current.addPluginConfig(name, { module: name, config: {}, enabled: false });
    }
    await savePluginChange(current, [name]);
    session.respond({ ok: true, name, version, manager: manager.command, restart: true }, "json");
    // yumeri/bin.js treats exit code 10 as a managed worker restart request.
    setTimeout(() => process.exit(10), 500);
  });

  ctx.route("/api/settings/plugins/config").methods("POST").action(async (session: Session) => {
    if (!requireAdmin(session)) return;
    const current = loader();
    if (!current) return unavailable(session);
    const body = await readBody(session);
    const name = String(body.name ?? "");
    if (!name) {
      session.status = 400;
      session.respond({ error: "name is required" }, "json");
      return;
    }
    const entry = current.getPluginEntry(name);
    if (!entry) {
      session.status = 404;
      session.respond({ error: "Plugin is not listed in the configuration file" }, "json");
      return;
    }
    const config = body.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      session.status = 400;
      session.respond({ error: "config must be an object" }, "json");
      return;
    }
    current.setPluginConfig(name, config as Record<string, unknown>);
    await savePluginChange(current, [name]);
    session.respond({ ok: true, name, enabled: entry.enabled }, "json");
  });

  ctx.route("/api/settings/plugins/action").methods("POST").action(async (session: Session) => {
    if (!requireAdmin(session)) return;
    const current = loader();
    if (!current) return unavailable(session);
    const body = await readBody(session);
    const name = String(body.name ?? "");
    const action = String(body.action ?? "");
    if (!name) {
      session.status = 400;
      session.respond({ error: "name is required" }, "json");
      return;
    }
    const entry = current.getPluginEntry(name);
    if (!entry) {
      session.status = 404;
      session.respond({ error: "Plugin is not listed in the configuration file" }, "json");
      return;
    }
    // Every action carries the edited configuration, so a state change never
    // loses what the form held.
    const config = body.config;
    if (config && typeof config === "object" && !Array.isArray(config)) {
      current.setPluginConfig(name, config as Record<string, unknown>);
    }
    const before = { ...current.pluginStatus };

    if (action === "disable") {
      if (!entry.enabled) {
        session.status = 409;
        session.respond({ error: "Plugin is already disabled" }, "json");
        return;
      }
      current.setPluginEnabled(name, false);
      await savePluginChange(current, [name]);
      await current.unloadPlugin(name);
    } else if (action === "enable") {
      if (entry.enabled) {
        session.status = 409;
        session.respond({ error: "Plugin is already enabled" }, "json");
        return;
      }
      current.setPluginEnabled(name, true);
      await savePluginChange(current, [name]);
      // Try strict mode (including optional deps) first, then relaxed mode so
      // missing optional dependencies never block enabling a plugin.
      const loadedStrict = await current.loadSinglePlugin(name, true, false, true);
      if (!loadedStrict) {
        await current.loadSinglePlugin(name, true, false, false);
      }
    } else if (action === "reload") {
      if (!entry.enabled) {
        session.status = 409;
        session.respond({ error: "Plugin is disabled and cannot be reloaded" }, "json");
        return;
      }
      await savePluginChange(current, [name]);
      await current.reloadPlugin(name);
    } else if (action === "reset") {
      if (!isLayeredConfig(current)) {
        session.status = 409;
        session.respond({ error: "Layered configuration is not active" }, "json");
        return;
      }
      const wasEnabled = entry.enabled;
      const basePlugins = current.baseConfig?.plugins;
      const baseKey = findPluginKeyInMap(basePlugins, name);
      current.removePluginConfig(name);
      if (baseKey) {
        const baseRaw = basePlugins![baseKey] as Record<string, unknown>;
        const baseEnabled = !baseKey.startsWith("~");
        const baseModule = typeof baseRaw?.module === "string" ? baseRaw.module : name;
        const baseCfg = pluginEntryConfig(baseRaw);
        current.addPluginConfig(name, {
          module: baseModule,
          config: structuredClone(baseCfg),
          enabled: baseEnabled,
        });
        await savePluginChange(current, [name]);
        if (!baseEnabled) {
          if (wasEnabled) await current.unloadPlugin(name);
        } else if (wasEnabled) {
          await current.reloadPlugin(name);
        } else {
          const loadedStrict = await current.loadSinglePlugin(name, true, false, true);
          if (!loadedStrict) {
            await current.loadSinglePlugin(name, true, false, false);
          }
        }
      } else {
        await savePluginChange(current, [name]);
        if (wasEnabled) await current.unloadPlugin(name);
      }
    } else {
      session.status = 400;
      session.respond({ error: "Unknown action" }, "json");
      return;
    }

    // Disabling cascades to the plugins that depend on this one through the
    // loader, which reports nothing about it, so the change is read back.
    const unloaded = Object.keys(before).filter((plugin) => before[plugin] === "enabled" && current.pluginStatus[plugin] !== "enabled");
    session.respond({ ok: true, name, action, status: current.pluginStatus[name] ?? "pending", unloaded }, "json");
  });
}
