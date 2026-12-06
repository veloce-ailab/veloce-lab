import type { Database } from "yumeri";
import type { HarnessRun } from "./types.js";
import { decodeList, type ConversationRecord, type ConversationToolCall } from "./conversation-records.js";

const unfinished = new Set(["pending", "queued", "approved", "running", "approval_required", "pending_approval"]);

export const isUnfinished = (status: string) => unfinished.has(status);

/** Keep the transcript and run detail in sync with the durable connector outcome. */
export async function settleInterruptedRecords(db: Database, run: HarnessRun) {
  const owner = { user_id: run.user_id };
  const tasks = await db.select("advanced_chat_connector_tasks", { ...owner, run_id: run.id });
  const byCall = new Map<string, typeof tasks[number]>();
  for (const task of tasks) {
    try {
      const id = JSON.parse(task.payload)?.preview_tool_call_id;
      if (id) byCall.set(id, task);
    } catch { /* Older tasks may have no call identifier. */ }
  }
  const settle = (call: ConversationToolCall) => {
    if (!unfinished.has(call.status)) return call;
    const task = byCall.get(call.id) ?? tasks.find(t => t.id === call.arguments?.connector_task_id);
    const status = task?.status === "completed" ? "ok"
      : task?.status === "failed" || task?.status === "rejected" ? "error" : "cancelled";
    return { ...call, status, result: JSON.stringify({
      status: status === "cancelled" ? status : task?.status,
      ...(task && { task_id: task.id }),
      ...(task?.result && { output: task.result }),
      ...(task?.error_message && { error: task.error_message }),
    }) };
  };
  const details = decodeList<ConversationToolCall>(run.tool_call_details);
  const updated_at = new Date().toISOString();
  if (details.some(call => unfinished.has(call.status)))
    await db.update("advanced_chat_runs", { ...owner, id: run.id }, { tool_call_details: JSON.stringify(details.map(settle)), updated_at });
  const key = { ...owner, id: run.assistant_message_id };
  const message = await db.selectOne("advanced_chat_messages", key);
  if (!message) return;
  const calls = decodeList<ConversationToolCall>(message.tool_calls);
  const records = decodeList<ConversationRecord>(message.records);
  const next = records.map(record => {
    if (record.kind === "tool_call" && unfinished.has(record.tool_call.status))
      return { ...record, tool_call: settle(record.tool_call) };
    if (record.kind === "operation" && unfinished.has(record.operation.status))
      return { ...record, operation: { ...record.operation, status: "cancelled", updatedAt: updated_at } };
    return record;
  });
  if (calls.some(call => unfinished.has(call.status)) || next.some((record, i) => record !== records[i]))
    await db.update("advanced_chat_messages", key, { tool_calls: JSON.stringify(calls.map(settle)), records: JSON.stringify(next), updated_at });
}
