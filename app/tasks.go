package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func (client connectorClient) pollLoop() {
	for {
		var envelope taskEnvelope
		err := client.doJSON(http.MethodGet, "/api/advanced-chat/connectors/tasks/next", nil, &envelope)
		if err != nil {
			fmt.Printf("poll failed: %v\n", err)
			time.Sleep(3 * time.Second)
			continue
		}
		if envelope.Task == nil || envelope.Task.ID == "" {
			// Nothing to do yet. The server answers an empty queue immediately, so
			// a bare `continue` would hammer it — and its database — as fast as the
			// network allows; a short pause keeps a tool call responsive without
			// turning an idle connector into a spin loop.
			time.Sleep(idlePollInterval)
			continue
		}
		// Terminal tasks are short-lived polls that must not queue behind a
		// long-running command, so they run alongside the poll loop.
		if isTerminalTaskAction(envelope.Task.Action) {
			task := *envelope.Task
			go client.runTask(task, false, false)
			continue
		}
		fmt.Printf("\nTask %s: %s\n", envelope.Task.ID, envelope.Task.Action)
		client.runTask(*envelope.Task, true, envelope.WatchCancellation)
	}
}

func (client connectorClient) runTask(task connectorTask, verbose bool, watchCancellation bool) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if watchCancellation && task.Action == "run_command" {
		go client.watchCommand(ctx, cancel, task.ID)
	}
	result, execErr := client.executeTask(ctx, task)
	cancel()
	payload := result.payload(execErr == nil)
	if execErr != nil {
		payload["error"] = execErr.Error()
		fmt.Printf("Task %s failed: %v\n", task.ID, execErr)
	} else if verbose {
		fmt.Println("Task completed")
	}
	path := "/api/advanced-chat/connectors/tasks/" + task.ID + "/result"
	if err := client.doJSON(http.MethodPost, path, payload, nil); err != nil {
		fmt.Printf("result upload failed: %v\n", err)
	}
}

