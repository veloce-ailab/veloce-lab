import { randomUUID } from "node:crypto";
import { Context, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/database-core";
import type {
  AdvancedChatChatGroup,
  AdvancedChatChatGroupMember,
  AdvancedChatChatGroupMessage,
  AdvancedChatPrivateConversation,
  AdvancedChatPrivateMessage,
  AdvancedChatService,
} from "@velocelab/advanced-chat";
import { ensureTables } from "./tables.js";

export const depend = ["dashboard", "database", "advanced-chat"];
export const provide = ["chat-groups"];

declare module "@yumerijs/types" {
  interface Tables {
    advanced_chat_chat_groups: AdvancedChatChatGroup;
    advanced_chat_chat_group_members: AdvancedChatChatGroupMember;
    advanced_chat_chat_group_messages: AdvancedChatChatGroupMessage;
    advanced_chat_private_conversations: AdvancedChatPrivateConversation;
    advanced_chat_private_messages: AdvancedChatPrivateMessage;
  }
}

export interface ChatGroupsService {
  getGroupWithMembers(
    userId: number,
    groupId: string,
  ): Promise<{
    group: AdvancedChatChatGroup | undefined;
    members: AdvancedChatChatGroupMember[];
  }>;
}

declare module "yumeri" {
  interface Components {
    "chat-groups": ChatGroupsService;
  }
}

export async function apply(ctx: Context) {
  const db = ctx.component.database;
  await ensureTables(db);

  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-groups.js", import.meta.url).pathname,
    plugin: "chat-groups",
  });

  const service = ctx.component["advanced-chat"] as AdvancedChatService;

  const requireUser = (session: Session): { id: number } | undefined => {
    const current = session.properties.user as { id?: number } | undefined;
    if (current?.id === undefined) {
      session.status = 401;
      session.respond({ error: "Unauthorized" }, "json");
      return undefined;
    }
    return { id: current.id };
  };
  const body = async (session: Session) =>
    (await session.parseRequestBody()) as Record<string, unknown>;

  const groupFor = async (uid: number, id: string) =>
    db.selectOne("advanced_chat_chat_groups", { id, user_id: uid });

  const hydrateGroup = async (uid: number, id: string) => {
    const group = await groupFor(uid, id);
    if (!group) return undefined;
    const [members, messages] = await Promise.all([
      db.select("advanced_chat_chat_group_members", {
        group_id: id,
        user_id: uid,
      }),
      db.select("advanced_chat_chat_group_messages", {
        group_id: id,
        user_id: uid,
      }),
    ]);
    return {
      ...group,
      members,
      messages: messages
        .sort((a: any, b: any) =>
          String(a.created_at).localeCompare(String(b.created_at)),
        )
        .slice(-200),
    };
  };

  ctx.registerComponent("chat-groups", {
    async getGroupWithMembers(userId: number, groupId: string) {
      if (!groupId) return { group: undefined, members: [] };
      const [group, members] = await Promise.all([
        db.selectOne("advanced_chat_chat_groups", {
          id: groupId,
          user_id: userId,
        }),
        db.select("advanced_chat_chat_group_members", {
          group_id: groupId,
          user_id: userId,
        }),
      ]);
      return { group, members };
    },
  });

  ctx
    .route("/api/user/advanced-chat/chat-groups")
    .methods("GET")
    .action(async (s) => {
      const u = requireUser(s);
      if (!u) return;
      const groups = await db.select("advanced_chat_chat_groups", {
        user_id: u.id,
      });
      s.respond(
        await Promise.all(groups.map((g) => hydrateGroup(u.id, String(g.id)))),
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups")
    .methods("POST")
    .action(async (s) => {
      const u = requireUser(s);
      if (!u) return;
      const input = await body(s);
      const now = new Date().toISOString();
      const id = randomUUID();
      const group = await db.create("advanced_chat_chat_groups", {
        id,
        user_id: u.id,
        name: String(input.name ?? "")
          .trim()
          .slice(0, 120),
        description: String(input.description ?? "").slice(0, 2000),
        connector_device_id: String(input.connector_device_id ?? ""),
        connector_workspace_path: String(input.connector_workspace_path ?? ""),
        created_at: now,
        updated_at: now,
      });
      const ids = Array.isArray(input.agent_ids)
        ? input.agent_ids.map(String)
        : [];
      for (const agentId of ids) {
        const agent = await db.selectOne("advanced_chat_agents", {
          stable_id: agentId,
          user_id: u.id,
        });
        if (!agent) continue;
        await db.create("advanced_chat_chat_group_members", {
          id: randomUUID(),
          group_id: id,
          user_id: u.id,
          agent_id: agentId,
          agent_name: agent.name,
          model_name: agent.default_model,
          user_channel_id: agent.user_channel_id || null,
          connector_device_id: String(input.connector_device_id ?? ""),
          session_id: "",
          run_id: "",
          status: "idle",
          work_depth: 0,
          created_at: now,
          updated_at: now,
        });
      }
      s.status = 201;
      s.respond(await hydrateGroup(u.id, String(group.id)), "json");
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups/:id")
    .methods("GET")
    .action(async (s, _p, id) => {
      const u = requireUser(s);
      if (!u) return;
      const value = await hydrateGroup(u.id, id);
      if (!value) {
        s.status = 404;
        s.respond({ error: "Chat group not found" }, "json");
      } else s.respond(value, "json");
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups/:id")
    .methods("PUT")
    .action(async (s, _p, id) => {
      const u = requireUser(s);
      if (!u) return;
      if (!(await groupFor(u.id, id))) {
        s.status = 404;
        s.respond({ error: "Chat group not found" }, "json");
        return;
      }
      const input = await body(s);
      const now = new Date().toISOString();
      await db.update(
        "advanced_chat_chat_groups",
        { id, user_id: u.id },
        {
          name: String(input.name ?? "")
            .trim()
            .slice(0, 120),
          description: String(input.description ?? "").slice(0, 2000),
          connector_device_id: String(input.connector_device_id ?? ""),
          connector_workspace_path: String(
            input.connector_workspace_path ?? "",
          ),
          updated_at: now,
        },
      );
      if (Array.isArray(input.agent_ids)) {
        await db.remove("advanced_chat_chat_group_members", {
          group_id: id,
          user_id: u.id,
        });
        for (const agentId of input.agent_ids.map(String)) {
          const agent = await db.selectOne("advanced_chat_agents", {
            stable_id: agentId,
            user_id: u.id,
          });
          if (agent)
            await db.create("advanced_chat_chat_group_members", {
              id: randomUUID(),
              group_id: id,
              user_id: u.id,
              agent_id: agentId,
              agent_name: agent.name,
              model_name: agent.default_model,
              user_channel_id: agent.user_channel_id || null,
              connector_device_id: String(input.connector_device_id ?? ""),
              session_id: "",
              run_id: "",
              status: "idle",
              work_depth: 0,
              created_at: now,
              updated_at: now,
            });
        }
      }
      s.respond(await hydrateGroup(u.id, id), "json");
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups/:id")
    .methods("DELETE")
    .action(async (s, _p, id) => {
      const u = requireUser(s);
      if (!u) return;
      if (!(await groupFor(u.id, id))) {
        s.status = 404;
        s.respond({ error: "Chat group not found" }, "json");
        return;
      }
      await db.remove("advanced_chat_chat_group_messages", {
        group_id: id,
        user_id: u.id,
      });
      await db.remove("advanced_chat_chat_group_members", {
        group_id: id,
        user_id: u.id,
      });
      await db.remove("advanced_chat_private_messages", {
        group_id: id,
        user_id: u.id,
      });
      await db.remove("advanced_chat_private_conversations", {
        group_id: id,
        user_id: u.id,
      });
      await db.remove("advanced_chat_chat_groups", { id, user_id: u.id });
      s.respond({ success: true }, "json");
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups/:id/messages")
    .methods("POST")
    .action(async (s, _p, id) => {
      const u = requireUser(s);
      if (!u) return;
      if (!(await groupFor(u.id, id))) {
        s.status = 404;
        s.respond({ error: "Chat group not found" }, "json");
        return;
      }
      const input = await body(s);
      const message = await db.create("advanced_chat_chat_group_messages", {
        id: randomUUID(),
        group_id: id,
        user_id: u.id,
        sender_type: "user",
        sender_id: String(u.id),
        sender_name: "User",
        content: String(input.content ?? "").slice(0, 10000),
        mention_member_ids: JSON.stringify(
          Array.isArray(input.mention_member_ids)
            ? input.mention_member_ids
            : [],
        ),
        depth: 0,
        source_run_id: "",
        created_at: new Date().toISOString(),
      });
      s.status = 201;
      s.respond(message, "json");
      void (async () => {
        const members: any[] = await db.select(
          "advanced_chat_chat_group_members",
          { group_id: id, user_id: u.id },
        );
        const mentions = Array.isArray(input.mention_member_ids)
          ? input.mention_member_ids.map(String)
          : [];
        for (const member of members) {
          if (mentions.length && !mentions.includes(String(member.id)))
            continue;
          await db.update(
            "advanced_chat_chat_group_members",
            { id: member.id, user_id: u.id },
            { status: "working", updated_at: new Date().toISOString() },
          );
          try {
            const result = await service.complete(u.id, {
              model: String(member.model_name ?? ""),
              messages: [
                {
                  role: "user",
                  content: `You are ${member.agent_name}. Respond to this group message concisely: ${message.content}`,
                },
              ],
              userChannelId: Number(member.user_channel_id ?? 0) || undefined,
              stream: false,
            });
            await db.create("advanced_chat_chat_group_messages", {
              id: randomUUID(),
              group_id: id,
              user_id: u.id,
              sender_type: "agent",
              sender_id: String(member.id),
              sender_name: String(member.agent_name),
              content: result.message.content,
              mention_member_ids: "[]",
              depth: 1,
              source_run_id: result.runId,
              created_at: new Date().toISOString(),
            } as any);
            await db.update(
              "advanced_chat_chat_group_members",
              { id: member.id, user_id: u.id },
              {
                status: "idle",
                run_id: result.runId,
                updated_at: new Date().toISOString(),
              },
            );
          } catch {
            await db.update(
              "advanced_chat_chat_group_members",
              { id: member.id, user_id: u.id },
              { status: "error", updated_at: new Date().toISOString() },
            );
          }
        }
      })();
    });

  ctx
    .route("/api/user/advanced-chat/chat-groups/:id/private-conversations")
    .methods("GET")
    .action(async (s, _p, id) => {
      const u = requireUser(s);
      if (!u) return;
      if (!(await groupFor(u.id, id))) {
        s.status = 404;
        s.respond({ error: "Chat group not found" }, "json");
        return;
      }
      s.respond(
        await db.select("advanced_chat_private_conversations", {
          group_id: id,
          user_id: u.id,
        }),
        "json",
      );
    });

  ctx
    .route(
      "/api/user/advanced-chat/chat-groups/:id/private-conversations/:conversation_id",
    )
    .methods("GET")
    .action(async (s, _p, id, conversationId) => {
      const u = requireUser(s);
      if (!u) return;
      const conversation = await db.selectOne(
        "advanced_chat_private_conversations",
        { id: conversationId, group_id: id, user_id: u.id },
      );
      if (!conversation) {
        s.status = 404;
        s.respond({ error: "Conversation not found" }, "json");
        return;
      }
      const messages = await db.select("advanced_chat_private_messages", {
        conversation_id: conversationId,
        user_id: u.id,
      });
      s.respond({ ...conversation, messages }, "json");
    });

  ctx
    .route(
      "/api/user/advanced-chat/chat-groups/:id/private-conversations/:conversation_id/messages",
    )
    .methods("POST")
    .action(async (s, _p, groupId, conversationId) => {
      const u = requireUser(s);
      if (!u) return;
      const conversation: any = await db.selectOne(
        "advanced_chat_private_conversations",
        { id: conversationId, group_id: groupId, user_id: u.id },
      );
      if (!conversation) {
        s.status = 404;
        s.respond({ error: "Conversation not found" }, "json");
        return;
      }
      const input = await body(s);
      const row = await db.create("advanced_chat_private_messages", {
        id: randomUUID(),
        conversation_id: conversationId,
        group_id: groupId,
        user_id: u.id,
        sender_member_id: conversation.member_a_id,
        sender_name: conversation.member_a_name,
        recipient_member_id: conversation.member_b_id,
        content: String(input.content ?? "").slice(0, 10000),
        source_run_id: "",
        delivered_at: null,
        created_at: new Date().toISOString(),
      } as any);
      await db.update(
        "advanced_chat_private_conversations",
        { id: conversationId, user_id: u.id },
        {
          last_message_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      );
      s.status = 201;
      s.respond(row, "json");
    });

  ctx
    .route(
      "/api/user/advanced-chat/chat-groups/:id/members/:member_id/activity",
    )
    .methods("GET")
    .action(async (s, _p, id, memberId) => {
      const u = requireUser(s);
      if (!u) return;
      const member = await db.selectOne("advanced_chat_chat_group_members", {
        id: memberId,
        group_id: id,
        user_id: u.id,
      });
      if (!member) {
        s.status = 404;
        s.respond({ error: "Member not found" }, "json");
        return;
      }
      const events = member.run_id
        ? await db.select("advanced_chat_run_events", {
            run_id: member.run_id,
            user_id: u.id,
          })
        : [];
      s.respond({ member, events }, "json");
    });
}
