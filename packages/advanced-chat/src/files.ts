import { createHash, randomUUID } from "node:crypto";
import type { Database } from "yumeri";
import { FileService } from "@velocelab/file";

export const maxFileBytes = 32 << 20;
const textExtensions = /\.(md|txt|json|csv|xml|yaml|yml|log|ini|toml)$/i;
const attachmentPattern = /file_id=(acf-[A-Za-z0-9_-]+)/g;

export async function attachImageFiles(
  userId: number,
  messages: Array<{ role: string; content: string; [key: string]: unknown }>,
  db: Database,
  files: FileService,
) {
  for (const message of messages) {
    if (message.role !== "user" || !message.content) continue;
    const ids = [...message.content.matchAll(attachmentPattern)].map(
      (match) => match[1],
    );
    if (!ids.length) continue;
    const parts: Array<Record<string, unknown>> = [
      { type: "text", text: message.content },
    ];
    for (const id of [...new Set(ids)]) {
      const row: any = await db.selectOne("advanced_chat_files", {
        id,
        user_id: userId,
      });
      if (
        !row ||
        !String(row.mime_type ?? "")
          .toLowerCase()
          .startsWith("image/") ||
        Number(row.size) > 20 * 1024 * 1024
      )
        continue;
      try {
        const data = await files.read(String(row.storage_path));
        parts.push({
          type: "image_url",
          image_url: {
            url: `data:${row.mime_type};base64,${data.toString("base64")}`,
          },
        });
      } catch {
        // Ignore missing attachments and preserve the text message.
      }
    }
    if (parts.length > 1) (message as any).content = parts;
  }
  return messages;
}

/** Whether a file's content can be read and edited as text. */
export function isTextFile(name: string, mime: string) {
  return mime.startsWith("text/") || textExtensions.test(name);
}

/** The library's own view of a stored file, as every file route returns it. */
export function fileResponse(row: any) {
  return {
    id: row.id,
    name: row.name,
    type: row.mime_type,
    size: row.size,
    source: row.source,
    text_available: Boolean(row.text_available),
    download_url: `/api/user/advanced-chat/files/${encodeURIComponent(String(row.id))}/download`,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface StoreChatFileInput {
  name: string;
  mimeType: string;
  data: Buffer;
  source?: string;
  sourceKey?: string;
}

/**
 * Put bytes in the user's file library: the file itself under the storage root,
 * and the row the library lists. Uploads and generated images both go through
 * here, so a generated picture is an ordinary library file afterwards.
 */
export async function storeChatFile(
  db: Database,
  files: FileService,
  userId: number,
  input: StoreChatFileInput,
) {
  const fileId = `acf-${randomUUID()}`;
  const name =
    String(input.name || "file")
      .replace(/[\\/\0]/g, "_")
      .slice(0, 200) || "file";
  const mime = String(input.mimeType || "application/octet-stream")
    .split(";", 1)[0]
    .toLowerCase();
  const storage = `advanced-chat/files/${userId}/${fileId}/${name}`;
  await files.write(storage, input.data);
  // The extracted text is what chat attachments and the knowledge index read;
  // binaries keep it empty rather than storing megabytes of mojibake.
  const text = isTextFile(name, mime) && input.data.toString("utf8").length <= 100000
    ? input.data.toString("utf8")
    : "";
  const now = new Date().toISOString();
  const row = await db.create("advanced_chat_files", {
    id: fileId,
    user_id: userId,
    name,
    mime_type: mime,
    size: input.data.length,
    storage_path: storage,
    text_extract: text,
    hash: createHash("sha256").update(input.data).digest("hex"),
    source: String(input.source ?? "upload"),
    source_key: String(input.sourceKey ?? `${userId}:${fileId}`),
    text_available: Boolean(text),
    created_at: now,
    updated_at: now,
  } as any);
  return row as any;
}
