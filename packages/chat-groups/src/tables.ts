import type { Database } from "yumeri";

export async function ensureTables(db: Database): Promise<void> {
  await db.extend("advanced_chat_chat_groups", {
    id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    name: { type: "string", nullable: false },
    description: { type: "string", initial: "" },
    connector_device_id: { type: "string", initial: "" },
    connector_workspace_path: { type: "string", initial: "" },
    created_at: "timestamp",
    updated_at: "timestamp",
  });
  await db.extend(
    "advanced_chat_chat_group_members",
    {
      id: { type: "string", nullable: false },
      group_id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      agent_id: { type: "string", nullable: false },
      agent_name: { type: "string", nullable: false },
      model_name: "string",
      user_channel_id: "integer",
      connector_device_id: "string",
      session_id: "string",
      run_id: "string",
      status: { type: "string", initial: "idle" },
      work_depth: { type: "integer", initial: 0 },
      created_at: "timestamp",
      updated_at: "timestamp",
    },
    { unique: [["group_id", "agent_id"]] },
  );
  await db.extend("advanced_chat_chat_group_messages", {
    id: { type: "string", nullable: false },
    group_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    sender_type: { type: "string", nullable: false },
    sender_id: "string",
    sender_name: { type: "string", nullable: false },
    content: { type: "string", nullable: false },
    mention_member_ids: { type: "string", initial: "[]" },
    depth: { type: "integer", initial: 0 },
    source_run_id: "string",
    created_at: "timestamp",
  });
  await db.extend(
    "advanced_chat_private_conversations",
    {
      id: { type: "string", nullable: false },
      group_id: { type: "string", nullable: false },
      user_id: { type: "integer", nullable: false },
      member_a_id: { type: "string", nullable: false },
      member_b_id: { type: "string", nullable: false },
      member_a_name: { type: "string", nullable: false },
      member_b_name: { type: "string", nullable: false },
      last_message_at: "timestamp",
      created_at: "timestamp",
      updated_at: "timestamp",
    },
    { unique: [["group_id", "member_a_id", "member_b_id"]] },
  );
  await db.extend("advanced_chat_private_messages", {
    id: { type: "string", nullable: false },
    conversation_id: { type: "string", nullable: false },
    group_id: { type: "string", nullable: false },
    user_id: { type: "integer", nullable: false },
    sender_member_id: { type: "string", nullable: false },
    sender_name: { type: "string", nullable: false },
    recipient_member_id: { type: "string", nullable: false },
    content: { type: "string", nullable: false },
    source_run_id: "string",
    delivered_at: "timestamp",
    created_at: "timestamp",
  });
}
