import { createHash, randomUUID } from "node:crypto";
import type { Database } from "yumeri";
import type { FileService } from "@velocelab/file";
import { parseSkillArchive } from "./archive.js";
import { parseSkillFrontmatter } from "./metadata.js";

export interface SkillFileEntry {
  path: string;
  size: number;
  skill: boolean;
}

export interface ReadSkillFileResult {
  path: string;
  content: string;
  size: number;
  offset: number;
  returned_bytes: number;
  truncated: boolean;
}

export class SkillStoreError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function skillContent(row: any): string {
  try {
    const metadata = JSON.parse(String(row.metadata_json ?? "{}"));
    return String(metadata.content ?? "");
  } catch {
    return String(row.metadata_json ?? "");
  }
}

export function skillRoot(skillPath: string): string {
  return skillPath.includes("/") ? skillPath.slice(0, skillPath.lastIndexOf("/")) : "";
}

export function normalizeRelativeSkillPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.startsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    throw new SkillStoreError(400, "Invalid skill file path");
  }
  const parts = trimmed.split("/").filter((part) => part && part !== ".");
  if (!parts.length) {
    throw new SkillStoreError(400, "Invalid skill file path");
  }
  return parts.join("/");
}

export async function installSkillPackage(options: {
  db: Database;
  files: FileService;
  userId: number;
  archive: Buffer;
  sourceName: string;
  packageName?: string;
  source: "upload" | "community";
}): Promise<{ package: any; skills: any[] }> {
  const { db, files, userId, archive, sourceName, source } = options;
  let extracted: ReturnType<typeof parseSkillArchive>;
  try {
    extracted = parseSkillArchive(archive, sourceName);
  } catch (error) {
    throw new SkillStoreError(
      400,
      error instanceof Error ? error.message : "Invalid skill package",
    );
  }
  const skillFiles = extracted.filter((file) =>
    file.path.toLowerCase().endsWith("skill.md"),
  );
  const packageId = randomUUID();
  const storagePath = `skills/${userId}/packages/${packageId}.archive`;
  const now = new Date().toISOString();
  await files.write(storagePath, archive);
  const writtenFiles: string[] = [];
  try {
    for (const file of extracted) {
      const filePath = `skills/${userId}/files/${packageId}/${file.path}`;
      await files.write(filePath, file.data);
      writtenFiles.push(filePath);
    }
    const packageRow = await db.create("advanced_chat_skill_packages", {
      id: packageId,
      user_id: userId,
      name: String(options.packageName || sourceName),
      source_name: sourceName,
      storage_path: storagePath,
      size: archive.byteLength,
      file_count: extracted.length,
      hash: createHash("sha256").update(archive).digest("hex"),
      status: "stored",
      error_text: "",
      created_at: now,
      updated_at: now,
    } as any);
    for (const file of extracted) {
      await db.create("advanced_chat_skill_package_files", {
        id: randomUUID(),
        package_id: packageId,
        user_id: userId,
        path: file.path,
        size: file.data.byteLength,
        hash: createHash("sha256").update(file.data).digest("hex"),
      } as any);
    }
    const createdSkills = [];
    for (const skillFile of skillFiles) {
      const content = skillFile.data.toString("utf8");
      const rootPath = skillRoot(skillFile.path);
      const fallbackName =
        rootPath.split("/").filter(Boolean).at(-1) ||
        sourceName.replace(/\.(tar\.gz|tgz|zip)$/i, "");
      const metadata = parseSkillFrontmatter(content, fallbackName);
      createdSkills.push(
        await db.create("advanced_chat_packaged_skills", {
          id: randomUUID(),
          user_id: userId,
          package_id: packageId,
          name: metadata.name,
          description: metadata.description,
          source,
          skill_path: skillFile.path,
          root_path: rootPath,
          metadata_json: JSON.stringify({ content }),
          allowed_tools: JSON.stringify(metadata.allowedTools),
          compatibility: JSON.stringify(metadata.compatibility),
          enabled: true,
          size: skillFile.data.byteLength,
          hash: createHash("sha256").update(skillFile.data).digest("hex"),
          created_at: now,
          updated_at: now,
        } as any),
      );
    }
    return { package: packageRow, skills: createdSkills };
  } catch (error) {
    for (const filePath of writtenFiles) {
      await files.remove(filePath).catch(() => undefined);
    }
    await files.remove(storagePath).catch(() => undefined);
    await db
      .remove("advanced_chat_packaged_skills", {
        package_id: packageId,
        user_id: userId,
      })
      .catch(() => undefined);
    await db
      .remove("advanced_chat_skill_package_files", {
        package_id: packageId,
        user_id: userId,
      })
      .catch(() => undefined);
    await db
      .remove("advanced_chat_skill_packages", {
        id: packageId,
        user_id: userId,
      })
      .catch(() => undefined);
    if (error instanceof SkillStoreError) throw error;
    throw new SkillStoreError(500, "Failed to save skill package");
  }
}

