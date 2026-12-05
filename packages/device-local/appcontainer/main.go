package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "expected a sandbox launcher subcommand")
		os.Exit(1)
	}
	switch os.Args[1] {
	case "-sandbox-prepare-pwsh":
		pkg, err := prepareWindowsPowerShell(os.Args[2:])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		if pkg != "" {
			fmt.Println(pkg)
		}
		os.Exit(0)
	case "-sandbox-appcontainer", "-sandbox-appcontainer-cleanup":
		os.Exit(runAppContainerLauncher(os.Args[2:], os.Args[1] == "-sandbox-appcontainer-cleanup"))
	default:
		fmt.Fprintf(os.Stderr, "unknown sandbox launcher command %q\n", os.Args[1])
		os.Exit(1)
	}
}

// sandboxWorkspace resolves and vets the folder a command is confined to.
func sandboxWorkspace(workspace string) (string, error) {
	workspace = strings.TrimSpace(workspace)
	if workspace == "" {
		return "", errors.New("sandboxed commands require a workspace folder; none is set for this session")
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(abs); err != nil || !info.IsDir() {
		return "", fmt.Errorf("folder not found: %s", abs)
	}
	if filepath.Dir(abs) == abs {
		return "", fmt.Errorf("sandboxed commands need a workspace below the filesystem root, not %q", abs)
	}
	// A workspace that is a symlink to the root would hand the machine back while
	// looking confined, so the check follows the link.
	if resolved, err := filepath.EvalSymlinks(abs); err == nil && filepath.Dir(resolved) == resolved {
		return "", fmt.Errorf("sandboxed commands need a workspace below the filesystem root, not %q (which resolves to %q)", abs, resolved)
	}
	return abs, nil
}
