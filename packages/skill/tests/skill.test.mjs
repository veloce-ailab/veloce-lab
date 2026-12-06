import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { test } from "node:test";
import {
  formatCompatibilitySummary,
  isSkillCompatible,
  parseSkillFrontmatter,
} from "../dist/metadata.js";
import {
  deletePackageCompletely,
  deleteSkillAndCleanup,
  installSkillPackage,
  listSkillFiles,
  readSkillFile,
} from "../dist/store.js";

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const fileName = Buffer.from(name);
    const data = Buffer.from(value);
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(fileName.length, 26);
    local.push(header, fileName, compressed);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(fileName.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, fileName);
    offset += header.length + fileName.length + compressed.length;
  }
  const directoryBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
}

function createMemoryEnv() {
  const tables = new Map();
  const tableFor = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const matches = (row, query = {}) =>
    Object.entries(query).every(([key, value]) => row[key] === value);

  const db = {
    async create(table, row) {
      const copy = { ...row };
      tableFor(table).push(copy);
      return copy;
    },
    async select(table, query) {
      return tableFor(table).filter((row) => matches(row, query));
    },
    async selectOne(table, query) {
      return tableFor(table).find((row) => matches(row, query));
    },
    async update(table, query, patch) {
      for (const row of tableFor(table)) {
        if (matches(row, query)) Object.assign(row, patch);
      }
    },
    async remove(table, query) {
      const rows = tableFor(table);
      const kept = rows.filter((row) => !matches(row, query));
      tables.set(table, kept);
    },
  };

  const fileMap = new Map();
  const files = {
    root: "/memory",
    async write(name, data) {
      fileMap.set(name, Buffer.from(data));
    },
    async read(name) {
      if (!fileMap.has(name)) throw new Error(`ENOENT: ${name}`);
      return fileMap.get(name);
    },
    async remove(name) {
      fileMap.delete(name);
    },
    async exists(name) {
      return fileMap.has(name);
    },
  };

  return { db, files, fileMap, tables };
}

test("parseSkillFrontmatter parses allowed-tools and compatibility variants", () => {
  const md = [
    "---",
    "name: Git Helper",
    "description: Automates git tasks",
    "allowed-tools: Bash(git:*) read_file, write_file",
    "compatibility:",
    "  modes:",
    "    - agent",
    "    - studio",
    "  summary: Requires git 2.x",
    "---",
    "# Instructions",
    "Use carefully.",
  ].join("\n");

  const parsed = parseSkillFrontmatter(md, "fallback");
  assert.equal(parsed.name, "Git Helper");
  assert.equal(parsed.description, "Automates git tasks");
  assert.deepEqual(parsed.allowedTools, ["Bash(git:*)", "read_file", "write_file"]);
  assert.deepEqual(parsed.compatibility, {
    modes: ["agent", "studio"],
    summary: "Requires git 2.x",
  });
  assert.equal(isSkillCompatible(parsed.compatibility, { mode: "agent" }), true);
  assert.equal(isSkillCompatible(parsed.compatibility, { mode: "chat" }), false);

  const plainCompat = parseSkillFrontmatter(
    "---\nname: Simple\ncompatibility: Needs python 3.11+\n---\nBody",
    "fallback",
  );
  assert.deepEqual(plainCompat.compatibility, { summary: "Needs python 3.11+" });
  assert.equal(formatCompatibilitySummary(plainCompat.compatibility), "Needs python 3.11+");
});

