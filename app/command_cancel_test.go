package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestConnectorStopsRunningCommandOnServerCancellation(t *testing.T) {
	workspace := t.TempDir()
	reported := make(chan map[string]any, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/advanced-chat/connectors/tasks/test/status":
			status := "running"
			if _, err := os.Stat(filepath.Join(workspace, "started")); err == nil {
				status = "cancelled"
			}
			json.NewEncoder(w).Encode(map[string]string{"status": status})
		case "/api/advanced-chat/connectors/tasks/test/result":
			var payload map[string]any
			json.NewDecoder(r.Body).Decode(&payload)
			reported <- payload
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	command := "echo yes > started; sleep 10; echo yes > finished"
	if runtime.GOOS == "windows" {
		command = "echo yes > started & ping -n 11 127.0.0.1 >nul & echo yes > finished"
	}
	client := connectorClient{config: connectorConfig{Server: server.URL}, http: server.Client()}
	begin := time.Now()
	client.runTask(connectorTask{ID: "test", Action: "run_command", WorkspacePath: workspace,
		Payload: map[string]any{"command": command, "approval_mode": "full_access"}}, false, true)
	if payload := <-reported; payload["success"] != false || payload["error"] != "context canceled" {
		t.Fatalf("expected interrupted command, got %v", payload)
	}
	if elapsed := time.Since(begin); elapsed > 5*time.Second {
		t.Fatalf("command and child did not terminate promptly: %v", elapsed)
	}
	if _, err := os.Stat(filepath.Join(workspace, "finished")); !os.IsNotExist(err) {
		t.Fatal("cancelled command reached its last step")
	}
}
