import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conversationRecords,
  mergeConversationOperations,
  mergeConversationTools,
  readConversationRecords,
  toolCallToOperation,
} from "../dist/conversation-records.js";

test("one ordered record list projects text and tool calls by round", () => {
  const records = conversationRecords(
    [{ round: 1, content: "Plan" }, { round: 2, content: "Done" }],
    [{ id: "call-1", name: "read_file", status: "running", round: 1 }],
  );
  assert.deepEqual(records.map(record => [record.kind, record.round]), [["text", 1], ["tool_call", 1], ["text", 2]]);
  assert.deepEqual(readConversationRecords(JSON.stringify(records)), records);
});

test("tool progress upserts a stable id while retaining arguments and result", () => {
  const running = { id: "call-1", name: "read_file", status: "running", arguments: { path: "index.ts" } };
  const approved = mergeConversationTools([running], [{ ...running, status: "approval_required", arguments: { connector_task_id: "task-1" } }]);
  const finished = mergeConversationTools(approved, [{ ...running, status: "ok", result: "file contents" }]);
  assert.deepEqual(finished[0], {
    id: "call-1", name: "read_file", status: "ok", arguments: { path: "index.ts", connector_task_id: "task-1" }, result: "file contents",
  });
});

test("malformed record snapshots fall back to compatibility projections", () => {
  assert.deepEqual(readConversationRecords("{"), []);
  assert.deepEqual(readConversationRecords({ items: [] }), []);
});

test("operation records persist alongside text and tool calls and merge by stable id", () => {
  const initialOp = {
    id: "op-1",
    type: "context.inject",
    source: "external",
    round: 1,
    status: "running",
    meta: ["tool-jobs"],
    input: { content: "build log" },
  };
  const settledOps = mergeConversationOperations([initialOp], [{
    id: "op-1",
    type: "context.inject",
    source: "external",
    round: 1,
    status: "completed",
    output: { content: "build log" },
  }]);
  assert.equal(settledOps.length, 1);
  assert.equal(settledOps[0].status, "completed");
  assert.deepEqual(settledOps[0].meta, ["tool-jobs"]);

  const records = conversationRecords(
    [{ round: 1, content: "Done" }],
    [{ id: "call-1", name: "run_command", status: "ok", round: 1 }],
    [],
    [...settledOps, { id: "call-1", type: "tool_call", source: "model", round: 1, status: "completed" }],
  );
  // Duplicate tool_call id is deduplicated while custom operation is preserved.
  assert.deepEqual(records.map((r) => r.kind), ["operation", "text", "tool_call"]);
  assert.deepEqual(readConversationRecords(JSON.stringify(records)), records);

  const projected = toolCallToOperation({ id: "call-1", name: "run_command", status: "approval_required", arguments: { command: "ls" } });
  assert.equal(projected.type, "tool_call");
  assert.equal(projected.status, "pending_approval");
  assert.deepEqual(projected.input, { name: "run_command", arguments: { command: "ls" } });
});
