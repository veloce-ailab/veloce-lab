import { randomUUID } from "node:crypto";
import { Context, Database, Session } from "yumeri";
import "@velocelab/dashboard";
import "@velocelab/advanced-chat";
import type {
  AdvancedChatPackagedSkill,
  AdvancedChatSkillPackage,
  AdvancedChatSkillPackageFile,
} from "@velocelab/advanced-chat";
import "@velocelab/file";
import { ensureTables } from "./tables.js";

declare module "@yumerijs/types" {
  interface Tables {
    advanced_chat_skill_packages: AdvancedChatSkillPackage;
    advanced_chat_packaged_skills: AdvancedChatPackagedSkill;
    advanced_chat_skill_package_files: AdvancedChatSkillPackageFile;
  }
}
import {
  formatCompatibilitySummary,
  isSkillCompatible,
  normalizeAllowedTools,
  normalizeCompatibility,
  parseAllowedToolsJson,
  parseCompatibilityJson,
  parseSkillFrontmatter,
} from "./metadata.js";
import {
  SkillStoreError,
  deletePackageCompletely,
  deleteSkillAndCleanup,
  installSkillPackage,
  listSkillFiles,
  normalizeRelativeSkillPath,
  readSkillFile,
  skillContent,
} from "./store.js";

export const depend = [
  "dashboard",
  "advanced-chat",
  "database",
  "file",
];
export const provide = ["skill"];
const communityAPI = "https://veloce-community.flweb.cn/api/v1";
const maxSkillArchive = 64 << 20;
const communityNotFound = Symbol("community-skill-not-found");

async function fetchCommunitySkill<T>(route: string): Promise<T> {
  const response = await fetch(`${communityAPI}${route}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 404) throw communityNotFound;
  if (!response.ok)
    throw new Error(`community service returned HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxSkillArchive)
    throw new Error("community response is too large");
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  allowedTools?: string[];
  compatibility?: Record<string, unknown>;
}

export interface SkillService {
  list(userId: number): Promise<SkillDefinition[]>;
  register(skill: SkillDefinition): () => void;
}

declare module "yumeri" {
  interface Components {
    skill: SkillService;
  }
}

