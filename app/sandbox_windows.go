//go:build windows

package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// SECURITY_CAPABILITIES and these two creation attributes are not exposed by x/sys.
type appContainerSecurityCapabilities struct {
	AppContainerSid *windows.SID
	Capabilities    *windows.SIDAndAttributes
	CapabilityCount uint32
	Reserved        uint32
}

const (
	procThreadAttributeSecurityCapabilities = 0x00020009
	procThreadAttributeJobList              = 0x0002000d
)

var (
	userenv                   = windows.NewLazySystemDLL("userenv.dll")
	createAppContainerProfile = userenv.NewProc("CreateAppContainerProfile")
	deleteAppContainerProfile = userenv.NewProc("DeleteAppContainerProfile")
	deriveAppContainerSid     = userenv.NewProc("DeriveAppContainerSidFromAppContainerName")
)

func defaultSandboxBackend() string {
	if appContainerAvailable() {
		return "appcontainer"
	}
	return "portable-copy"
}

func appContainerAvailable() bool {
	return createAppContainerProfile.Find() == nil && deriveAppContainerSid.Find() == nil
}

func prepareWindowsPowerShell(roots []string) (string, error) {
	if len(roots) < 2 {
		return "", errors.New("expected workspace, scratch directory and optional writable roots")
	}
	shell, sid, err := windowsCommandShell("pwsh", roots, true, "")
	if err != nil || sid == nil {
		return "", err
	}
	return filepath.Base(filepath.Dir(shell)), nil
}

// This launcher has no network capabilities. The parent owns the timeout and
// captures the output, just as it does for the other native launchers.
func runAppContainerLauncher(args []string, cleanup bool) int {
	code, err := appContainerCommand(args, cleanup)
	if err != nil {
		fmt.Fprintln(os.Stderr, "appcontainer:", err)
		return 125
	}
	return code
}

func appContainerCommand(args []string, cleanup bool) (int, error) {
	if !cleanup && len(args) == 2 && (args[0] == "prepare-volume" || args[0] == "unprepare-volume") {
		return 0, configureAppContainerVolume(args[1], args[0] == "unprepare-volume")
	}
	kind := "cmd"
	if len(args) >= 2 && args[0] == "--shell" {
		kind, args = args[1], args[2:]
	}
	prepared := ""
	if kind == "pwsh" && len(args) >= 2 && args[0] == "--prepared-package" {
		prepared, args = args[1], args[2:]
	}
	if len(args) < 3 || strings.TrimSpace(args[2]) == "" {
		return 0, errors.New("expected workspace, temporary directory, command and optional writable roots")
	}
	workspace, err := filepath.Abs(args[0])
	if !cleanup {
		workspace, err = sandboxWorkspace(args[0])
	}
	if err != nil {
		return 0, err
	}
	// Each run has a unique scratch path and SID. Files moved outside a project
	// during one command cannot grant a later command access through a stale ACE.
	roots := append([]string{workspace}, args[3:]...)
	digest := sha256.Sum256([]byte(filepath.Clean(args[1])))
	name := fmt.Sprintf("Veloce.Sandbox.%x", digest[:16])
	profile, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return 0, err
	}
	var sid *windows.SID
	if !appContainerAvailable() {
		return 0, errors.New("Windows AppContainer APIs are unavailable")
	}
	if cleanup {
		hr, _, _ := deriveAppContainerSid.Call(uintptr(unsafe.Pointer(profile)), uintptr(unsafe.Pointer(&sid)))
		if hr != 0 {
			return 0, fmt.Errorf("derive package SID: HRESULT 0x%08x", uint32(hr))
		}
		defer windows.FreeSid(sid)
		// Scratch is removed by the parent. Only durable roots need revocation.
		aclErr := updateAppContainerRoots(roots, sid, true)
		hr, _, _ = deleteAppContainerProfile.Call(uintptr(unsafe.Pointer(profile)))
		if hr != 0 && uint32(hr) != 0x80070002 && uint32(hr) != 0x80070003 {
			return 0, errors.Join(aclErr, fmt.Errorf("delete package profile: HRESULT 0x%08x", uint32(hr)))
		}
		return 0, aclErr
	}
	writable := append(roots, args[1])
	shell, runtimeSID, err := windowsCommandShell(kind, writable, false, prepared)
	if err != nil {
		return 0, err
	}
	caps := appContainerSecurityCapabilities{}
	var capabilities []windows.SIDAndAttributes
	if deriveCapabilitySIDs.Find() == nil {
		volumeSID, err := appContainerVolumeSID()
		if err != nil {
			return 0, err
		}
		capabilities = append(capabilities, windows.SIDAndAttributes{Sid: volumeSID, Attributes: windows.SE_GROUP_ENABLED})
	}
	if runtimeSID != nil {
		capabilities = append(capabilities, windows.SIDAndAttributes{Sid: runtimeSID, Attributes: windows.SE_GROUP_ENABLED})
	}
	if len(capabilities) > 0 {
		caps.Capabilities = &capabilities[0]
		caps.CapabilityCount = uint32(len(capabilities))
	}
	hr, _, _ := createAppContainerProfile.Call(uintptr(unsafe.Pointer(profile)), uintptr(unsafe.Pointer(profile)), uintptr(unsafe.Pointer(profile)),
		uintptr(unsafe.Pointer(caps.Capabilities)), uintptr(caps.CapabilityCount), uintptr(unsafe.Pointer(&sid)))
	if hr != 0 {
		return 0, fmt.Errorf("create package profile: HRESULT 0x%08x", uint32(hr))
	}
	defer windows.FreeSid(sid)
	caps.AppContainerSid = sid
	if err := updateAppContainerRoots(writable, sid, false); err != nil {
		return 0, err
	}
	return launchAppContainerCommand(kind, shell, args[2], args[1], caps)
}

