package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const runtimeManifestFile = ".veloce-runtime.json"

type runtimeManifest struct {
	Package string
	SHA256  string
	Files   map[string]int64
}

// The cache belongs to the connector user. The capability can only read and
// execute its contents. No ACE is added to WindowsApps or the user profile.
func openRuntimeCache(path string, sid *windows.SID) (*os.Root, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	owner := user.User.Sid.String()
	sd, err := windows.SecurityDescriptorFromString("O:" + owner + "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + owner + ")(A;OICI;0x1200a9;;;" + sid.String() + ")")
	if err != nil {
		return nil, err
	}
	path16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	sa := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	if err := windows.CreateDirectory(path16, &sa); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return nil, err
	}
	attrs, err := windows.GetFileAttributes(path16)
	if err != nil {
		return nil, err
	}
	if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return nil, fmt.Errorf("unexpected runtime cache location %s", path)
	}
	actual, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return nil, err
	}
	gotOwner, _, err := actual.Owner()
	if err != nil {
		return nil, err
	}
	control, _, err := actual.Control()
	if err != nil {
		return nil, err
	}
	if control&windows.SE_DACL_PROTECTED == 0 {
		return nil, fmt.Errorf("runtime cache permissions must be protected on %s", path)
	}
	got, _, err := actual.DACL()
	if err != nil {
		return nil, err
	}
	want, _, err := sd.DACL()
	if err != nil {
		return nil, err
	}
	// Compare the effective ACEs, not ACL padding or auto-inheritance flags.
	if gotOwner == nil || !gotOwner.Equals(user.User.Sid) || got == nil || got.AceCount != want.AceCount {
		return nil, fmt.Errorf("unexpected owner or permissions on %s", path)
	}
	for i := uint32(0); i < uint32(got.AceCount); i++ {
		var a, b *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(got, i, &a); err != nil {
			return nil, err
		}
		if err := windows.GetAce(want, i, &b); err != nil {
			return nil, err
		}
		if a.Header != b.Header || a.Mask != b.Mask || !(*windows.SID)(unsafe.Pointer(&a.SidStart)).Equals((*windows.SID)(unsafe.Pointer(&b.SidStart))) {
			return nil, fmt.Errorf("unexpected access rule on %s", path)
		}
	}
	return os.OpenRoot(path)
}