export async function listSkillFiles(
  db: Database,
  userId: number,
  row: any,
): Promise<SkillFileEntry[]> {
  const rootPath = String(row.root_path ?? "");
  const packageFiles = row.package_id
    ? await db.select("advanced_chat_skill_package_files", {
        package_id: row.package_id,
        user_id: userId,
      })
    : [];
  const filesList: SkillFileEntry[] = packageFiles
    .filter((file: any) =>
      rootPath ? String(file.path).startsWith(`${rootPath}/`) : true,
    )
    .map((file: any) => {
      const relativePath = rootPath
        ? String(file.path).slice(rootPath.length + 1)
        : String(file.path);
      return {
        path: relativePath,
        size: Number(file.size) || 0,
        skill: String(file.path) === String(row.skill_path),
      };
    });
  if (filesList.length) return filesList;
  const content = skillContent(row);
  if (!content) return [];
  return [
    {
      path: String(row.skill_path || "SKILL.md"),
      size: Buffer.byteLength(content),
      skill: true,
    },
  ];
}

export async function readSkillFile(options: {
  db: Database;
  files: FileService;
  userId: number;
  row: any;
  path?: string;
  offset?: number;
  limit?: number;
}): Promise<ReadSkillFileResult> {
  const { db, files, userId, row } = options;
  const rootPath = String(row.root_path ?? "");
  const defaultRelativePath = row.skill_path
    ? rootPath && String(row.skill_path).startsWith(`${rootPath}/`)
      ? String(row.skill_path).slice(rootPath.length + 1)
      : String(row.skill_path)
    : "SKILL.md";
  const relativePath = normalizeRelativeSkillPath(
    options.path && options.path.trim() ? options.path : defaultRelativePath,
  );

  const maxLimit = 256 * 1024;
  const defaultLimit = 64 * 1024;
  const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
  const limit = Math.min(
    maxLimit,
    Math.max(1, Math.floor(Number(options.limit) || defaultLimit)),
  );

  const packageRow: any = row.package_id
    ? await db.selectOne("advanced_chat_skill_packages", {
        id: row.package_id,
        user_id: userId,
      })
    : undefined;

  let bytes: Buffer;
  if (packageRow?.storage_path && row.package_id) {
    const archivePath = [rootPath, relativePath].filter(Boolean).join("/");
    const allowed = await db.selectOne("advanced_chat_skill_package_files", {
      package_id: row.package_id,
      user_id: userId,
      path: archivePath,
    });
    if (!allowed) {
      throw new SkillStoreError(404, "Skill file not found");
    }
    const storagePath = `skills/${userId}/files/${row.package_id}/${archivePath}`;
    try {
      bytes = await files.read(storagePath);
    } catch {
      throw new SkillStoreError(404, "Skill file not found");
    }
  } else {
    if (relativePath !== defaultRelativePath) {
      throw new SkillStoreError(404, "Skill file not found");
    }
    bytes = Buffer.from(skillContent(row), "utf8");
  }

  const slice = bytes.subarray(offset, offset + limit);
  return {
    path: relativePath,
    content: slice.toString("utf8"),
    size: bytes.length,
    offset,
    returned_bytes: slice.length,
    truncated: offset + slice.length < bytes.length,
  };
}

