package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const powerShellInstallHint = "Install Microsoft PowerShell 7 for this account, or set VELOCE_SANDBOX_PWSH to the absolute pwsh.exe path of a trusted installation."

func windowsCommandShell(kind string, roots []string, prepare bool, preparedPackage string) (string, *windows.SID, error) {
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return "", nil, err
	}
	cache := filepath.Join(local, "Veloce.PowerShell")
	// Reserve the cache before its first creation and for cmd sessions too.
	parent, err := appContainerPhysicalPath(local)
	if err != nil {
		return "", nil, err
	}
	self, err := os.Executable()
	if err != nil {
		return "", nil, err
	}
	launcher, err := appContainerPhysicalPath(self)
	if err != nil {
		return "", nil, err
	}
	var writable []string
	for _, root := range roots {
		path, err := appContainerPhysicalPath(root)
		if err != nil {
			return "", nil, err
		}
		if pathsOverlap(path, filepath.Join(parent, filepath.Base(cache))) || pathWithin(path, launcher) {
			return "", nil, fmt.Errorf("writable directory overlaps the native launcher or PowerShell cache: %s", root)
		}
		writable = append(writable, path)
	}
	var shell string
	var sid *windows.SID
	switch kind {
	case "", "cmd":
		dir, err := windows.GetSystemDirectory()
		if err != nil {
			return "", nil, err
		}
		shell = filepath.Join(dir, "cmd.exe")
	case "pwsh":
		shell, sid, err = resolvePowerShell(cache, preparedPackage, prepare)
		if err != nil {
			return "", nil, err
		}
	default:
		return "", nil, fmt.Errorf("unsupported Windows command shell %q (choose cmd or pwsh)", kind)
	}
	install, err := appContainerPhysicalPath(filepath.Dir(shell))
	if err != nil {
		return "", nil, err
	}
	for _, path := range writable {
		if pathsOverlap(path, install) {
			return "", nil, fmt.Errorf("shell installation overlaps writable directory %s", path)
		}
	}
	return shell, sid, nil
}

func resolvePowerShell(cache, prepared string, prepare bool) (string, *windows.SID, error) {
	var release powerShellRelease
	if prepared == "" {
		if configured := os.Getenv("VELOCE_SANDBOX_PWSH"); configured != "" {
			if !filepath.IsAbs(configured) || !strings.EqualFold(filepath.Base(configured), "pwsh.exe") {
				return "", nil, fmt.Errorf("invalid PowerShell executable %q. %s", configured, powerShellInstallHint)
			}
			exe, err := filepath.EvalSymlinks(configured)
			if err != nil {
				return "", nil, fmt.Errorf("locate PowerShell 7: %w. %s", err, powerShellInstallHint)
			}
			return exe, nil, nil
		}
		for _, folder := range []*windows.KNOWNFOLDERID{windows.FOLDERID_ProgramFilesX64, windows.FOLDERID_ProgramFiles} {
			dir, err := windows.KnownFolderPath(folder, 0)
			if err == nil {
				exe := filepath.Join(dir, "PowerShell", "7", "pwsh.exe")
				if info, err := os.Stat(exe); err == nil && info.Mode().IsRegular() {
					return exe, nil, nil
				}
			}
		}
		var err error
		release, err = registeredPowerShell()
		if err != nil {
			return "", nil, err
		}
	} else {
		// A Store update after preparation only affects the next command.
		var ok bool
		release, ok = parsePowerShellPackage(prepared)
		if !ok {
			return "", nil, errors.New("invalid prepared Microsoft PowerShell package identity")
		}
	}
	sid, err := appContainerCapabilitySID("Veloce.Sandbox.PowerShellRuntime")
	if err != nil {
		return "", nil, err
	}
	exe, err := portablePowerShell(cache, release, sid, prepare)
	if err != nil {
		return "", nil, fmt.Errorf("prepare official PowerShell %s (%s): %w", release.version, release.arch, err)
	}
	return exe, sid, nil
}

type powerShellRelease struct {
	fullName, version, arch string
	order                   uint64
}