func portablePowerShell(cache string, release powerShellRelease, sid *windows.SID, prepare bool) (string, error) {
	root, err := openRuntimeCache(cache, sid)
	if err != nil {
		return "", err
	}
	defer root.Close()
	version := release.fullName
	exe := filepath.Join(cache, version, "pwsh.exe")
	if !prepare {
		// The prepare phase verifies the complete file inventory before launch.
		folder, err := root.Lstat(version)
		if err != nil || !folder.IsDir() || isRuntimeReparse(folder) {
			return "", fmt.Errorf("PowerShell runtime is not prepared")
		}
		data, err := root.Lstat(filepath.Join(version, runtimeManifestFile))
		if err != nil || !data.Mode().IsRegular() || isRuntimeReparse(data) {
			return "", fmt.Errorf("runtime is not prepared; run the PowerShell preparation step")
		}
		return exe, nil
	}
	// Byte-range locks are released on process termination and work across
	// Windows sessions. Each version has its own staging directory and lock.
	lock, err := root.OpenFile(version+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	var wait windows.Overlapped
	if err := windows.LockFileEx(windows.Handle(lock.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &wait); err != nil {
		return "", err
	}
	defer windows.UnlockFileEx(windows.Handle(lock.Fd()), 0, 1, 0, &wait)
	if runtimeReady(root, version) {
		return exe, nil
	}
	stage := version + ".install"
	if err := root.RemoveAll(stage); err != nil {
		return "", err
	}
	if err := root.Mkdir(stage, 0700); err != nil {
		return "", err
	}
	defer root.RemoveAll(stage)
	dest, err := root.OpenRoot(stage)
	if err != nil {
		return "", err
	}
	defer dest.Close()
	if err := fetchPowerShell(dest, release); err != nil {
		return "", err
	}
	dest.Close()
	// Do not remove files individually from an incomplete release. If Windows
	// still has it open, leave the whole tree intact and let the caller retry.
	quarantine := ""
	if _, err := root.Lstat(version); err == nil {
		quarantine = fmt.Sprintf("%s.incomplete-%d", version, time.Now().UnixNano())
		if err := root.Rename(version, quarantine); err != nil {
			return "", fmt.Errorf("move incomplete cache aside after closing its PowerShell sessions: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	if err := root.Rename(stage, version); err != nil {
		if quarantine != "" {
			err = errors.Join(err, root.Rename(quarantine, version))
		}
		return "", err
	}
	return exe, nil
}

func runtimeReady(cache *os.Root, version string) bool {
	info, err := cache.Lstat(version)
	if err != nil || !info.IsDir() || isRuntimeReparse(info) {
		return false
	}
	root, err := cache.OpenRoot(version)
	if err != nil {
		return false
	}
	defer root.Close()
	data, err := root.ReadFile(runtimeManifestFile)
	var manifest runtimeManifest
	if err != nil || json.Unmarshal(data, &manifest) != nil || manifest.Package != version || len(manifest.SHA256) != 64 || manifest.Files["pwsh.exe"] <= 0 {
		return false
	}
	count := 0
	err = fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if isRuntimeReparse(info) {
			return fmt.Errorf("unexpected reparse point %s", path)
		}
		if d.IsDir() {
			return nil
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("unexpected runtime file %s", path)
		}
		f, err := root.Open(filepath.FromSlash(path))
		if err != nil {
			return err
		}
		var fileInfo windows.ByHandleFileInformation
		err = windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &fileInfo)
		f.Close()
		if err != nil {
			return err
		}
		if fileInfo.NumberOfLinks != 1 {
			return fmt.Errorf("unexpected runtime hard link %s", path)
		}
		if path == runtimeManifestFile {
			return nil
		}
		if size, ok := manifest.Files[path]; !ok || info.Size() != size {
			return fmt.Errorf("incomplete runtime file %s", path)
		}
		count++
		return nil
	})
	return err == nil && count == len(manifest.Files)
}

func isRuntimeReparse(info os.FileInfo) bool {
	return info.Sys().(*syscall.Win32FileAttributeData).FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

const maxPowerShellArchive = 512 << 20

func fetchPowerShell(root *os.Root, release powerShellRelease) error {
	asset := "PowerShell-" + release.version + "-win-" + release.arch + ".zip"
	client := &http.Client{Timeout: 8 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		host := req.URL.Hostname()
		if len(via) > 5 || req.URL.Scheme != "https" || req.URL.User != nil || !(host == "github.com" || strings.HasSuffix(host, ".githubusercontent.com")) {
			return fmt.Errorf("unexpected release redirect to %s", host)
		}
		return nil
	}}
	tag := "v" + release.version
	meta, err := officialReleaseURL(client, "https://api.github.com/repos/PowerShell/PowerShell/releases/tags/"+tag)
	if err != nil {
		return err
	}
	defer meta.Close()
	var releaseInfo struct {
		Tag    string `json:"tag_name"`
		Body   string
		Assets []struct {
			Name, Digest string
			Size         int64
		}
	}
	if err := json.NewDecoder(io.LimitReader(meta, 4<<20)).Decode(&releaseInfo); err != nil {
		return err
	}
	if releaseInfo.Tag != tag {
		return fmt.Errorf("unexpected PowerShell release %q", releaseInfo.Tag)
	}
	var size int64
	var digest string
	for _, item := range releaseInfo.Assets {
		if item.Name == asset {
			size = item.Size
			digest = strings.TrimPrefix(item.Digest, "sha256:")
			break
		}
	}
	if size <= 0 || size > maxPowerShellArchive {
		return fmt.Errorf("missing or invalid official asset %s", asset)
	}
	// Older GitHub assets predate the digest field. Microsoft publishes their
	// per-file SHA-256 in the release notes.
	if digest == "" {
		pattern := "(?im)^[\\t ]*[-*][\\t ]+" + regexp.QuoteMeta(asset) + "[\\t ]*\\r?\\n[\\t ]*[-*][\\t ]+([a-f0-9]{64})[\\t ]*\\r?$"
		if m := regexp.MustCompile(pattern).FindStringSubmatch(releaseInfo.Body); m != nil {
			digest = m[1]
		}
	}
	expected, err := hex.DecodeString(digest)
	if err != nil || len(expected) != sha256.Size {
		return fmt.Errorf("missing SHA-256 for official release asset %s", asset)
	}
	body, err := officialReleaseURL(client, "https://github.com/PowerShell/PowerShell/releases/download/"+tag+"/"+asset)
	if err != nil {
		return err
	}
	defer body.Close()
	archive, err := root.OpenFile(".download.zip", os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer archive.Close()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(archive, hash), io.LimitReader(body, size+1))
	if err != nil {
		return err
	}
	if n != size || !bytes.Equal(expected, hash.Sum(nil)) {
		return fmt.Errorf("official archive failed size or SHA-256 verification: %s", asset)
	}
	z, err := zip.NewReader(archive, n)
	if err != nil {
		return err
	}
	manifest := runtimeManifest{release.fullName, digest, map[string]int64{}}
	if err := extractPowerShell(root, z, manifest.Files); err != nil {
		return err
	}
	if err := archive.Close(); err != nil {
		return err
	}
	if err := root.Remove(".download.zip"); err != nil {
		return err
	}
	data, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	return root.WriteFile(runtimeManifestFile, data, 0600)
}

func officialReleaseURL(client *http.Client, url string) (io.ReadCloser, error) {
	resp, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("fetch official PowerShell release: %s (%s)", resp.Status, url)
	}
	return resp.Body, nil
}

