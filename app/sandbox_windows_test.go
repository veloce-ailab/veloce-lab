//go:build windows

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestAppContainerRevokesAccessAfterTimeout(t *testing.T) {
	root := t.TempDir()
	workspace := t.TempDir()
	t.Setenv("VELOCE_ROOT", root)
	readACL := func() string {
		t.Helper()
		sd, err := windows.GetNamedSecurityInfo(workspace, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		return sd.String()
	}
	before := readACL()
	// Leave the shell and a child alive until the job is terminated.
	_, err := runSandboxedCommand(context.Background(), workspace, `cmd.exe /d /c "for /l %i in (1,1,2147483647) do @rem tick"`, 1, "")
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("expected timeout, got %v", err)
	}
	if after := readACL(); after != before {
		t.Fatalf("workspace ACL changed after timeout: %s -> %s", before, after)
	}
	entries, err := os.ReadDir(filepath.Join(root, ".tmp"))
	if err != nil || len(entries) != 0 {
		t.Fatalf("scratch after timeout: %v, %v", entries, err)
	}
}

func TestAppContainerVolumeMetadataOnly(t *testing.T) {
	// Exercise the ACL change on a temporary directory, never a physical drive.
	root := t.TempDir()
	child := filepath.Join(root, "child")
	if err := os.Mkdir(child, 0700); err != nil {
		t.Fatal(err)
	}
	aclText := func(path string) string {
		t.Helper()
		sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		return sd.String()
	}
	before, childBefore := aclText(root), aclText(child)
	path, err := windows.UTF16PtrFromString(root)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(path, windows.MAXIMUM_ALLOWED,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	sid, err := appContainerVolumeSID()
	if err != nil {
		t.Fatal(err)
	}
	update := func(remove bool) {
		t.Helper()
		if err := setAppContainerVolumeAccess(handle, sid, remove); err != nil {
			t.Fatal(err)
		}
		if aclText(child) != childBefore {
			t.Fatal("metadata change propagated to a child")
		}
	}
	update(false)
	prepared := aclText(root)
	if !strings.Contains(prepared, sid.String()) {
		t.Fatal("metadata capability missing from the directory ACL")
	}
	update(false)
	if aclText(root) != prepared {
		t.Fatal("repeated preparation changed the ACL")
	}
	update(true)
	update(true)
	if aclText(root) != before {
		t.Fatal("removing the metadata grant changed the original ACL")
	}
}

func TestAppContainerDeleteGrantIsForDescendants(t *testing.T) {
	root := t.TempDir()
	child := filepath.Join(root, "subdirectory")
	if err := os.Mkdir(child, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(child, "file")
	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}
	sid, err := windows.StringToSid("S-1-15-2-177911-44731-223012-117912-22464-22341-112081")
	if err != nil {
		t.Fatal(err)
	}
	descriptor := func(path string) *windows.SECURITY_DESCRIPTOR {
		t.Helper()
		sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		return sd
	}
	original := make(map[string]string)
	for _, path := range []string{root, child, file} {
		original[path] = descriptor(path).String()
	}
	if err := updateAppContainerAccess(root, sid, false); err != nil {
		t.Fatal(err)
	}
	for path := range original {
		acl, _, err := descriptor(path).DACL()
		if err != nil {
			t.Fatal(err)
		}
		var mask windows.ACCESS_MASK
		for i := uint16(0); i < acl.AceCount; i++ {
			var ace *windows.ACCESS_ALLOWED_ACE
			if err := windows.GetAce(acl, uint32(i), &ace); err != nil {
				t.Fatal(err)
			}
			if ace.Header.AceType == windows.ACCESS_ALLOWED_ACE_TYPE && ace.Header.AceFlags&windows.INHERIT_ONLY_ACE == 0 &&
				sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
				mask |= ace.Mask
			}
		}
		if (mask&windows.DELETE != 0) != (path != root) {
			t.Fatalf("unexpected effective DELETE permission on %s: %#x", path, mask)
		}
	}
	if err := updateAppContainerAccess(root, sid, true); err != nil {
		t.Fatal(err)
	}
	for path, before := range original {
		if descriptor(path).String() != before {
			t.Fatalf("failed to restore the ACL on %s", path)
		}
	}
}
