# Plugin Market

`@velocelab/market` is a built-in Yumeri workspace plugin for browsing the
[Veloce Lab Registry](https://registry.veloce.flweb.cn). It provides search,
category/source/download-state filters, package details, and administrator-only
download, update and uninstall operations. Administrators can also enable,
disable or delete individual plugin instances.

## Architecture

The plugin follows the current Yumeri documentation:

- [Plugin entry points and dependencies](https://yumeri.dev/dev/plugin.html)
- [Configuration schemas](https://yumeri.dev/dev/config.html)
- [Routes](https://yumeri.dev/dev/route.html)
- [Components and dependency injection](https://yumeri.dev/dev/runtime/dependency.html)
- [Lifecycle](https://yumeri.dev/dev/runtime/lifecycle.html) and
  [effect cleanup](https://yumeri.dev/dev/runtime/effects.html)

The installed Lab extension contract is defined in
`packages/dashboard/src/index.ts` (`dashboard.addEntry`) and
`packages/dashboard/frontend/runtime.ts` (`DashboardContext.page`). The plugin
declares the actual `dashboard` and `user` services as required dependencies.
The settings frame is a frontend host, not a backend service dependency.

The marketplace activity shows search, filters, and results in the shared sidebar on web and desktop. Selecting a result opens its details in the editor. The full-page route `/chat/market`
reuses the dashboard's React runtime, UI components, and theme. Both the page
and its navigation entry require permission level 10. The backend applies the
same check through `user.require(session, 10)`. Package mutations require level
100. The list reports `canManage` for package changes and `canConfigure` for
instance changes, taking host capabilities and locks into account.
Old `/settings/market` links still open the same market with their query parameters.
Search and selection are saved independently in each workspace tab.

The endpoints are:

| Endpoint | Registry request |
| --- | --- |
| `GET /api/market/packages` | `/index.json` |
| `GET /api/market/package?name=@scope/name` | `/v1/packages/<encoded-name>` |
| `POST /api/market/package/action` | `{name, action}` for download, update or uninstall. Use `{name, instanceId, action}` for enable, disable or delete. |

Registry responses are normalized `RegistryIndex` / `RegistryPackage` objects,
not full npm manifests or READMEs. Missing descriptions and optional metadata
remain empty. Searches cover names, authors, all supplied translations, keywords,
and optional registry tags. Space-separated terms combine with AND; quote phrases
or field values containing spaces. Supported field searches include:

- `tag:ai` / `tags:ai` (exact, case-insensitive tags or keywords)
- `name:chat`, `author:"Example Team"`
- `category:tool`, `source:official` / `source:community`
- `downloads:>=100` or `downloads:100..500` (monthly downloads; also supports
  `=`, `>`, `<`, and `<=`; packages with missing counts do not match)

For example, `chat tags:ai downloads:>=100` combines text, tag, and download
conditions with the existing category/source/download-state dropdown filters.
Filters use index metadata; a detail response may have richer category and
dependency information. There are no per-package requests while browsing the
list, except for the selected detail. The list combines registry entries with
installed plugins identified by workspace manifests, configured module names,
or the `velocelab-plugin` keyword. Ordinary application dependencies are not
listed as plugins. Packages absent from the registry remain accessible for
uninstall, including when the registry is unavailable. Local fallback packages
use the registry's existing source rule: the `@velocelab/` npm scope is Official.
Registry-listed packages retain the registry's `official` field; other local
packages are Community. `localOnly` describes missing registry metadata, not a
third source category. An absent registry entry does
not imply an unpublished npm package: the registry can intentionally hide entries.
Official/Community source classification is separate from built-in protection,
which uses exact workspace/desktop identities and never an npm scope.

Inventory is read from actual package manifests, independently of enabled state.
Installed versions are compared with registry versions using `semver.gt`.
Each request uses an inspection snapshot with local manifest caching. Download
and update resolve a fresh exact version from the configured registry; clients
cannot submit version ranges, tags, commands or target URLs. The host package
manager uses its existing npm registry/authentication configuration to obtain
that version. Locally recognized plugins support offline instance management and
uninstall. For installed packages identified solely by their registry listing,
the market verifies that listing before changing them.

## Package operations and deployment limits

`src/package-operations.ts` owns the market's package operations. It does not
depend on the old settings installer or update-checker's per-user version pins.
Those old pages are retained temporarily and do not participate in the market's
lock: administrators must not operate them or a CLI package manager concurrently
with the market. The supported model is one Yumeri server per project.

- Only a writable project with an existing root `package.json`, a writable real
  Yumeri config file and a discoverable npm/Corepack Yarn/pnpm JavaScript CLI can
  mutate packages. Bun, custom shell shims and global installs are unsupported.
  CLI execution uses `process.execPath`, fixed argv, `shell: false` and a hidden
  Windows window. Yarn 4 runs at the project root without the obsolete `-W` flag.
- Actual workspace package identities are built-ins, regardless of npm scope or
  registry badges. Desktop packaging writes `veloce-builtins.json` with the exact
  bundled workspace names. Built-ins cannot be removed or overwritten; update
  them with the application. Desktop can still manage instances through its
  writable user configuration, including when its server payload is read-only.
- Updates preserve all configured instances and their enabled states. A new
  module is saved disabled unless it already has configured instances. Conflicting
  instance IDs are rejected without overwriting another module's configuration.
- Update preflight checks resolved dependents' semver ranges, installed peers
  against the target release's reported ranges, and required services reported
  by that release for enabled instances. The market only knows the new
  version's service declarations when supplied by the registry.
- Disable keeps an instance's configuration. Delete removes that one instance.
  The package and its business data remain available. Enable checks the
  installed module's required services using the selected instance's config.
  An installed plugin with no instances can create and enable a default one.
  The market blocks removal of the last provider of a running instance's
  required service. Optional service integrations do not block changes.
- Uninstall is limited to recognized local plugin packages declared directly by
  the root project. Packages needed by another package and packages linked outside
  the project's `node_modules` are protected. Every instance of the removed module
  is removed from config before invoking the package manager, preventing Yumeri's
  `--auto-install` from restoring it at restart. Plugin business data is retained.
- Instance changes are persisted by atomically replacing the Yumeri 3.2
  override beside the selected configuration (or at the loader's explicit
  override path). Toggling preserves the original configuration patch.
  Failure recovery restores touched keys and checks for concurrent edits.
  Package files or lifecycle processes can remain changed after a CLI failure.
- A process-wide lock shared by all market instances plus `.veloce-market.lock`
  serializes operations. The lock lives beside the user override in desktop
  deployments without a project manifest. Successful package commands verify actual installed state and
  schedule the existing managed-worker exit-code-10 restart. A package-command
  failure, timeout, output overflow, or failed config restoration keeps recovery
  locked. An administrator must inspect running package/lifecycle processes,
  package files and configuration, remove the lock file only after recovery, then
  restart the server. Stale locks are never deleted automatically.

Package installations can execute publisher lifecycle scripts. The UI confirms
the package and server restart before a mutation; authorization is enforced again
by the backend. An active package command is allowed to finish during market
unloading rather than being interrupted midway through host package changes.

Requests use only the configured registry base and fixed paths. Package names
are validated and encoded; user cookies and authorization headers are never
forwarded. Redirects are rejected, responses are bounded while streaming, and
timeouts and plugin unloading abort requests. No server cache or background
polling is created. The frontend uses React Query's request cancellation and
separate query keys for details. Text is rendered as text; outbound links accept
only HTTP(S) without embedded credentials.

## Enable and develop

The server and desktop templates enable the plugin. For an existing deployment,
add this entry to the local `yumeri.json` alongside the dashboard, user, and
settings plugins:

```json
"@velocelab/market": {}
```

Optional configuration:

```json
{
  "registryBaseUrl": "https://registry.veloce.flweb.cn",
  "requestTimeoutMs": 12000,
  "maxResponseBytes": 2097152
}
```

The registry URL is an operator-controlled HTTP(S) base URL without credentials,
query, or fragment. Timeouts are bounded to 1–60 seconds and response limits to
1 KiB–20 MiB. Settings are exposed through the standard plugin configuration
schema; no separate settings store is used.

The published package includes its own TypeScript/Vite configuration and declares
the compiler, React tooling and type packages as development dependencies. With
Node.js 24+ and these dependencies installed, `npm run build` from the package
directory compiles it without a parent repository configuration or sibling source
imports. Its runtime integration uses only the public Yumeri/ Dashboard APIs and
the host's `/dashboard-client.js` shared-runtime URL. The normal application still
provides the Dashboard theme and components; they are not copied into this package.

```sh
yarn install
yarn workspace @velocelab/market test
yarn build
yarn dev
```

The dashboard owns the shared components, theme and common utilities. The market
ships only its dedicated layout rules in `dist/frontend/market.css`, which
`dashboard.addEntry` automatically discovers beside `market.js`; it does not ship
another theme or preflight. New utility classes not present in the published
dashboard stylesheet must be replaced with a market-scoped rule before release. Open
`/chat/market`. The compact list/detail layout follows the host theme;
on narrow screens, select a package and use Back to return to the same filters.

The test sources cover input boundaries, status/JSON errors, streaming limits, timeout
and unload cancellation, permission checks, registration, runtime sharing, and
search/link handling. The source tests use Node's VM modules like the existing
Lab plugin tests.

The operation fixtures also cover per-instance actions, configuration overrides,
desktop configuration-only management and dependency conflicts.