func extractPowerShell(root *os.Root, z *zip.Reader, files map[string]int64) error {
	var expanded uint64
	if len(z.File) > 25000 {
		return errors.New("unexpected PowerShell archive entry count")
	}
	for _, f := range z.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		local, err := filepath.Localize(strings.TrimSuffix(name, "/"))
		if err != nil || local == "." || strings.ContainsAny(name, ":") {
			return fmt.Errorf("invalid archive path %q", f.Name)
		}
		for _, part := range strings.Split(filepath.ToSlash(local), "/") {
			if strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
				return fmt.Errorf("ambiguous archive path %q", name)
			}
		}
		if f.Mode().IsDir() {
			if err := root.MkdirAll(local, 0700); err != nil {
				return err
			}
			continue
		}
		if !f.Mode().IsRegular() || f.UncompressedSize64 > (2<<30)-expanded {
			return fmt.Errorf("unexpected archive entry %q", name)
		}
		expanded += f.UncompressedSize64
		if err := root.MkdirAll(filepath.Dir(local), 0700); err != nil {
			return err
		}
		out, err := root.OpenFile(local, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		in, err := f.Open()
		if err != nil {
			out.Close()
			return err
		}
		n, copyErr := io.Copy(out, in)
		err = errors.Join(copyErr, in.Close(), out.Close())
		if err != nil {
			return err
		}
		if uint64(n) != f.UncompressedSize64 {
			return fmt.Errorf("invalid archive file length for %s", name)
		}
		files[filepath.ToSlash(local)] = n
	}
	for _, name := range []string{"pwsh.exe", "pwsh.dll", "pwsh.runtimeconfig.json", "hostfxr.dll", "coreclr.dll", "LICENSE.txt", "ThirdPartyNotices.txt"} {
		if files[name] <= 0 {
			return fmt.Errorf("incomplete official PowerShell archive: missing %s", name)
		}
	}
	return nil
}