export async function deletePackageCompletely(
  db: Database,
  files: FileService,
  userId: number,
  packageId: string,
): Promise<boolean> {
  const row: any = await db.selectOne("advanced_chat_skill_packages", {
    id: packageId,
    user_id: userId,
  });
  if (!row) return false;
  if (row.storage_path) {
    await files.remove(String(row.storage_path)).catch(() => undefined);
  }
  const packageFiles = await db.select("advanced_chat_skill_package_files", {
    package_id: packageId,
    user_id: userId,
  });
  for (const file of packageFiles) {
    await files
      .remove(`skills/${userId}/files/${packageId}/${file.path}`)
      .catch(() => undefined);
  }
  await db.remove("advanced_chat_skill_package_files", {
    package_id: packageId,
    user_id: userId,
  });
  await db.remove("advanced_chat_packaged_skills", {
    package_id: packageId,
    user_id: userId,
  });
  await db.remove("advanced_chat_skill_packages", {
    id: packageId,
    user_id: userId,
  });
  return true;
}

function isOwnedBySkill(filePath: string, rootPath: string, skillPath: string): boolean {
  if (rootPath) {
    return filePath === rootPath || filePath.startsWith(`${rootPath}/`);
  }
  return filePath === skillPath;
}

export async function deleteSkillAndCleanup(
  db: Database,
  files: FileService,
  userId: number,
  skillId: string,
): Promise<{ deleted: boolean; packageDeleted: boolean; removedFiles: number }> {
  const row: any = await db.selectOne("advanced_chat_packaged_skills", {
    id: skillId,
    user_id: userId,
  });
  if (!row) {
    return { deleted: false, packageDeleted: false, removedFiles: 0 };
  }
  await db.remove("advanced_chat_packaged_skills", {
    id: skillId,
    user_id: userId,
  });

  const packageId = String(row.package_id ?? "");
  if (!packageId) {
    return { deleted: true, packageDeleted: false, removedFiles: 0 };
  }

  const remainingSkills = await db.select("advanced_chat_packaged_skills", {
    package_id: packageId,
    user_id: userId,
  });
  if (!remainingSkills.length) {
    const packageFiles = await db.select("advanced_chat_skill_package_files", {
      package_id: packageId,
      user_id: userId,
    });
    const packageDeleted = await deletePackageCompletely(
      db,
      files,
      userId,
      packageId,
    );
    return {
      deleted: true,
      packageDeleted,
      removedFiles: packageFiles.length,
    };
  }

  const rootPath = String(row.root_path ?? "");
  const skillPath = String(row.skill_path ?? "");
  const packageFiles = await db.select("advanced_chat_skill_package_files", {
    package_id: packageId,
    user_id: userId,
  });
  let removedFiles = 0;
  for (const file of packageFiles as any[]) {
    const filePath = String(file.path);
    if (!isOwnedBySkill(filePath, rootPath, skillPath)) continue;
    const claimedByOther = (remainingSkills as any[]).some((other) =>
      isOwnedBySkill(
        filePath,
        String(other.root_path ?? ""),
        String(other.skill_path ?? ""),
      ),
    );
    if (claimedByOther) continue;
    await files
      .remove(`skills/${userId}/files/${packageId}/${filePath}`)
      .catch(() => undefined);
    await db.remove("advanced_chat_skill_package_files", {
      id: file.id,
      package_id: packageId,
      user_id: userId,
    });
    removedFiles += 1;
  }
  if (removedFiles > 0) {
    await db.update(
      "advanced_chat_skill_packages",
      { id: packageId, user_id: userId },
      {
        file_count: Math.max(0, packageFiles.length - removedFiles),
        updated_at: new Date().toISOString(),
      },
    );
  }
  return { deleted: true, packageDeleted: false, removedFiles };
}
