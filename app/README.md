# Veloce App Connector

Local connector for WindyPear agent chat assistant mode.

The connector registers a local device with the backend, polls for approved
tool tasks, and sends task results back to the backend. The workspace directory
is selected in the web session settings.

## Run

Generate a connector token in agent chat > Devices, then run:

```powershell
go run . -server http://localhost:8080 -token <connector-token>
```

If no mode is specified, the connector runs in the standard platform mode for
workspace file and command tools.

## What a device can do

The connector answers the same action set as the built-in local connector
(`packages/device-local`), so a session works the same whichever one it is
pointed at — the host cannot tell them apart, and it parses the same JSON from
both:

| Family | Actions |
|---|---|
| Workspace files | `list_files`, `list_directory`, `read_file`, `write_file`, `replace_text`, `file_sha256` |
| Folder choice | `list_directories`, `list_windows_drives`, `pick_directory` |
| Desktop | `open_file_manager`, `open_terminal`, `open_vscode` |
| Git | `git_status`, `git_action` |
| Terminals | `terminal_open`, `terminal_input`, `terminal_read`, `terminal_resize`, `terminal_close` |
| MCP | `mcp_list_tools`, `mcp_call_tool`, `list_mcp_processes`, `stop_mcp_process` |
| Beyond the built-in connector | `web_search`, `web_fetch`, agent skill and agent group actions, `commit_delta` (sandboxd mode) |

Paths follow the built-in connector's rules: a relative path starts in the
session workspace, an absolute path is accepted only while it stays inside it,
and `list_directories` is the one action that browses the machine (that is how a
workspace gets chosen). File actions answer with the same objects — `{path,
content}`, `{path, entries}`, `{path, size, added, removed}`, `{path, sha256,
size}` — so the panel's file tree and the model's tools read them unchanged.

`VELOCE_CONNECTOR_PICK_COMMAND` replaces the folder dialog with a command that
receives the starting folder as its last argument and prints the chosen one,
which is how a headless or test host supplies its own picker (the built-in
connector has the same hook as `DEVICE_LOCAL_PICK_COMMAND`).

## Command confinement

A session's approval mode decides the terms a command runs under. In `sandbox`
mode (the default) the command runs inside a kernel sandbox: bubblewrap mounts
the world read-only and binds the workspace back writable, and on hosts where
bubblewrap cannot start — a container without user namespaces, a machine without
bwrap — the connector applies the same boundary with Landlock instead. For that
it re-executes itself as

```bash
veloce-app -sandbox-landlock <writable-root>... -- sh -c '<command>'
```

which installs the ruleset on the child and then becomes the command. Either way
a write outside the workspace fails in the kernel (`EROFS` on Linux, `EACCES`
under Landlock), while reads and execs stay available. `full_access` runs
commands unconfined; `assistant` waits for an approval first.

On macOS the connector applies a Seatbelt profile with `sandbox-exec`. Windows 10
and later use AppContainer with an isolated identity for each command. The launcher
adds temporary modify grants to the workspace and scratch directory, starts the
command in a Job Object, and revokes the grants when execution ends. A child
process inherits the requested working directory, including a workspace
subdirectory. Windows restricts reads as well as writes. The launcher requests
no network capabilities.

Windows AppContainer commands default to Command Prompt. Choose **PowerShell 7**
in the chat's sandbox settings to submit PowerShell scripts. A trusted standalone
installation from Program Files, or one explicitly selected with an absolute
`VELOCE_SANDBOX_PWSH` path, runs directly and must allow AppContainer read and
execute access.

If the account uses the Microsoft Store edition, Veloce reads its registered
version and architecture. On first use of that version, the connector downloads
the matching portable ZIP from Microsoft's `PowerShell/PowerShell` GitHub release,
verifies its published SHA-256, and extracts it under
`%LOCALAPPDATA%\Veloce.PowerShell\<full-package-name>`. This requires HTTPS access
to GitHub and its release asset servers. Subsequent commands use the completed
cache offline. The sandbox gets read and execute access. Workspace grants, the
per-command scratch directory and the network restriction continue to apply.
A Store update selects its own cache directory. Older versions remain available
to running sessions. Close Veloce and its commands before removing old version
directories to reclaim disk space. A damaged cache is moved to an
`.incomplete-` directory when its replacement is ready. These directories can
also be removed after sessions exit.

To check the selected shell in a chat, run
`$PSVersionTable.PSVersion.ToString(); $PSHOME; (Get-Location).ProviderPath; $env:TEMP`.
For a Store installation, `$PSHOME` should name the cached release and `$env:TEMP`
should point inside the Veloce instance's `.tmp` directory.

