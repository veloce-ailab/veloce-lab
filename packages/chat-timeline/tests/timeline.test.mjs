import assert from "node:assert/strict";
import { test } from "node:test";
import { apply as applyTimeline } from "../dist/index.js";
import { apply as applyRuntime } from "../../agent-runtime/dist/index.js";

test("chat-timeline aggregates LLM rounds and deep Operation introspection with formats and raw JSON", async () => {
  let runtime;
  applyRuntime({
    registerComponent(name, svc) {
      if (name === "agent-runtime") runtime = svc;
    },
  });

  const routes = new Map();
  const entriesAdded = [];
  const dbRows = {
    advanced_chat_sessions: [
      { id: "s1", user_id: 1, title: "Debug session", model_name: "gpt-4o", run_mode: "assistant", visible: true, updated_at: "2026-11-28T12:00:05.000Z" },
    ],
    advanced_chat_runs: [
      { id: "r1", session_id: "s1", user_id: 1, status: "completed", mode: "assistant", current_round: 2, tool_calls: 1, first_token_ms: 120, started_at: "2026-11-28T12:00:00.000Z", finished_at: "2026-11-28T12:00:05.000Z", created_at: "2026-11-28T12:00:00.000Z", updated_at: "2026-11-28T12:00:05.000Z", error_message: "", assistant_message_id: "m1", tool_call_details: "[]" },
    ],
    advanced_chat_messages: [
      { id: "m1", session_id: "s1", user_id: 1, role: "assistant", content: "Done", sort_order: 1, input_tokens: 100, output_tokens: 40, cached_input_tokens: 10 },
    ],
    advanced_chat_run_events: [
      {
        run_id: "r1",
        session_id: "s1",
        user_id: 1,
        seq: 1,
        event: "llm_round",
        payload: JSON.stringify({
          round: 1,
          model: "gpt-4o",
          channelType: "openai",
          stream: true,
          startedAt: "2026-11-28T12:00:00.000Z",
          finishedAt: "2026-11-28T12:00:01.200Z",
          durationMs: 1200,
          firstTokenMs: 120,
          inputTokens: 100,
          outputTokens: 40,
          cachedInputTokens: 10,
          finishReason: "tool_calls",
          messageCount: 2,
          toolCount: 5,
          contentLength: 0,
          toolCallCount: 1,
          status: "ok",
        }),
        created_at: "2026-11-28T12:00:01.200Z",
      },
      {
        run_id: "r1",
        session_id: "s1",
        user_id: 1,
        seq: 2,
        event: "operation",
        payload: JSON.stringify({
          phase: "running",
          startedAt: "2026-11-28T12:00:01.250Z",
          operation: {
            id: "op-cmd-1",
            type: "tool_call",
            source: "model",
            round: 1,
            status: "running",
            input: { name: "run_command", arguments: { command: "npm test", cwd: "/repo" } },
            createdAt: "2026-11-28T12:00:01.250Z",
            updatedAt: "2026-11-28T12:00:01.250Z",
          },
        }),
        created_at: "2026-11-28T12:00:01.250Z",
      },
      {
        run_id: "r1",
        session_id: "s1",
        user_id: 1,
        seq: 3,
        event: "operation",
        payload: JSON.stringify({
          phase: "settled",
          startedAt: "2026-11-28T12:00:01.250Z",
          finishedAt: "2026-11-28T12:00:02.050Z",
          durationMs: 800,
          operation: {
            id: "op-cmd-1",
            type: "tool_call",
            source: "model",
            round: 1,
            status: "completed",
            input: { name: "run_command", arguments: { command: "npm test", cwd: "/repo" } },
            output: { name: "run_command", result: "{\"exit_code\":0,\"output\":\"ok\"}" },
            createdAt: "2026-11-28T12:00:01.250Z",
            updatedAt: "2026-11-28T12:00:02.050Z",
          },
        }),
        created_at: "2026-11-28T12:00:02.050Z",
      },
    ],
  };

  applyTimeline({
    component: {
      database: {
        select: async (table, filter) =>
          (dbRows[table] || []).filter((row) =>
            Object.entries(filter).every(([k, v]) => row[k] === v),
          ),
        selectOne: async (table, filter) =>
          (dbRows[table] || []).find((row) =>
            Object.entries(filter).every(([k, v]) => row[k] === v),
          ),
      },
      dashboard: { addEntry: (entry) => entriesAdded.push(entry) },
      "agent-runtime": runtime,
    },
    route(path) {
      return {
        methods() {
          return {
            action(fn) {
              routes.set(path, fn);
            },
          };
        },
      };
    },
  });

  assert.equal(entriesAdded.length, 1);
  assert.equal(entriesAdded[0].plugin, "chat-timeline");

  let timelineBody;
  await routes.get("/api/user/chat-timeline/sessions/:id")(
    { properties: { user: { id: 1 } }, respond(data) { timelineBody = data; } },
    new URLSearchParams(),
    "s1",
  );

  assert.equal(timelineBody.entries.length, 2);
  const [llmEntry, opEntry] = timelineBody.entries;
  assert.equal(llmEntry.kind, "llm");
  assert.equal(llmEntry.durationMs, 1200);
  assert.deepEqual(llmEntry.tokens, { input: 100, output: 40, cached: 10 });

  assert.equal(opEntry.kind, "operation");
  assert.equal(opEntry.status, "completed");
  assert.equal(opEntry.durationMs, 800);
  assert.equal(opEntry.operation.registered, true);
  assert.equal(opEntry.operation.inputFormat.kind, "object");
  assert.equal(opEntry.operation.outputFormat.kind, "object");
  assert.equal(opEntry.raw.id, "op-cmd-1");
});