export async function apply(ctx: Context) {
  ctx.component.dashboard.addEntry({
    dev: new URL("../frontend/index.tsx", import.meta.url).pathname,
    prod: new URL("./frontend/skill.js", import.meta.url).pathname,
    plugin: "skill",
  });
  const skills: SkillDefinition[] = [];
  const db = ctx.component.database as Database;
  await ensureTables(db);
  const files = ctx.component.file;

  const toSkillDefinition = (row: any): SkillDefinition => ({
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    content: skillContent(row),
    enabled: row.enabled !== false,
    allowedTools: parseAllowedToolsJson(row.allowed_tools),
    compatibility: parseCompatibilityJson(row.compatibility),
  });

  const service: SkillService = {
    list: async (userId) =>
      userId
        ? [
            ...skills
              .filter((skill) => skill.enabled)
              .map((skill) => ({
                ...skill,
                allowedTools: normalizeAllowedTools(skill.allowedTools),
                compatibility: normalizeCompatibility(skill.compatibility),
              })),
            ...(
              await db.select("advanced_chat_packaged_skills", {
                user_id: userId,
                enabled: true,
              })
            ).map(toSkillDefinition),
          ]
        : [],
    register(skill) {
      skills.push(skill);
      return () => {
        const index = skills.indexOf(skill);
        if (index >= 0) skills.splice(index, 1);
      };
    },
  };
  ctx.registerComponent("skill", service);

  const resolveScopedSkills = async (
    userId: number,
    skillIds?: string[],
    mode?: string,
  ): Promise<SkillDefinition[]> => {
    const enabled = await service.list(userId);
    const filtered = skillIds?.length
      ? enabled.filter((skill) => skillIds.includes(String(skill.id)))
      : enabled;
    return filtered.filter((skill) =>
      isSkillCompatible(skill.compatibility, { mode }),
    );
  };

  const findScopedSkill = async (
    userId: number,
    skillRef: string,
    skillIds?: string[],
    mode?: string,
  ): Promise<SkillDefinition> => {
    const target = skillRef.trim();
    if (!target) throw new Error("skill_id is required");
    const scoped = await resolveScopedSkills(userId, skillIds, mode);
    const byId = scoped.find((item) => String(item.id) === target);
    if (byId) return byId;
    const byName = scoped.filter(
      (item) => item.name.toLowerCase() === target.toLowerCase(),
    );
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
      throw new Error(`Multiple skills match "${target}"; specify skill_id`);
    }
    throw new Error("Skill not found or not enabled in this session");
  };

  const chat = ctx.component["advanced-chat"];
  chat.registerContextProvider({
    id: "skill",
    provide: async ({ userId, skillIds, mode }) => {
      const selected = await resolveScopedSkills(userId, skillIds, mode);
      if (!selected.length) return undefined;
      const lines = selected.map((skill) => {
        const meta: string[] = [];
        if (skill.allowedTools?.length) {
          meta.push(`Allowed tools: ${skill.allowedTools.join(", ")}`);
        }
        const compat = formatCompatibilitySummary(skill.compatibility);
        if (compat) {
          meta.push(`Compatibility: ${compat}`);
        }
        const metaBlock = meta.length ? `\n  ${meta.join(" | ")}` : "";
        if (skillIds?.length) {
          return `- ${skill.name} (id: \`${skill.id}\`)${metaBlock}\n${String(skill.content ?? "").trim()}`;
        }
        return `- ${skill.name} (id: \`${skill.id}\`): ${skill.description}${metaBlock}`;
      });
      return [
        "Enabled skills:",
        ...lines,
        "Use `skill_list_files` to inspect bundled files inside a skill and `skill_read_file` to read SKILL.md or resource files on demand.",
      ].join("\n");
    },
  });

  chat.registerTool({
    name: "skill_list",
    description: "List the skills available to this session",
    parameters: { type: "object", properties: {} },
    // Scoped the same way as the prompt above. Handing back every enabled skill
    // made the session's selection meaningless: the model could enumerate and
    // then read the skills that were deliberately left out.
    execute: async (_input, context) => {
      const selected = await resolveScopedSkills(
        context.userId,
        context.skillIds,
        context.mode,
      );
      return selected.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        content: skill.content,
        allowed_tools: skill.allowedTools ?? [],
        compatibility: skill.compatibility ?? {},
        enabled: skill.enabled,
      }));
    },
  });

  chat.registerTool({
    name: "skill_list_files",
    description:
      "List the internal files (SKILL.md and bundled resources) of an enabled skill",
    parameters: {
      type: "object",
      properties: {
        skill_id: {
          type: "string",
          description: "The skill id (or unique skill name) from skill_list",
        },
      },
      required: ["skill_id"],
    },
    execute: async (input, context) => {
      const skillRef = String(
        (input as any)?.skill_id ?? (input as any)?.skill ?? "",
      );
      const skill = await findScopedSkill(
        context.userId,
        skillRef,
        context.skillIds,
        context.mode,
      );
      const row: any = await db.selectOne("advanced_chat_packaged_skills", {
        id: skill.id,
        user_id: context.userId,
      });
      if (!row) {
        const bytes = Buffer.byteLength(skill.content ?? "", "utf8");
        return {
          skill_id: skill.id,
          name: skill.name,
          files: bytes
            ? [{ path: "SKILL.md", size: bytes, is_skill_md: true }]
            : [],
        };
      }
      const entries = await listSkillFiles(db, context.userId, row);
      return {
        skill_id: skill.id,
        name: skill.name,
        files: entries.map((entry) => ({
          path: entry.path,
          size: entry.size,
          is_skill_md: entry.skill,
        })),
      };
    },
  });

  chat.registerTool({
    name: "skill_read_file",
    description:
      "Read a file inside an enabled skill package (defaults to SKILL.md when path is omitted)",
    parameters: {
      type: "object",
      properties: {
        skill_id: {
          type: "string",
          description: "The skill id (or unique skill name) from skill_list",
        },
        path: {
          type: "string",
          description:
            "Relative file path within the skill (from skill_list_files). Omit to read SKILL.md.",
        },
        offset: {
          type: "integer",
          description: "Byte offset to start reading from (default 0)",
        },
        limit: {
          type: "integer",
          description:
            "Maximum bytes to return (default 65536, max 262144)",
        },
      },
      required: ["skill_id"],
    },
    execute: async (input, context) => {
      const payload = (input ?? {}) as Record<string, unknown>;
      const skillRef = String(payload.skill_id ?? payload.skill ?? "");
      const skill = await findScopedSkill(
        context.userId,
        skillRef,
        context.skillIds,
        context.mode,
      );
      const row: any = await db.selectOne("advanced_chat_packaged_skills", {
        id: skill.id,
        user_id: context.userId,
      });
      if (!row) {
        const requested =
          typeof payload.path === "string" && payload.path.trim()
            ? normalizeRelativeSkillPath(payload.path)
            : "SKILL.md";
        if (requested !== "SKILL.md") {
          throw new Error("Skill file not found");
        }
        const bytes = Buffer.from(skill.content ?? "", "utf8");
        const offset = Math.max(0, Math.floor(Number(payload.offset) || 0));
        const limit = Math.min(
          256 * 1024,
          Math.max(1, Math.floor(Number(payload.limit) || 64 * 1024)),
        );
        const slice = bytes.subarray(offset, offset + limit);
        return {
          skill_id: skill.id,
          name: skill.name,
          path: "SKILL.md",
          content: slice.toString("utf8"),
          size: bytes.length,
          offset,
          returned_bytes: slice.length,
          truncated: offset + slice.length < bytes.length,
        };
      }
      const result = await readSkillFile({
        db,
        files,
        userId: context.userId,
        row,
        path: typeof payload.path === "string" ? payload.path : undefined,
        offset: payload.offset as number | undefined,
        limit: payload.limit as number | undefined,
      });
      return {
        skill_id: skill.id,
        name: skill.name,
        ...result,
      };
    },
  });

  const user = (s: Session) =>
    (s.properties.user as { id?: number } | undefined)?.id;

  ctx
    .route("/api/user/advanced-chat/community/skills/:id/import")
    .methods("POST")
    .action(async (s, _p, communityId) => {
      const userId = user(s);
      if (userId === undefined) return;
      const id = String(communityId ?? "").trim();
      if (!id || id.length > 120) {
        s.status = 400;
        s.respond({ error: "Invalid community skill id" }, "json");
        return;
      }
      let metadata: { name?: string; source_name?: string };
      let archive: Uint8Array;
      try {
        const encoded = encodeURIComponent(id);
        metadata = await fetchCommunitySkill(`/skills/${encoded}`);
        const response = await fetch(
          `${communityAPI}/skills/${encoded}/archive`,
          {
            signal: AbortSignal.timeout(20_000),
          },
        );
        if (response.status === 404) throw communityNotFound;
        if (!response.ok) throw new Error("community archive unavailable");
        archive = new Uint8Array(await response.arrayBuffer());
        if (!archive.byteLength || archive.byteLength > maxSkillArchive)
          throw new Error("invalid community skill package");
      } catch (error) {
        s.status = error === communityNotFound ? 404 : 502;
        s.respond(
          {
            error:
              error === communityNotFound
                ? "Community skill not found"
                : "Community skill package is temporarily unavailable",
          },
          "json",
        );
        return;
      }
      const rawSourceName = String(
        metadata.source_name ?? metadata.name ?? `${id}.zip`,
      ).trim();
      const sourceName = /\.(zip|tar\.gz|tgz)$/i.test(rawSourceName)
        ? rawSourceName
        : `${rawSourceName}.zip`;
      try {
        const result = await installSkillPackage({
          db,
          files,
          userId,
          archive: Buffer.from(archive),
          sourceName,
          packageName: String(metadata.name ?? id),
          source: "community",
        });
        s.respond(result, "json");
      } catch (error) {
        if (error instanceof SkillStoreError) {
          s.status = error.status;
          s.respond({ error: error.message }, "json");
          return;
        }
        s.status = 500;
        s.respond({ error: "Failed to import community skill" }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/skills")
    .methods("GET")
    .action(async (s) => {
      const id = user(s);
      if (id !== undefined) s.respond(await service.list(id), "json");
    });

  ctx
    .route("/api/user/advanced-chat/skills")
    .methods("POST")
    .action(async (s) => {
      const id = user(s);
      if (id === undefined) return;
      const input = (await s.parseRequestBody()) as any;
      const content = String(input.content ?? "");
      const parsed = parseSkillFrontmatter(content, String(input.name ?? "Skill"));
      const allowedTools =
        input.allowed_tools !== undefined || input.allowedTools !== undefined
          ? normalizeAllowedTools(input.allowed_tools ?? input.allowedTools)
          : parsed.allowedTools;
      const compatibility =
        input.compatibility !== undefined
          ? normalizeCompatibility(input.compatibility)
          : parsed.compatibility;
      const now = new Date().toISOString();
      const row = await db.create("advanced_chat_packaged_skills", {
        id: randomUUID(),
        user_id: id,
        package_id: "",
        name: String(input.name ?? parsed.name ?? "Skill"),
        description: String(input.description ?? parsed.description ?? ""),
        source: "user",
        skill_path: "",
        root_path: "",
        metadata_json: JSON.stringify({ content }),
        allowed_tools: JSON.stringify(allowedTools),
        compatibility: JSON.stringify(compatibility),
        enabled: input.enabled !== false,
        size: Buffer.byteLength(content),
        hash: "",
        created_at: now,
        updated_at: now,
      } as any);
      s.status = 201;
      s.respond(row, "json");
    });

  ctx
    .route("/api/user/advanced-chat/skills/:id")
    .methods("PUT")
    .action(async (s, _p, skillId) => {
      const id = user(s);
      if (id === undefined) return;
      const existing: any = await db.selectOne("advanced_chat_packaged_skills", {
        id: skillId,
        user_id: id,
      });
      if (!existing) {
        s.status = 404;
        s.respond({ error: "Skill not found" }, "json");
        return;
      }
      const input = (await s.parseRequestBody()) as any;
      const content =
        input.content !== undefined
          ? String(input.content)
          : skillContent(existing);
      const parsed = parseSkillFrontmatter(content, String(existing.name ?? "Skill"));
      const allowedTools =
        input.allowed_tools !== undefined || input.allowedTools !== undefined
          ? normalizeAllowedTools(input.allowed_tools ?? input.allowedTools)
          : input.content !== undefined && parsed.allowedTools.length
            ? parsed.allowedTools
            : parseAllowedToolsJson(existing.allowed_tools);
      const compatibility =
        input.compatibility !== undefined
          ? normalizeCompatibility(input.compatibility)
          : input.content !== undefined && Object.keys(parsed.compatibility).length
            ? parsed.compatibility
            : parseCompatibilityJson(existing.compatibility);
      await db.update(
        "advanced_chat_packaged_skills",
        { id: skillId, user_id: id },
        {
          name: String(input.name ?? existing.name),
          description: String(input.description ?? existing.description),
          metadata_json: JSON.stringify({ content }),
          allowed_tools: JSON.stringify(allowedTools),
          compatibility: JSON.stringify(compatibility),
          enabled: input.enabled !== false,
          size: Buffer.byteLength(content),
          updated_at: new Date().toISOString(),
        },
      );
      s.respond(
        await db.selectOne("advanced_chat_packaged_skills", {
          id: skillId,
          user_id: id,
        }),
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/skills/:id/content")
    .methods("GET")
    .action(async (s, _p, skillId) => {
      const id = user(s);
      const row: any =
        id !== undefined
          ? await db.selectOne("advanced_chat_packaged_skills", {
              id: skillId,
              user_id: id,
            })
          : undefined;
      if (!row) {
        s.status = 404;
        s.respond({ error: "Skill not found" }, "json");
        return;
      }
      s.respond(
        { id: row.id, name: row.name, content: skillContent(row) },
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/skills/:id")
    .methods("GET")
    .action(async (s, _p, skillId) => {
      const id = user(s);
      const row: any =
        id !== undefined
          ? await db.selectOne("advanced_chat_packaged_skills", {
              id: skillId,
              user_id: id,
            })
          : undefined;
      if (!row) {
        s.status = 404;
        s.respond({ error: "Skill not found" }, "json");
        return;
      }
      const skillPackage: any = row.package_id
        ? await db.selectOne("advanced_chat_skill_packages", {
            id: row.package_id,
            user_id: id,
          })
        : undefined;
      const filesList = await listSkillFiles(db, id!, row);
      s.respond(
        {
          ...row,
          allowed_tools: parseAllowedToolsJson(row.allowed_tools),
          compatibility: parseCompatibilityJson(row.compatibility),
          package_name: String(skillPackage?.name ?? ""),
          package_source_name: String(skillPackage?.source_name ?? ""),
          files: filesList,
        },
        "json",
      );
    });

  ctx
    .route("/api/user/advanced-chat/skills/:id/files")
    .methods("GET")
    .action(async (s, _p, skillId) => {
      const id = user(s);
      const row: any =
        id !== undefined
          ? await db.selectOne("advanced_chat_packaged_skills", {
              id: skillId,
              user_id: id,
            })
          : undefined;
      const path = String(s.request.query?.path ?? "");
      if (!row || !path) {
        s.status = 404;
        s.respond({ error: "Skill file not found" }, "json");
        return;
      }
      try {
        const result = await readSkillFile({
          db,
          files,
          userId: id!,
          row,
          path,
          limit: 256 * 1024,
        });
        s.respond(
          {
            path: result.path,
            content: result.content,
            size: result.size,
            truncated: result.truncated,
          },
          "json",
        );
      } catch {
        s.status = 404;
        s.respond({ error: "Skill file not found" }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/skills/:id")
    .methods("DELETE")
    .action(async (s, _p, skillId) => {
      const id = user(s);
      if (id !== undefined) {
        const result = await deleteSkillAndCleanup(db, files, id, skillId);
        if (!result.deleted) {
          s.status = 404;
          s.respond({ error: "Skill not found" }, "json");
          return;
        }
        s.respond(
          {
            success: true,
            package_deleted: result.packageDeleted,
            removed_files: result.removedFiles,
          },
          "json",
        );
      }
    });

  ctx
    .route("/api/user/advanced-chat/skill-packages")
    .methods("POST")
    .action(async (s) => {
      const userId = user(s);
      if (userId === undefined) return;
      try {
        const input = (await s.parseRequestBody()) as any;
        const sourceName = String(input?.name ?? "skill.zip").trim();
        const lowerName = sourceName.toLowerCase();
        if (
          !/\.(zip|tar\.gz|tgz)$/.test(lowerName) ||
          /[\\/\0]/.test(sourceName)
        ) {
          s.status = 400;
          s.respond(
            { error: "Skill package must be a zip, tar.gz, or tgz file" },
            "json",
          );
          return;
        }
        const raw = String(input?.data ?? input?.base64 ?? "").trim();
        if (!raw) {
          s.status = 400;
          s.respond({ error: "Skill package data is required" }, "json");
          return;
        }
        const encoded = raw.startsWith("data:")
          ? raw.slice(raw.indexOf(",") + 1)
          : raw;
        if (
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            encoded,
          )
        ) {
          s.status = 400;
          s.respond({ error: "Invalid base64 package data" }, "json");
          return;
        }
        const archive = Buffer.from(encoded, "base64");
        if (!archive.length || archive.length > maxSkillArchive) {
          s.status = 413;
          s.respond({ error: "Skill package is empty or too large" }, "json");
          return;
        }
        const result = await installSkillPackage({
          db,
          files,
          userId,
          archive,
          sourceName,
          packageName: sourceName,
          source: "upload",
        });
        s.status = 201;
        s.respond(result, "json");
      } catch (error) {
        if (error instanceof SkillStoreError) {
          s.status = error.status;
          s.respond({ error: error.message }, "json");
          return;
        }
        s.status = 500;
        s.respond({ error: "Failed to upload skill package" }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/skill-packages")
    .methods("GET")
    .action(async (s) => {
      const id = user(s);
      if (id !== undefined)
        s.respond(
          await Promise.all(
            (
              await db.select("advanced_chat_skill_packages", { user_id: id })
            ).map(async (row: any) => ({
              ...row,
              skills: await db.select("advanced_chat_packaged_skills", {
                package_id: row.id,
                user_id: id,
              }),
            })),
          ),
          "json",
        );
    });

  ctx
    .route("/api/user/advanced-chat/skill-packages/:id")
    .methods("GET")
    .action(async (s, _p, packageId) => {
      const id = user(s);
      const row =
        id !== undefined
          ? await db.selectOne("advanced_chat_skill_packages", {
              id: packageId,
              user_id: id,
            })
          : undefined;
      if (!row) {
        s.status = 404;
        s.respond({ error: "Skill package not found" }, "json");
        return;
      }
      const skills = await db.select("advanced_chat_packaged_skills", {
        package_id: packageId,
        user_id: id,
      });
      s.respond({ ...row, skills }, "json");
    });

  ctx
    .route("/api/user/advanced-chat/skill-packages/:id/archive")
    .methods("GET")
    .action(async (s, _p, packageId) => {
      const id = user(s);
      const row: any =
        id !== undefined
          ? await db.selectOne("advanced_chat_skill_packages", {
              id: packageId,
              user_id: id,
            })
          : undefined;
      if (!row) {
        s.status = 404;
        s.respond({ error: "Skill package not found" }, "json");
        return;
      }
      try {
        const archive = await files.read(String(row.storage_path));
        s.respond(
          {
            id: row.id,
            source_name: row.source_name,
            content: archive.toString("base64"),
          },
          "json",
        );
      } catch {
        s.status = 404;
        s.respond({ error: "Skill package archive not found" }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/skill-packages/:id")
    .methods("DELETE")
    .action(async (s, _p, packageId) => {
      const id = user(s);
      if (id !== undefined) {
        const deleted = await deletePackageCompletely(db, files, id, packageId);
        if (!deleted) {
          s.status = 404;
          s.respond({ error: "Skill package not found" }, "json");
          return;
        }
        s.respond({ success: true }, "json");
      }
    });

  ctx
    .route("/api/user/advanced-chat/workspace-skills/refresh")
    .methods("POST")
    .action(async (s) => {
      const id = user(s);
      if (id !== undefined)
        s.respond(
          {
            success: true,
            refreshed: (
              await db.select("advanced_chat_packaged_skills", { user_id: id })
            ).length,
          },
          "json",
        );
    });
}
