// Tables owned by this plugin.
//
// The columns mirror the schema the Go implementation left behind, so a
// database created by it and one created here agree. `extend` is idempotent:
// it creates the table when it is missing and adds columns that are absent.
import type { Database } from "yumeri";

export async function ensureTables(db: Database): Promise<void> {
  await db.extend(
    "advanced_chat_connector_devices",
    {
      id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      token_hash: { type: "string", nullable: false },
      name: { type: "string", nullable: false },
      remark: { type: "string", initial: "" },
      hostname: "string",
      os: "string",
      arch: "string",
      version: "string",
      kind: { type: "string", initial: "cli" },
      desktop_instance_id: { type: "string", initial: "" },
      mode: { type: "string", initial: "platform" },
      status: { type: "string", initial: "offline" },
      last_seen_at: "timestamp",
      created_at: "timestamp",
      updated_at: "timestamp",
    },
    { unique: [["token_hash"]] },
  );
  await db.extend(
    "advanced_chat_connector_tasks",
    {
      id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      device_id: { type: "string", nullable: false },
      run_id: "string",
      action: { type: "string", nullable: false },
      workspace_path: { type: "string", initial: "" },
      payload: { type: "string", initial: "{}" },
      status: { type: "string", nullable: false },
      result: { type: "string", initial: "" },
      error_message: { type: "string", initial: "" },
      started_at: "timestamp",
      finished_at: "timestamp",
      created_at: "timestamp",
      updated_at: "timestamp",
    },
  );
  await db.extend(
    "advanced_chat_connector_credentials",
    {
      id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      name: { type: "string", nullable: false },
      type: { type: "string", nullable: false },
      key: { type: "string", nullable: false },
      value: { type: "string", nullable: false },
      created_at: "timestamp",
      updated_at: "timestamp",
    },
  );
  await db.extend(
    "advanced_chat_connector_credential_bindings",
    {
      id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      device_id: { type: "string", nullable: false },
      credential_id: { type: "string", nullable: false },
      created_at: "timestamp",
    },
    { unique: [["device_id", "credential_id"]] },
  );
}