// A polling connector can be on another host. Stop watching as soon as the
// command finishes, including a status request already in flight.
func (client connectorClient) watchCommand(ctx context.Context, cancel context.CancelFunc, id string) {
	ticker := time.NewTicker(idlePollInterval)
	defer ticker.Stop()
	for {
		var state struct {
			Status string `json:"status"`
		}
		err := client.doJSONContext(ctx, http.MethodGet, "/api/advanced-chat/connectors/tasks/"+url.PathEscape(id)+"/status", nil, &state)
		if err == nil && state.Status == "cancelled" {
			cancel()
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// idlePollInterval is how long the poll loop rests between empty answers.
const idlePollInterval = 250 * time.Millisecond

func isTerminalTaskAction(action string) bool {
	switch action {
	case "terminal_open", "terminal_input", "terminal_read", "terminal_resize", "terminal_close":
		return true
	// A status poll must not queue behind a long-running command, and a git
	// action is as quick as a terminal round trip, so both run alongside the
	// poll loop like the terminal tasks do.
	case "git_status", "git_action":
		return true
	default:
		return false
	}
}

type taskResult struct {
	Result   string
	Output   string
	Stdout   string
	Stderr   string
	ExitCode *int
}

func textTaskResult(text string) taskResult {
	return taskResult{Result: text}
}

func commandTaskResult(result commandResult) taskResult {
	return taskResult{
		Result:   result.Result,
		Output:   result.Output,
		Stdout:   result.Stdout,
		Stderr:   result.Stderr,
		ExitCode: result.ExitCode,
	}
}

func (result taskResult) payload(success bool) map[string]interface{} {
	payload := map[string]interface{}{
		"success": success,
		"result":  result.Result,
	}
	if result.Output != "" {
		payload["output"] = result.Output
	}
	if result.Stdout != "" {
		payload["stdout"] = result.Stdout
	}
	if result.Stderr != "" {
		payload["stderr"] = result.Stderr
	}
	if result.ExitCode != nil {
		payload["exit_code"] = *result.ExitCode
	}
	return payload
}

func (client connectorClient) executeTask(ctx context.Context, task connectorTask) (taskResult, error) {
	if client.config.Mode == connectorModeSandboxd && strings.TrimSpace(stringArg(task.Payload, "cloud_sandbox_id")) != "" {
		return client.executeSandboxdTask(ctx, task)
	}
	switch task.Action {
	case "web_search":
		result, err := webSearch(
			stringArg(task.Payload, "query"),
			intArg(task.Payload, "max_results", 5),
			stringArg(task.Payload, "language"),
			stringArg(task.Payload, "region"),
			stringArg(task.Payload, "time_range"),
			stringArg(task.Payload, "engine"),
		)
		return textTaskResult(result), err
	case "web_fetch":
		result, err := webFetch(
			stringArg(task.Payload, "url"),
			intArg(task.Payload, "max_bytes", webFetchDefaultMaxBytes),
		)
		return textTaskResult(result), err
	case "mcp_list_tools":
		if client.mcp == nil {
			return taskResult{}, fmt.Errorf("mcp manager is not available")
		}
		result, err := client.mcp.listTools(task.Payload)
		return textTaskResult(result), err
	case "mcp_call_tool":
		if client.mcp == nil {
			return taskResult{}, fmt.Errorf("mcp manager is not available")
		}
		result, err := client.mcp.callTool(task.Payload)
		return textTaskResult(result), err
	case "list_mcp_processes":
		if client.mcp == nil {
			return taskResult{}, fmt.Errorf("mcp manager is not available")
		}
		result, err := client.mcp.listProcesses()
		return textTaskResult(result), err
	case "stop_mcp_process":
		if client.mcp == nil {
			return taskResult{}, fmt.Errorf("mcp manager is not available")
		}
		result, err := client.mcp.stopProcess(stringArg(task.Payload, "key"))
		return textTaskResult(result), err
	case "terminal_open":
		if client.terminals == nil {
			return taskResult{}, fmt.Errorf("terminal manager is not available")
		}
		result, err := client.terminals.open(task.Payload)
		return textTaskResult(result), err
	case "terminal_input":
		if client.terminals == nil {
			return taskResult{}, fmt.Errorf("terminal manager is not available")
		}
		result, err := client.terminals.input(task.Payload)
		return textTaskResult(result), err
	case "terminal_read":
		if client.terminals == nil {
			return taskResult{}, fmt.Errorf("terminal manager is not available")
		}
		result, err := client.terminals.read(task.Payload)
		return textTaskResult(result), err
	case "terminal_resize":
		if client.terminals == nil {
			return taskResult{}, fmt.Errorf("terminal manager is not available")
		}
		result, err := client.terminals.resize(task.Payload)
		return textTaskResult(result), err
	case "terminal_close":
		if client.terminals == nil {
			return taskResult{}, fmt.Errorf("terminal manager is not available")
		}
		result, err := client.terminals.close(task.Payload)
		return textTaskResult(result), err
	case "list_agent_skills":
		result, err := listAgentSkills(task.WorkspacePath)
		return textTaskResult(result), err
	case "read_agent_skill":
		result, err := readAgentSkill(task.WorkspacePath, stringArg(task.Payload, "id"), stringArg(task.Payload, "path"), intArg(task.Payload, "max_bytes", 65536))
		return textTaskResult(result), err
	case "read_agent_skill_resource":
		result, err := readAgentSkillResource(task.WorkspacePath, stringArg(task.Payload, "id"), stringArg(task.Payload, "path"), stringArg(task.Payload, "resource"), intArg(task.Payload, "max_bytes", 65536))
		return textTaskResult(result), err
	case "sync_agent_skills":
		result, err := syncAgentSkills(task.Payload)
		return textTaskResult(result), err
	case "list_windows_drives":
		return jsonAction(windowsDriveEntries(), nil)
	case "list_directories":
		return jsonAction(actionListDirectories("", task.Payload))
	case "pick_directory":
		return jsonAction(actionPickDirectory(task.Payload))
	case "list_agent_groups":
		result, err := listAgentGroups()
		return textTaskResult(result), err
	case "read_agent_group":
		result, err := readAgentGroup(stringArg(task.Payload, "id"))
		return textTaskResult(result), err
	case "write_agent_group":
		result, err := writeAgentGroup(stringArg(task.Payload, "id"), stringArg(task.Payload, "content"))
		return textTaskResult(result), err
	case "delete_agent_group":
		result, err := deleteAgentGroup(stringArg(task.Payload, "id"))
		return textTaskResult(result), err
	}
	workspace := ""
	if strings.TrimSpace(task.WorkspacePath) != "" {
		var err error
		workspace, err = client.workspaceRoot(task.WorkspacePath)
		if err != nil {
			return taskResult{}, err
		}
	}
	sandboxID := stringArg(task.Payload, "sandbox_id")
	sandboxWorkspace := workspace
	if strings.TrimSpace(sandboxID) != "" && strings.TrimSpace(workspace) != "" && task.Action != "run_command" && task.Action != "commit_delta" {
		var err error
		sandboxWorkspace, err = prepareSandboxWorkspace(workspace, sandboxID)
		if err != nil {
			return taskResult{}, err
		}
	}
	switch task.Action {
	// These four answer with the same JSON the built-in connector returns, so
	// the panel and the tools cannot tell which connector served them.
	case "list_files", "list_directory":
		return jsonAction(actionListDirectory(sandboxWorkspace, task.Payload))
	case "read_file":
		return jsonAction(actionReadFile(sandboxWorkspace, task.Payload))
	case "file_sha256":
		return jsonAction(actionFileSHA256(sandboxWorkspace, task.Payload))
	case "write_file":
		return jsonAction(actionWriteFile(sandboxWorkspace, task.Payload))
	case "replace_text":
		return jsonAction(actionReplaceText(sandboxWorkspace, task.Payload))
	case "open_file_manager":
		return jsonAction(actionOpenPath(workspace, task.Payload, openFileManager))
	case "open_terminal":
		return jsonAction(actionOpenPath(workspace, task.Payload, openTerminal))
	case "open_vscode":
		return jsonAction(actionOpenPath(workspace, task.Payload, openVSCode))
	case "commit_delta":
		result, err := commitDelta(workspace, task.Payload)
		return textTaskResult(result), err
	case "git_status":
		// The result is the JSON the dashboard's git panel parses, so the
		// workspace route can hand it through unchanged.
		result, err := gitStatusJSON(workspace, stringArg(task.Payload, "compare_branch"))
		return textTaskResult(result), err
	case "git_action":
		result, err := gitActionJSON(workspace, stringArg(task.Payload, "action"), stringArg(task.Payload, "message"))
		return textTaskResult(result), err
	case "run_command":
		timeout := intArg(task.Payload, "timeout_sec", 30)
		// A sandbox-mode session is held to its workspace by the kernel, so it
		// does not need the copy-on-write path below; a cloud sandbox already
		// runs in a workspace of its own and keeps using it.
		if strings.TrimSpace(stringArg(task.Payload, "sandbox_id")) == "" && isSandboxSession(task.Payload) {
			result, err := runSandboxedCommand(ctx, workspace, stringArg(task.Payload, "command"), timeout, stringArg(task.Payload, "shell"))
			return commandTaskResult(result), err
		}
		result, err := runCommandWithSandbox(ctx, workspace, stringArg(task.Payload, "command"), timeout, sandboxCommandOptions{
			SandboxID: stringArg(task.Payload, "sandbox_id"),
			Backend:   stringArg(task.Payload, "sandbox_backend"),
			Shell:     stringArg(task.Payload, "shell"),
		})
		return commandTaskResult(result), err
	default:
		return taskResult{}, fmt.Errorf("unsupported action %q", task.Action)
	}
}

func (client connectorClient) executeSandboxdTask(ctx context.Context, task connectorTask) (taskResult, error) {
	if task.Action == "cleanup_cloud_sandbox" {
		result, err := client.cleanupSandboxdWorkspace(stringArg(task.Payload, "cloud_sandbox_id"))
		return textTaskResult(result), err
	}
	workspace, err := client.sandboxdWorkspace(stringArg(task.Payload, "cloud_sandbox_id"))
	if err != nil {
		return taskResult{}, err
	}
	switch task.Action {
	case "list_files":
		result, err := listFiles(workspace, stringArg(task.Payload, "path"), intArg(task.Payload, "max_entries", 100))
		return textTaskResult(result), err
	case "read_file":
		result, err := readFile(workspace, stringArg(task.Payload, "path"), intArg(task.Payload, "max_bytes", 120000))
		return textTaskResult(result), err
	case "file_sha256":
		result, err := fileSHA256(workspace, stringArg(task.Payload, "path"))
		return textTaskResult(result), err
	case "write_file":
		result, err := writeFile(workspace, stringArg(task.Payload, "path"), stringArg(task.Payload, "content"), boolArg(task.Payload, "overwrite"), boolArg(task.Payload, "create_dirs"))
		return textTaskResult(result), err
	case "replace_text":
		result, err := replaceText(workspace, stringArg(task.Payload, "path"), stringArg(task.Payload, "old_text"), stringArg(task.Payload, "new_text"))
		return textTaskResult(result), err
	case "run_command":
		spec, err := sandboxdSpecFromTask(task.Payload)
		if err != nil {
			return taskResult{}, err
		}
		result, err := runSandboxdCommand(ctx, workspace, stringArg(task.Payload, "command"), intArg(task.Payload, "timeout_sec", 30), spec, stringArg(task.Payload, "shell"))
		return commandTaskResult(result), err
	default:
		return taskResult{}, fmt.Errorf("sandboxd does not allow action %q", task.Action)
	}
}
