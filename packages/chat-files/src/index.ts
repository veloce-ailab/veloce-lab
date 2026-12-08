import { createHash } from "node:crypto";
import { Context, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/sidebar";
import "@velocelab/database-core";
import type { FileService } from "@velocelab/file";
import {
  fileResponse,
  isTextFile,
  maxFileBytes,
  storeChatFile,
} from "@velocelab/advanced-chat";

export const depend = ["dashboard", "sidebar", "advanced-chat", "database", "file"];
export const provide = ["chat-files"];

export function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/chat-files.js", import.meta.url).pathname,
    plugin: "chat-files",
  });

  const db = ctx.component.database;
  const files = ctx.component.file as FileService;
  const user = (session: Session) =>
    (session.properties.user as { id?: number } | undefined)?.id;
  const requireUser = (session: Session): number | undefined => {
    const id = user(session);
    if (id === undefined) {
      session.status = 401;
      session.respond({ error: "Unauthorized" }, "json");
      return undefined;
    }
    return id;
  };
  const response = fileResponse;

  ctx
    .route("/api/user/advanced-chat/files")
    .methods("GET")
    .action(async (session) => {
      const id = requireUser(session);
      if (id === undefined) return;
      session.respond(
        {
          files: (
            await db.select("advanced_chat_files", { user_id: id })
          ).map(response),
        },
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/files")
    .methods("POST")
    .action(async (session) => {
      const id = requireUser(session);
      if (id === undefined) return;
      const input = (await session.parseRequestBody()) as any;
      const raw = String(input.data ?? input.base64 ?? "").trim();
      if (!raw) {
        session.status = 400;
        session.respond({ error: "File data is required" }, "json");
        return;
      }
      const data = raw.startsWith("data:")
        ? Buffer.from(raw.slice(raw.indexOf(",") + 1), "base64")
        : Buffer.from(raw, "base64");
      if (!data.length || data.length > maxFileBytes) {
        session.status = 413;
        session.respond({ error: "File is empty or too large" }, "json");
        return;
      }
      const row = await storeChatFile(db, files, id, {
        name: String(input.name ?? "file"),
        mimeType: String(input.mime_type ?? input.type ?? "application/octet-stream"),
        data,
        source: String(input.source ?? "upload"),
        sourceKey: input.source_key,
      });
      const text = String(row.text_extract ?? "");
      session.status = 201;
      session.respond(
        {
          file: response(row),
          content: { id: row.id, text, binary: !text, truncated: false },
        },
        "json",
      );
    });

  const load = async (session: Session, fileId: string) => {
    const id = requireUser(session);
    if (id === undefined) return undefined;
    const row = await db.selectOne("advanced_chat_files", { id: fileId, user_id: id });
    if (!row) {
      session.status = 404;
      session.respond({ error: "File not found" }, "json");
      return undefined;
    }
    return row as any;
  };

  ctx
    .route("/api/user/advanced-chat/files/:id/content")
    .methods("GET")
    .action(async (session, params: URLSearchParams, fileId) => {
      const row = await load(session, fileId);
      if (!row) return;
      const text = String(row.text_extract ?? "");
      const requested = Number(params.get("max") ?? 0);
      const limit = Math.min(100000, requested > 0 ? requested : 20000);
      session.respond(
        {
          id: row.id,
          text: text.slice(0, limit),
          binary: !text,
          truncated: text.length > limit,
          editable: Boolean(text) && text.length <= limit && row.source !== "knowledge_document",
        },
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/files/:id/download")
    .methods("GET")
    .action(async (session, _params, fileId) => {
      const row = await load(session, fileId);
      if (!row) return;
      try {
        const data = await files.read(String(row.storage_path));
        session.head["Content-Type"] = row.mime_type || "application/octet-stream";
        session.respond(data, "buffer");
      } catch {
        session.status = 500;
        session.respond({ error: "Failed to read file" }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/files/:id/content")
    .methods("PUT")
    .action(async (session, _params, fileId) => {
      const row = await load(session, fileId);
      if (!row) return;
      if (row.source === "knowledge_document") {
        session.status = 400;
        session.respond(
          { error: "Knowledge base documents are edited in their knowledge base" },
          "json",
        );
        return;
      }
      if (!isTextFile(String(row.name ?? ""), String(row.mime_type ?? ""))) {
        session.status = 400;
        session.respond({ error: "Only text files can be edited" }, "json");
        return;
      }
      const input = (await session.parseRequestBody()) as any;
      if (typeof input.text !== "string") {
        session.status = 400;
        session.respond({ error: "Text is required" }, "json");
        return;
      }
      const data = Buffer.from(input.text, "utf8");
      if (data.length > maxFileBytes) {
        session.status = 413;
        session.respond({ error: "File is too large" }, "json");
        return;
      }
      await files.write(String(row.storage_path), data);
      const now = new Date().toISOString();
      const text = input.text.slice(0, 100000);
      await db.update(
        "advanced_chat_files",
        { id: row.id, user_id: user(session) },
        {
          size: data.length,
          text_extract: text,
          text_available: true,
          hash: createHash("sha256").update(data).digest("hex"),
          updated_at: now,
        },
      );
      session.respond(
        {
          file: fileResponse({ ...row, size: data.length, text_available: true, updated_at: now }),
          content: { id: row.id, text, binary: false, truncated: input.text.length > text.length },
        },
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/files/:id")
    .methods("DELETE")
    .action(async (session, _params, fileId) => {
      const row = await load(session, fileId);
      if (!row) return;
      if (row.source === "knowledge_document") {
        session.status = 400;
        session.respond(
          {
            error:
              "Knowledge base documents must be deleted from their knowledge base",
          },
          "json",
        );
        return;
      }
      await files.remove(String(row.storage_path)).catch(() => undefined);
      await db.remove("advanced_chat_files", {
        id: row.id,
        user_id: user(session),
      });
      session.respond({ message: "File deleted" }, "json");
    });
}