// Updating the same directory from two connector processes must preserve both
// sets of grants. Windows mutex ownership belongs to the acquiring thread.
func updateAppContainerRoots(roots []string, sid *windows.SID, revoke bool) error {
	lockName, err := windows.UTF16PtrFromString(`Local\Veloce.Sandbox.DirectoryGrants`)
	if err != nil {
		return err
	}
	lock, err := windows.CreateMutex(nil, false, lockName)
	if err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return err
	}
	defer windows.CloseHandle(lock)
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if _, err := windows.WaitForSingleObject(lock, windows.INFINITE); err != nil {
		return err
	}
	defer windows.ReleaseMutex(lock)
	var failures []error
	for _, root := range roots {
		if err := updateAppContainerAccess(root, sid, revoke); err != nil && !(revoke && os.IsNotExist(err)) {
			failures = append(failures, fmt.Errorf("update access to %s: %w", root, err))
		}
	}
	return errors.Join(failures...)
}

func updateAppContainerAccess(root string, sid *windows.SID, revoke bool) error {
	sd, err := windows.GetNamedSecurityInfo(root, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if acl == nil {
		return nil
	} // A null DACL already grants access.
	const fileDeleteChild = 0x0040
	const modify = windows.FILE_GENERIC_READ | windows.FILE_GENERIC_WRITE | windows.FILE_GENERIC_EXECUTE | fileDeleteChild
	const inherit = windows.OBJECT_INHERIT_ACE | windows.CONTAINER_INHERIT_ACE
	trustee := windows.TRUSTEE{TrusteeForm: windows.TRUSTEE_IS_SID, TrusteeValue: windows.TrusteeValueFromSID(sid)}
	var entries []windows.EXPLICIT_ACCESS
	if revoke {
		// A timeout can interrupt preparation midway. Revoke any explicit
		// grant for this command, including grants written by an older helper.
		grants, err := appContainerGrantMasks(acl, sid)
		if err != nil {
			return err
		}
		if !grants.present {
			return nil
		}
		entries = []windows.EXPLICIT_ACCESS{{AccessMode: windows.REVOKE_ACCESS, Trustee: trustee}}
	} else {
		// Programs can request DELETE on the object itself when renaming or
		// deleting it. Child objects get this right; the workspace itself must
		// remain anchored at the root selected by the host.
		entries = []windows.EXPLICIT_ACCESS{
			{AccessPermissions: modify, AccessMode: windows.GRANT_ACCESS, Inheritance: inherit, Trustee: trustee},
			{AccessPermissions: windows.DELETE, AccessMode: windows.GRANT_ACCESS, Inheritance: inherit | windows.INHERIT_ONLY_ACE, Trustee: trustee},
		}
	}
	updated, err := windows.ACLFromEntries(entries, acl)
	if err != nil {
		return err
	}
	if !revoke {
		grants, err := appContainerGrantMasks(updated, sid)
		if err != nil {
			return err
		}
		if grants.root != modify || grants.children != modify|windows.DELETE {
			return errors.New("could not grant workspace access with DELETE limited to descendants")
		}
	}
	return windows.SetNamedSecurityInfo(root, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, updated, nil)
}

type appContainerGrants struct {
	present        bool
	root, children windows.ACCESS_MASK
}

func appContainerGrantMasks(acl *windows.ACL, sid *windows.SID) (appContainerGrants, error) {
	const inherit = windows.OBJECT_INHERIT_ACE | windows.CONTAINER_INHERIT_ACE
	var grants appContainerGrants
	for i := uint16(0); i < acl.AceCount; i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(acl, uint32(i), &ace); err != nil {
			return grants, err
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Header.AceFlags&windows.INHERITED_ACE != 0 ||
			!sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			continue
		}
		grants.present = true
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE == 0 {
			grants.root |= ace.Mask
		}
		if ace.Header.AceFlags&inherit == inherit {
			grants.children |= ace.Mask
		}
	}
	return grants, nil
}