test("installSkillPackage unpacks community/upload archives, lists and reads internal files", async () => {
  const { db, files, fileMap } = createMemoryEnv();
  const archive = zip([
    [
      "alpha/SKILL.md",
      "---\nname: Alpha\ndescription: Alpha skill\nallowed-tools:\n  - run_command\n  - read_file\ncompatibility: Requires bash\n---\nAlpha body",
    ],
    ["alpha/references/guide.md", "Hello reference guide content"],
    ["alpha/scripts/run.sh", "#!/bin/sh\necho hi\n"],
  ]);

  const installed = await installSkillPackage({
    db,
    files,
    userId: 7,
    archive,
    sourceName: "alpha.zip",
    packageName: "Alpha Pack",
    source: "community",
  });

  assert.equal(installed.package.file_count, 3);
  assert.equal(installed.skills.length, 1);
  const skill = installed.skills[0];
  assert.equal(skill.source, "community");
  assert.deepEqual(JSON.parse(skill.allowed_tools), ["run_command", "read_file"]);
  assert.deepEqual(JSON.parse(skill.compatibility), { summary: "Requires bash" });

  // Files written to disk: archive + 3 extracted files
  assert.equal(fileMap.size, 4);

  // List internal files
  const entries = await listSkillFiles(db, 7, skill);
  assert.deepEqual(
    entries.map((entry) => [entry.path, entry.skill]),
    [
      ["SKILL.md", true],
      ["references/guide.md", false],
      ["scripts/run.sh", false],
    ],
  );

  // Default read returns SKILL.md
  const mainDoc = await readSkillFile({ db, files, userId: 7, row: skill });
  assert.equal(mainDoc.path, "SKILL.md");
  assert.match(mainDoc.content, /Alpha body/);

  // Read nested resource with offset/limit
  const guide = await readSkillFile({
    db,
    files,
    userId: 7,
    row: skill,
    path: "references/guide.md",
    offset: 6,
    limit: 9,
  });
  assert.equal(guide.content, "reference");
  assert.equal(guide.truncated, true);

  // Reject path traversal
  await assert.rejects(
    () =>
      readSkillFile({
        db,
        files,
        userId: 7,
        row: skill,
        path: "../secret.txt",
      }),
    /Invalid skill file path/,
  );

  // Deleting the only skill in the package cascades to remove package + archive + extracted files
  const del = await deleteSkillAndCleanup(db, files, 7, skill.id);
  assert.equal(del.deleted, true);
  assert.equal(del.packageDeleted, true);
  assert.equal(del.removedFiles, 3);
  assert.equal(fileMap.size, 0);
  assert.equal((await db.select("advanced_chat_skill_packages", { user_id: 7 })).length, 0);
  assert.equal((await db.select("advanced_chat_skill_package_files", { user_id: 7 })).length, 0);
  assert.equal((await db.select("advanced_chat_packaged_skills", { user_id: 7 })).length, 0);
});

test("deleteSkillAndCleanup preserves sibling skills in multi-skill packages until the last skill is removed", async () => {
  const { db, files, fileMap } = createMemoryEnv();
  const archive = zip([
    ["one/SKILL.md", "---\nname: One\n---\nOne body"],
    ["one/a.txt", "AAA"],
    ["two/SKILL.md", "---\nname: Two\n---\nTwo body"],
    ["two/b.txt", "BBB"],
  ]);

  const installed = await installSkillPackage({
    db,
    files,
    userId: 9,
    archive,
    sourceName: "multi.zip",
    source: "upload",
  });
  assert.equal(installed.skills.length, 2);
  const [skillOne, skillTwo] = installed.skills;

  // Delete first skill -> removes only one/* files, keeps package and two/*
  const firstDel = await deleteSkillAndCleanup(db, files, 9, skillOne.id);
  assert.equal(firstDel.deleted, true);
  assert.equal(firstDel.packageDeleted, false);
  assert.equal(firstDel.removedFiles, 2);
  assert.equal((await db.select("advanced_chat_skill_packages", { user_id: 9 })).length, 1);

  const twoFiles = await listSkillFiles(db, 9, skillTwo);
  assert.deepEqual(
    twoFiles.map((f) => f.path),
    ["SKILL.md", "b.txt"],
  );
  const twoB = await readSkillFile({
    db,
    files,
    userId: 9,
    row: skillTwo,
    path: "b.txt",
  });
  assert.equal(twoB.content, "BBB");

  // Delete second (last) skill -> removes remaining files and package archive
  const secondDel = await deleteSkillAndCleanup(db, files, 9, skillTwo.id);
  assert.equal(secondDel.deleted, true);
  assert.equal(secondDel.packageDeleted, true);
  assert.equal(fileMap.size, 0);
  assert.equal((await db.select("advanced_chat_skill_packages", { user_id: 9 })).length, 0);
});

test("deletePackageCompletely removes archive, files, and all table rows", async () => {
  const { db, files, fileMap } = createMemoryEnv();
  const archive = zip([["demo/SKILL.md", "# Demo"], ["demo/data.json", "{}"]]);
  const installed = await installSkillPackage({
    db,
    files,
    userId: 3,
    archive,
    sourceName: "demo.zip",
    source: "upload",
  });
  const ok = await deletePackageCompletely(db, files, 3, installed.package.id);
  assert.equal(ok, true);
  assert.equal(fileMap.size, 0);
  assert.equal((await db.select("advanced_chat_packaged_skills", { user_id: 3 })).length, 0);
});
