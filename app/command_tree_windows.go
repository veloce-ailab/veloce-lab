package main

import (
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"

	"golang.org/x/sys/windows"
)

func configureCommandTree(cmd *exec.Cmd) {
	cmd.Cancel = func() error {
		if dir, err := windows.GetSystemDirectory(); err == nil {
			kill := exec.Command(filepath.Join(dir, "taskkill.exe"), "/pid", strconv.Itoa(cmd.Process.Pid), "/t", "/f")
			kill.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
			if err = kill.Run(); err == nil {
				return nil
			}
		}
		return cmd.Process.Kill()
	}
}