On some local data drives, `cmd /c dir` reports access denied, or PowerShell
cannot find the drive, even though the workspace can be read. These shells
query the drive root for metadata. Veloce's AppContainer requests the named
capability `Veloce.Sandbox.VolumeMetadata` for this query. Normal launches
leave the drive ACL alone.

An operator with permission to change the affected drive root's ACL can
prepare that volume once. From a source checkout, first build the helper as
the normal user with `node packages/sandbox/build-appcontainer.mjs`. Run the
matching Windows helper from a trusted installation for the preparation step
(the following PowerShell example uses an x64 checkout and drive D).

```powershell
$helper = '.\packages\sandbox\dist\appcontainer-x64.exe'
& $helper -sandbox-appcontainer prepare-volume 'D:\'
```

The grant applies to the root directory itself and permits reading attributes
and synchronizing a handle. It persists across runs on that volume until an
operator revokes it. Workspace writes continue to use the per-command identity.
Run Veloce under its usual account. To remove the metadata grant, run
`& $helper -sandbox-appcontainer unprepare-volume 'D:\'`. Each operation can
be repeated. These commands accept fixed local drive roots. Network drives,
directory aliases and tools that require listing the drive root fall outside
this permission.

All three platforms allocate a separate scratch directory for each command under
`<VELOCE_ROOT>/.tmp/`. The default instance root is the working directory where
the service or connector was started. Desktop uses its writable server data
directory. Set the environment variable before starting each standalone service
to select another instance root, for example `$env:VELOCE_ROOT = 'D:\Veloce'`
in PowerShell. TEMP, TMP and TMPDIR point at the run directory, which is removed
after exit or timeout. Backend probes use the same scratch root.

On Linux and macOS, the user cache and `/dev` are also writable.
`VELOCE_SANDBOX_WRITABLE` adds directories to the Go connector, one absolute
path per line. The web connector exposes its writable paths in the sandbox
plugin settings. The Windows source build requires Go 1.26.3 or newer. Running
`yarn dev` or building the sandbox workspace compiles the native launcher.
Published sandbox plugins and desktop packages include the launcher binary.

## Managed cloud sandbox worker

Administrators can register a sandbox host in the admin API, which returns a
host-scoped connector token. Start the same binary on that host in `sandboxd`
mode:

```powershell
go run . -server https://platform.example -token <sandbox-host-token> -mode sandboxd -data-dir D:\veloce-sandboxes
```

`sandboxd` reuses the connector heartbeat and task-polling protocol, but its
workspaces are always created below `data-dir/sandboxes/<sandbox-id>/work`.
It never accepts a user workspace path. By default, commands run in Docker
with the image, CPU, memory, network, PID, capability, and read-only-root
settings supplied by the administrator's host security policy. Docker must be
installed and available on a Docker sandbox host.

For a Windows host, set `security_policy.runtime` to `appcontainer` and set
`security_policy.platform` to `windows`. sandboxd creates a distinct Windows
AppContainer profile for each command, grants it access to its workspace and scratch directory, launches the selected Windows shell with `SECURITY_CAPABILITIES`, and supplies no
network capabilities. This runtime requires no Docker installation, rejects
policies that request network access, and requires a Windows version that
provides the AppContainer APIs.

## Permissions

Workspace file and command tasks usually run against the absolute workspace path
selected in the web session settings, and the connector verifies that directory
exists locally before those tools run. Paths from the model must be relative to
the workspace root.

Message channels may be configured without a workspace limit. In that mode,
file paths must be absolute paths on the connector device. On Windows, the model
can call `list_windows_drives` to discover available drive roots before choosing
an absolute path.

Agent skills are loaded from both the selected workspace `.agents` directory and
the user-level `~/veloce/.agents` directory. User-level skills are returned
under `.agents/global/...` so they do not collide with workspace-local skills.
Network tasks do not require a workspace path.

Read-only actions run directly:

- `list_files`
- `read_file`
- `list_windows_drives` (Windows connectors only)
- `web_search` (supports `auto`, `duckduckgo`, `bing`, `baidu`, and `google`)
- `web_fetch`

Editing actions require approval in the web frontend before the connector can
receive the task, unless automatic approval is enabled for the chat session:

- `write_file`
- `replace_text`

Command execution always requires approval unless the full command starts with
one of the prefixes allowed in the chat session settings:

- `run_command`

## Build

```powershell
go build -o veloce-app.exe .
```
## Special thanks

[Linuxdo](https://linux.do)