// Enumerate Microsoft's package registrations for the connector account. A
// Store update may temporarily leave more than one version registered.
func registeredPowerShell() (powerShellRelease, error) {
	packages := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetPackagesByPackageFamily")
	var selected powerShellRelease
	if err := packages.Find(); err != nil {
		return selected, err
	}
	family, _ := windows.UTF16PtrFromString("Microsoft.PowerShell_8wekyb3d8bbwe")
	var count, length uint32
	ret, _, _ := packages.Call(uintptr(unsafe.Pointer(family)), uintptr(unsafe.Pointer(&count)), 0, uintptr(unsafe.Pointer(&length)), 0)
	if ret == uintptr(windows.ERROR_INSUFFICIENT_BUFFER) && count > 0 && length > 0 {
		names, storage := make([]*uint16, count), make([]uint16, length)
		ret, _, _ = packages.Call(uintptr(unsafe.Pointer(family)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&names[0])), uintptr(unsafe.Pointer(&length)), uintptr(unsafe.Pointer(&storage[0])))
		if ret != 0 {
			return selected, windows.Errno(ret)
		}
		for _, p := range names[:count] {
			if p == nil {
				continue
			}
			release, ok := parsePowerShellPackage(windows.UTF16PtrToString(p))
			if ok && (release.order > selected.order || release.order == selected.order && release.fullName > selected.fullName) {
				selected = release
			}
		}
		runtime.KeepAlive(storage)
	} else if ret != 0 {
		return selected, windows.Errno(ret)
	}
	if selected.fullName == "" {
		return selected, fmt.Errorf("PowerShell 7 was not found. %s", powerShellInstallHint)
	}
	return selected, nil
}

func parsePowerShellPackage(name string) (powerShellRelease, bool) {
	var empty powerShellRelease
	fields := strings.Split(name, "_")
	if len(fields) != 5 || fields[0] != "Microsoft.PowerShell" || fields[3] != "" || fields[4] != "8wekyb3d8bbwe" {
		return empty, false
	}
	arch := fields[2]
	if arch != "x64" && arch != "x86" && arch != "arm64" {
		return empty, false
	}
	parts := strings.Split(fields[1], ".")
	if len(parts) != 4 || parts[0] != "7" {
		return empty, false
	}
	var order uint64
	for _, part := range parts {
		n, err := strconv.ParseUint(part, 10, 16)
		if err != nil || strconv.FormatUint(n, 10) != part {
			return empty, false
		}
		order = order<<16 | n
	}
	return powerShellRelease{name, strings.Join(parts[:3], "."), arch, order}, true
}

func pathsOverlap(a, b string) bool { return pathWithin(a, b) || pathWithin(b, a) }

func pathWithin(root, path string) bool {
	relative, err := filepath.Rel(root, path)
	return err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

// NT device paths refer to the same object across DOS drive aliases, including
// SUBST. Keep the caller's DOS path for CreateProcess and user-visible output.
func appContainerPhysicalPath(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	const volumeNameNT = 2
	buf := make([]uint16, windows.MAX_PATH)
	for {
		n, err := windows.GetFinalPathNameByHandle(windows.Handle(f.Fd()), &buf[0], uint32(len(buf)), volumeNameNT)
		if err != nil {
			return "", err
		}
		if n < uint32(len(buf)) {
			return windows.UTF16ToString(buf[:n]), nil
		}
		buf = make([]uint16, n+1)
	}
}

// Windows redirects TEMP and TMP during AppContainer creation. PowerShell's
// provider can also start on the wrong path if the workspace parent cannot be
// listed. Restore both before parsing the original, unmodified command.
const appContainerPowerShellBootstrap = `
if ($PSVersionTable.PSVersion.Major -ne 7) { throw 'Windows AppContainer requires PowerShell 7.' }
$global:OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $global:OutputEncoding
$env:TEMP = $env:TMP = $env:TMPDIR
$veloceCwd = [Environment]::CurrentDirectory
if ($PWD.ProviderPath -ne $veloceCwd) {
    $root = [IO.Path]::GetPathRoot($veloceCwd)
    if ($PWD.Drive.Root -ne $root) { Set-Location -LiteralPath $root -ErrorAction Stop }
    $PWD.Drive.CurrentLocation = $veloceCwd.Substring($root.Length)
    Set-Variable -Name PWD -Scope Global -Value (Get-Location) -Force -ErrorAction Stop
}
if ($PWD.ProviderPath -ne $veloceCwd -or $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath('.') -ne $veloceCwd) {
    throw "Cannot initialize PowerShell working directory $veloceCwd"
}
Set-Alias -Name powershell -Value ([IO.Path]::Combine($PSHOME, 'pwsh.exe'))
$veloceSource = $env:VELOCE_COMMAND
Remove-Item Env:\VELOCE_COMMAND
$veloceScript = [scriptblock]::Create($veloceSource)
# Capture the final pipeline's success in its own scope. An outer invocation
# can reset $?, and LASTEXITCODE can belong to an earlier native command.
if ($veloceScript.Ast.EndBlock.Unnamed) {
    $veloceScript = [scriptblock]::Create($veloceSource + [Environment]::NewLine + 'if (-not $?) { exit 1 }')
}
. $veloceScript
`