func launchAppContainerCommand(kind, shell, command, temp string, caps appContainerSecurityCapabilities) (int, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(job)
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return 0, err
	}

	attributes, err := windows.NewProcThreadAttributeList(3)
	if err != nil {
		return 0, err
	}
	defer attributes.Delete()
	if err := attributes.Update(procThreadAttributeSecurityCapabilities, unsafe.Pointer(&caps), unsafe.Sizeof(caps)); err != nil {
		return 0, err
	}
	if err := attributes.Update(procThreadAttributeJobList, unsafe.Pointer(&job), unsafe.Sizeof(job)); err != nil {
		return 0, err
	}

	var handles [3]windows.Handle
	for i, f := range []*os.File{os.Stdin, os.Stdout, os.Stderr} {
		if err := windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(f.Fd()), windows.CurrentProcess(), &handles[i], 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
			return 0, err
		}
		defer windows.CloseHandle(handles[i])
	}
	if err := attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)); err != nil {
		return 0, err
	}
	systemDir, err := windows.GetSystemDirectory()
	if err != nil {
		return 0, err
	}
	exe, err := windows.UTF16PtrFromString(shell)
	if err != nil {
		return 0, err
	}
	// The inner cmd parses the original text after restoring TEMP. Delayed
	// expansion in the outer cmd keeps command syntax out of that first parse.
	line := `"` + shell + `" /d /v:on /s /c "set "TEMP=!TMPDIR!"& set "TMP=!TMPDIR!"& chcp 65001>nul & "!COMSPEC!" /d /v:off /s /c "!VELOCE_COMMAND!""`
	if kind == "pwsh" {
		line = windows.ComposeCommandLine([]string{shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", appContainerPowerShellBootstrap})
	}
	cmdline, err := windows.UTF16FromString(line)
	if err != nil {
		return 0, err
	}
	// Do not pass server credentials or connector tokens to a confined command.
	// TEMP and TMP are required by Win32 tools, TMPDIR by Unix-compatible tools.
	env := []string{"VELOCE_COMMAND=" + command, "COMSPEC=" + filepath.Join(systemDir, "cmd.exe"),
		"PATH=" + filepath.Dir(shell) + ";" + os.Getenv("PATH"), "TEMP=" + temp, "TMP=" + temp, "TMPDIR=" + temp}
	// The caller starts this helper in the requested working directory, which
	// can be below the workspace. A custom environment must also carry the
	// current drive's working directory for drive-relative paths such as D:file.
	cwd, err := os.Getwd()
	if err != nil {
		return 0, err
	}
	currentDirectory, err := windows.UTF16PtrFromString(cwd)
	if err != nil {
		return 0, err
	}
	if drive := filepath.VolumeName(cwd); len(drive) == 2 && drive[1] == ':' {
		env = append(env, "="+strings.ToUpper(drive)+"="+cwd)
	}
	for _, key := range []string{"APPDATA", "LOCALAPPDATA", "PATHEXT", "SystemDrive", "SystemRoot", "USERPROFILE", "WINDIR"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	sort.Strings(env)
	var block []uint16
	for _, entry := range env {
		value, err := windows.UTF16FromString(entry)
		if err != nil {
			return 0, err
		}
		block = append(block, value...)
	}
	block = append(block, 0)
	startup := windows.StartupInfoEx{StartupInfo: windows.StartupInfo{
		Cb: uint32(unsafe.Sizeof(windows.StartupInfoEx{})), Flags: windows.STARTF_USESTDHANDLES,
		StdInput: handles[0], StdOutput: handles[1], StdErr: handles[2],
	}, ProcThreadAttributeList: attributes.List()}
	var proc windows.ProcessInformation
	err = windows.CreateProcess(exe, &cmdline[0], nil, nil, true, windows.CREATE_UNICODE_ENVIRONMENT|windows.CREATE_NO_WINDOW|windows.EXTENDED_STARTUPINFO_PRESENT, &block[0], currentDirectory, &startup.StartupInfo, &proc)
	runtime.KeepAlive(caps)
	if err != nil {
		if kind == "pwsh" {
			return 0, fmt.Errorf("launch PowerShell 7 at %s: %w. Select cmd, or configure VELOCE_SANDBOX_PWSH with an installation AppContainer can read and execute", shell, err)
		}
		return 0, fmt.Errorf("launch cmd at %s: %w", shell, err)
	}
	defer windows.CloseHandle(proc.Thread)
	defer windows.CloseHandle(proc.Process)
	if _, err := windows.WaitForSingleObject(proc.Process, windows.INFINITE); err != nil {
		return 0, err
	}
	var exitCode uint32
	if err := windows.GetExitCodeProcess(proc.Process, &exitCode); err != nil {
		return 0, err
	}
	return int(exitCode), nil
}
