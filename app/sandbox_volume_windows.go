package main

import (
	"errors"
	"fmt"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	deriveCapabilitySIDs = windows.NewLazySystemDLL("kernelbase.dll").NewProc("DeriveCapabilitySidsFromName")
	deleteVolumeACE      = windows.NewLazySystemDLL("advapi32.dll").NewProc("DeleteAce")
)

func appContainerVolumeSID() (*windows.SID, error) {
	return appContainerCapabilitySID("Veloce.Sandbox.VolumeMetadata")
}

func appContainerCapabilitySID(capability string) (*windows.SID, error) {
	if err := deriveCapabilitySIDs.Find(); err != nil {
		return nil, err
	}
	name, err := windows.UTF16PtrFromString(capability)
	if err != nil {
		return nil, err
	}
	var groups, capabilities **windows.SID
	var groupCount, capabilityCount uint32
	ok, _, err := deriveCapabilitySIDs.Call(uintptr(unsafe.Pointer(name)),
		uintptr(unsafe.Pointer(&groups)), uintptr(unsafe.Pointer(&groupCount)),
		uintptr(unsafe.Pointer(&capabilities)), uintptr(unsafe.Pointer(&capabilityCount)))
	if ok == 0 {
		return nil, fmt.Errorf("derive capability %s: %w", capability, err)
	}
	// Both arrays and each SID have independent LocalAlloc lifetimes.
	defer freeCapabilitySIDs(groups, groupCount)
	defer freeCapabilitySIDs(capabilities, capabilityCount)
	if capabilityCount != 1 || capabilities == nil || *capabilities == nil {
		return nil, fmt.Errorf("expected one SID for capability %s", capability)
	}
	return (*capabilities).Copy()
}

func freeCapabilitySIDs(array **windows.SID, count uint32) {
	if array != nil {
		for _, sid := range unsafe.Slice(array, count) {
			windows.LocalFree(windows.Handle(unsafe.Pointer(sid)))
		}
		windows.LocalFree(windows.Handle(unsafe.Pointer(array)))
	}
}

// An explicit operator action. Ordinary command launches never edit a drive
// ACL. Resolve the drive's mount point first so an alias to a subdirectory
// cannot accidentally prepare the entire underlying volume.
func configureAppContainerVolume(root string, remove bool) error {
	if len(root) != 3 || root[1:] != `:\` ||
		!((root[0] >= 'a' && root[0] <= 'z') || (root[0] >= 'A' && root[0] <= 'Z')) {
		return errors.New(`expected a fixed local drive root such as D:\`)
	}
	path, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return err
	}
	var volume [64]uint16
	if err := windows.GetVolumeNameForVolumeMountPoint(path, &volume[0], uint32(len(volume))); err != nil {
		return fmt.Errorf("resolve volume mount point %s: %w", root, err)
	}
	if windows.GetDriveType(&volume[0]) != windows.DRIVE_FIXED {
		return fmt.Errorf("%s is not a fixed local drive", root)
	}
	// SetSecurityInfo explicitly suppresses propagation to existing children
	// for handles opened with MAXIMUM_ALLOWED. SetNamedSecurityInfo could
	// reapply older inheritable entries throughout the volume.
	handle, err := windows.CreateFile(path, windows.MAXIMUM_ALLOWED,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	// Check the opened directory itself before writing, including when a DOS
	// drive letter aliases a directory or is remapped during preparation.
	const volumeNameGUID = 1
	var actual [64]uint16
	n, err := windows.GetFinalPathNameByHandle(handle, &actual[0], uint32(len(actual)), volumeNameGUID)
	if err != nil {
		return err
	}
	if n >= uint32(len(actual)) || !strings.EqualFold(
		strings.TrimSuffix(windows.UTF16ToString(actual[:n]), `\`),
		strings.TrimSuffix(windows.UTF16ToString(volume[:]), `\`)) {
		return fmt.Errorf("%s does not refer to the volume root", root)
	}
	sid, err := appContainerVolumeSID()
	if err != nil {
		return err
	}
	if err := setAppContainerVolumeAccess(handle, sid, remove); err != nil {
		return fmt.Errorf("configure volume metadata on %s (requires permission to change this root ACL): %w", root, err)
	}
	return nil
}

func setAppContainerVolumeAccess(handle windows.Handle, sid *windows.SID, remove bool) error {
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil {
		return err // A null DACL already permits the query.
	}
	const metadata = windows.SYNCHRONIZE | windows.FILE_READ_ATTRIBUTES
	for i := uint16(0); i < acl.AceCount; i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(acl, uint32(i), &ace); err != nil {
			return err
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			continue
		}
		if ace.Header.AceFlags != 0 || ace.Mask != metadata {
			if !remove {
				return errors.New("volume metadata capability already has a different access rule")
			}
			continue
		}
		if !remove {
			return nil
		}
		// REVOKE_ACCESS would remove unrelated entries for the same trustee.
		if ok, _, err := deleteVolumeACE.Call(uintptr(unsafe.Pointer(acl)), uintptr(i)); ok == 0 {
			return err
		}
		return windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
	}
	if remove {
		return nil
	}
	entry := windows.EXPLICIT_ACCESS{AccessPermissions: metadata, AccessMode: windows.GRANT_ACCESS,
		Trustee: windows.TRUSTEE{TrusteeForm: windows.TRUSTEE_IS_SID, TrusteeValue: windows.TrusteeValueFromSID(sid)}}
	acl, err = windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{entry}, acl)
	if err != nil {
		return err
	}
	return windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}
