//go:build !windows

package main

import "errors"

func prepareWindowsPowerShell([]string) (string, error) {
	return "", errors.New("PowerShell preparation requires Windows")
}

func defaultSandboxBackend() string {
	return "portable-copy"
}

func appContainerAvailable() bool {
	return false
}

func runAppContainerLauncher(args []string, cleanup bool) int { return 125 }
