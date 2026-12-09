// What the machine running this instance can do for a connector.
//
// Two kinds of path are involved and they are treated differently on purpose:
//
// - browsing (`list_directories`) is meant to walk the whole machine, because
//   that is how a workspace gets chosen, so it accepts any absolute path;
// - working inside a workspace (`read_file`, `write_file`, `replace_text`, git)
//   is confined to `workspace_path` when one is given, so a path coming from a
//   model or a stale session cannot reach outside the folder the user picked;
// - running a command is confined by the kernel instead, through
//   `./sandbox`: `runCommand` below is the unconfined path a sandbox-mode
//   session never takes.
import { runCommandProcess } from "./sandbox/process.js";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { arch, homedir, hostname, platform, release } from "node:os";
import path from "node:path";

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 1_000;
const GIT_TIMEOUT_MS = 60_000;
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_OUTPUT = 200_000;

const text = (value: unknown) => String(value ?? "").trim();

/** Every spelling a caller may use for the workspace root. */
const workspaceRoot = (input: Record<string, unknown>) =>
  text(input.workspace_path ?? input.connector_workspace_path ?? input.root);

/**
 * Resolves the folder a caller asked for. With no path the machine's own
 * starting point is used: the drives on Windows, the home folder elsewhere.
 */
export function resolveRequestedPath(
  requested: string,
  workspacePath: string,
): string {
  if (!requested) return workspacePath ? path.resolve(workspacePath) : defaultRoot();
  return path.resolve(requested);
}

/** Where the browser starts when no path is given. */
export function defaultRoot(): string {
  return platform() === "win32" ? "" : homedir();
}

/**
 * Resolves a path for file work, refusing anything that leaves the workspace
 * when the caller supplied one. A relative path starts inside the workspace, so
 * callers never have to know how the process was launched.
 */
function resolveRealPath(target: string): string {
  const tail: string[] = [];
  let current = path.resolve(target);
  while (true) {
    try {
      const real = realpathSync(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function resolveInsideWorkspace(
  requested: string,
  workspacePath: string,
): string {
  const root = workspacePath ? path.resolve(workspacePath) : process.cwd();
  const target = path.resolve(root, requested);
  if (!workspacePath) return target;
  const relative = path.relative(root, target);
  if (relative !== "" && (relative.startsWith("..") || path.isAbsolute(relative)))
    throw Error(
      `Path "${requested}" is outside the workspace "${workspacePath}"`,
    );
  const realRoot = resolveRealPath(root);
  const realTarget = resolveRealPath(target);
  const realRelative = path.relative(realRoot, realTarget);
  if (realRelative !== "" && (realRelative.startsWith("..") || path.isAbsolute(realRelative)))
    throw Error(
      `Path "${requested}" resolves outside the workspace "${workspacePath}"`,
    );
  return target;
}

/** The folder actions work in: the workspace when given, else the process cwd. */
function workingPath(
  input: Record<string, unknown>,
  key = "path",
): { target: string; root: string } {
  const root = workspaceRoot(input);
  const requested = text(input[key]);
  const base = root ? path.resolve(root) : process.cwd();
  if (!requested) return { target: base, root };
  return {
    target: resolveInsideWorkspace(
      path.isAbsolute(requested) ? requested : path.join(base, requested),
      root,
    ),
    root,
  };
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** Drive letters that exist, so "This PC" has something to show on Windows. */
async function windowsDrives(): Promise<DirectoryEntry[]> {
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZAB".split("");
  const found = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      return (await isDirectory(root))
        ? { name: `${letter}:`, path: root, kind: "drive" as const }
        : undefined;
    }),
  );
  return found
    .filter((entry): entry is { name: string; path: string; kind: "drive" } => Boolean(entry))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export interface DirectoryEntry {
  name: string;
  path: string;
  /** Drives are browsable like folders but are not folders. */
  kind?: "folder" | "drive";
}

/**
 * Sub-folders of a folder, which is what the workspace picker renders. Only
 * directories are listed: the picker chooses a folder, not a file.
 */
export async function listDirectories(
  input: Record<string, unknown>,
): Promise<{ path: string; directories: DirectoryEntry[] }> {
  const requested = text(input.path ?? input.workspace_path ?? "");
  if (!requested && platform() === "win32")
    return { path: "", directories: await windowsDrives() };
  const target = resolveRequestedPath(requested, workspaceRoot(input));
  let entries: string[];
  try {
    entries = await readdir(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw Error(`Folder not found: ${target}`);
    if (code === "EACCES" || code === "EPERM")
      throw Error(`Permission denied: ${target}`);
    throw error;
  }
  const directories: DirectoryEntry[] = [];
  for (const name of entries.sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: "base" }),
  )) {
    if (directories.length >= MAX_DIRECTORY_ENTRIES) break;
    const child = path.join(target, name);
    if (await isDirectory(child))
      directories.push({ name, path: child, kind: "folder" });
  }
  return { path: target, directories };
}

export async function listWindowsDrives(): Promise<DirectoryEntry[]> {
  if (platform() !== "win32") return [];
  return windowsDrives();
}

export async function readTextFile(
  input: Record<string, unknown>,
): Promise<{ path: string; content: string }> {
  const { target } = workingPath(input);
  const info = await stat(target).catch(() => undefined);
  if (!info) throw Error(`File not found: ${target}`);
  if (info.isDirectory()) throw Error(`Not a file: ${target}`);
  if (info.size > MAX_TEXT_BYTES)
    throw Error(`File is larger than 2 MiB: ${target}`);
  const bytes = await readFile(target);
  const content = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(content, "utf8").equals(bytes))
    throw Error("Binary files cannot be opened in the text editor");
  return { path: target, content };
}

export interface LineDiff {
  added: number;
  removed: number;
}

/**
 * Lines added and removed between two versions of a file.
 *
 * The untouched head and tail are trimmed first, which is where nearly all of the
 * saving is: an edit to one part of a large file leaves two small remainders to
 * compare. Those are aligned with a longest-common-subsequence walk so a rewritten
 * line counts as one addition and one deletion rather than two of each. Files with
 * very large changed regions skip the walk, because the table would grow with the
 * product of both sides, and fall back to treating each remainder as a wholesale
 * replacement.
 */
export function lineDiff(before: string, after: string): LineDiff {
  if (before === after) return { added: 0, removed: 0 };
  const left = before ? before.split("\n") : [];
  const right = after ? after.split("\n") : [];
  let head = 0;
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1;
  let tail = 0;
  while (
    tail < left.length - head
    && tail < right.length - head
    && left[left.length - 1 - tail] === right[right.length - 1 - tail]
  ) tail += 1;
  const a = left.slice(head, left.length - tail);
  const b = right.slice(head, right.length - tail);
  if (a.length === 0) return { added: b.length, removed: 0 };
  if (b.length === 0) return { added: 0, removed: a.length };
  if (a.length * b.length > 4_000_000) return { added: b.length, removed: a.length };
  // `common[i][j]` is the LCS length of `a[i:]` and `b[j:]`, filled from the end.
  let next = new Uint32Array(b.length + 1);
  const rows: Uint32Array[] = [next];
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = new Uint32Array(b.length + 1);
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
    }
    rows.unshift(row);
    next = row;
  }
  const common = rows[0][0];
  return { added: b.length - common, removed: a.length - common };
}

export async function writeTextFile(
  input: Record<string, unknown>,
): Promise<{ path: string; size: number; added: number; removed: number }> {
  const { target } = workingPath(input);
  const content = String(input.content ?? "");
  if (Buffer.byteLength(content) > MAX_TEXT_BYTES)
    throw Error("Content is larger than 2 MiB");
  // Read before writing so the reply can say how much changed; a new file is all
  // additions, which is what an empty previous version already produces.
  const previous = await readFile(target, "utf8").catch(() => "");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  return { path: target, size: Buffer.byteLength(content), ...lineDiff(previous, content) };
}

export async function createDirectory(
  input: Record<string, unknown>,
): Promise<{ path: string }> {
  const { target } = workingPath(input);
  await mkdir(target, { recursive: true });
  return { path: target };
}

export async function copyPath(
  input: Record<string, unknown>,
): Promise<{ source_path: string; target_path: string; moved: boolean }> {
  const workspacePath = input.workspace_path;
  const { target: source } = workingPath({
    workspace_path: workspacePath,
    path: input.source_path,
  });
  const { target } = workingPath({
    workspace_path: workspacePath,
    path: input.target_path,
  });
  if (source === target) throw Error("Source and target paths are identical");
  if (target.startsWith(`${source}${path.sep}`)) {
    throw Error("Cannot copy or move a directory into itself");
  }
  await stat(source);
  await mkdir(path.dirname(target), { recursive: true });
  const move = input.move === true;
  if (move) {
    try {
      await rename(source, target);
    } catch {
      await cp(source, target, { recursive: true, force: false, errorOnExist: true });
      await rm(source, { recursive: true, force: true });
    }
  } else {
    await cp(source, target, { recursive: true, force: false, errorOnExist: true });
  }
  return { source_path: source, target_path: target, moved: move };
}

export async function listDirectory(
  input: Record<string, unknown>,
): Promise<{
  path: string;
  entries: Array<{ name: string; path: string; type: string; size: number }>;
}> {
  const { target } = workingPath(input);
  const names = await readdir(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw Error(`Folder not found: ${target}`);
    throw error;
  });
  const entries = [];
  for (const name of names.slice(0, MAX_DIRECTORY_ENTRIES)) {
    const child = path.join(target, name);
    const info = await stat(child).catch(() => undefined);
    if (!info) continue;
    entries.push({
      name,
      path: child,
      type: info.isDirectory() ? "directory" : "file",
      size: info.size,
    });
  }
  return { path: target, entries };
}

export async function fileSha256(
  input: Record<string, unknown>,
): Promise<{ path: string; sha256: string; size: number }> {
  const { target } = workingPath(input);
  const content = await readFile(target).catch(() => undefined);
  if (!content) throw Error(`File not found: ${target}`);
  return {
    path: target,
    sha256: createHash("sha256").update(content).digest("hex"),
    size: content.byteLength,
  };
}

export async function replaceText(
  input: Record<string, unknown>,
): Promise<{ path: string; replacements: number; added: number; removed: number }> {
  const { target } = workingPath(input);
  const oldText = String(input.old_text ?? "");
  if (!oldText) throw Error("old_text is required");
  const current = await readFile(target, "utf8").catch(() => undefined);
  if (current === undefined) throw Error(`File not found: ${target}`);
  const pieces = current.split(oldText);
  if (pieces.length === 1) return { path: target, replacements: 0, added: 0, removed: 0 };
  const next = pieces.join(String(input.new_text ?? ""));
  if (Buffer.byteLength(next) > MAX_TEXT_BYTES)
    throw Error("Content is larger than 2 MiB");
  await writeFile(target, next, "utf8");
  return { path: target, replacements: pieces.length - 1, ...lineDiff(current, next) };
}

export interface CommandResult {
  command: string;
  cwd: string;
  exit_code: number;
  output: string;
}

/**
 * Runs a shell command inside the workspace, unconfined.
 *
 * This is the one action that can do anything on this machine, so it is only
 * reached for a task that was approved, or for a session with full access. A
 * session in sandbox mode does not come through here at all: its commands run
 * under `device-local`'s built-in sandbox (`./sandbox`), which holds the workspace boundary in the kernel.
 * A non-zero exit is a result rather than a failure — the whole point of the
 * tool is showing the model what the command printed.
 */
export async function runCommand(
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CommandResult> {
  const command = text(input.command);
  if (!command) throw Error("command is required");
  const { target: cwd } = workingPath(input);
  if (!(await isDirectory(cwd))) throw Error(`Folder not found: ${cwd}`);
  const windows = platform() === "win32";
  const file = windows
    ? process.env.ComSpec || "cmd.exe"
    : process.env.SHELL || "/bin/sh";
  const args = windows ? ["/d", "/s", "/c", command] : ["-c", command];
  const result = await runCommandProcess(file, args, { cwd, timeoutMs: COMMAND_TIMEOUT_MS, maxBuffer: MAX_COMMAND_OUTPUT * 4, signal });
  if (result.spawnError === "ENOENT") throw Error("A shell is not available on this machine");
  const output = (result.stdout + result.stderr).trim().slice(0, MAX_COMMAND_OUTPUT);
  return {
    command, cwd, exit_code: result.timedOut ? 124 : result.exitCode,
    output: output || (result.timedOut ? `Command timed out after ${COMMAND_TIMEOUT_MS / 1000} seconds`
      : result.exitCode ? `Command failed with exit code ${result.spawnError ?? result.exitCode}` : ""),
  };
}

/** Information the device card shows, so the local device describes the host. */
export async function hostInfo(): Promise<{
  hostname: string;
  os: string;
  arch: string;
  version: string;
}> {
  return {
    hostname: hostname(),
    // The device pages compare this against "windows", so the Node platform
    // name ("win32") must not leak through: a host device reported as win32 was
    // treated as some other system and the picker lost its Windows rules.
    os: osName(),
    arch: arch(),
    version: release(),
  };
}

/** Node's platform name in the vocabulary the device pages speak. */
export function osName(): string {
  const value = platform();
  if (value === "win32") return "windows";
  if (value === "darwin") return "macos";
  return value;
}

const git = async (cwd: string, args: string[], signal?: AbortSignal) => {
  const result = await runCommandProcess("git", args, { cwd, timeoutMs: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, signal });
  if (result.spawnError === "ENOENT") throw Error("git is not installed on this machine");
  if (result.exitCode !== 0) throw Error(result.stderr.trim() || "git failed");
  return result.stdout;
};

export interface WorkspaceGitFile {
  path: string;
  status: string;
  staged_status?: string;
  worktree_status?: string;
  staged?: boolean;
  unstaged?: boolean;
  additions: number;
  deletions: number;
  /** The complete file diff, so the viewer can render the selected change. */
  diff?: string;
  staged_diff?: string;
}

/**
 * Branch, branch list and changed files of a workspace, in the shape the chat's
 * git panel reads. With no compare branch the files are the worktree changes
 * (porcelain status, counts against HEAD); with one they are everything that
 * differs from that branch, committed or not.
 */
export interface WorkspaceGitCommit {
  hash: string;
  short_hash: string;
  parents: string[];
  subject: string;
  author: string;
  date: string;
  refs: string[];
  is_head: boolean;
  is_outgoing: boolean;
}

export async function gitStatus(input: Record<string, unknown>): Promise<{
  current_branch: string;
  compare_branch: string;
  branches: string[];
  ahead: number;
  behind: number;
  changed_files: number;
  additions: number;
  deletions: number;
  clean: boolean;
  files: WorkspaceGitFile[];
  commits: WorkspaceGitCommit[];
}> {
  const root = workspaceRoot(input) || text(input.path) || process.cwd();
  const cwd = path.resolve(root);
  const commitHash = text(input.commit_hash);
  if (commitHash) {
    const raw = await git(cwd, ["-c", "core.quotepath=false", "show", "--name-status", "--format=", commitHash]);
    const commitFiles: WorkspaceGitFile[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const [status = "M", ...rest] = line.split("\t");
      const filePath = renameTarget(rest.join("\t").trim());
      if (!filePath) continue;
      const diff = await git(cwd, ["-c", "core.quotepath=false", "show", "--format=", commitHash, "--", filePath]).catch(() => "");
      commitFiles.push({
        path: filePath,
        status: status.trim(),
        additions: 0,
        deletions: 0,
        ...(diff.trim() ? { diff: diff.trim() } : {}),
      });
    }
    return {
      current_branch: "",
      compare_branch: commitHash,
      branches: [],
      ahead: 0,
      behind: 0,
      changed_files: commitFiles.length,
      additions: 0,
      deletions: 0,
      clean: commitFiles.length === 0,
      files: commitFiles,
      commits: [],
    };
  }
  const compareBranch = text(input.compare_branch);
  const currentBranch = (
    await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])
  ).trim();
  const branches = (await git(cwd, ["branch", "--format=%(refname:short)"]))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
  let ahead = 0;
  let behind = 0;
  const aheadBehind = await git(cwd, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]).catch(() => "");
  if (aheadBehind.trim()) {
    const [a, b] = aheadBehind.trim().split(/\s+/).map(Number);
    if (Number.isFinite(a)) ahead = a;
    if (Number.isFinite(b)) behind = b;
  }
  const base = compareBranch ? assertSafeGitRef(compareBranch, "branch name") : "HEAD";
  const counts = new Map<string, { additions: number; deletions: number }>();
  for (const line of (await git(cwd, ["-c", "core.quotepath=false", "diff", "--numstat", base, "--"])).split("\n")) {
    if (!line.trim()) continue;
    const [added, removed, ...rest] = line.split("\t");
    const file = rest.join("\t").trim();
    if (!file) continue;
    counts.set(renameTarget(file), {
      additions: Number.isFinite(Number(added)) ? Number(added) : 0,
      deletions: Number.isFinite(Number(removed)) ? Number(removed) : 0,
    });
  }
  const files: WorkspaceGitFile[] = [];
  if (compareBranch) {
    // The compare view lists what differs from the picked branch, so the file
    // set comes from name-status rather than the worktree-only porcelain.
    for (const line of (
      await git(cwd, ["-c", "core.quotepath=false", "diff", "--name-status", base, "--"])
    ).split("\n")) {
      if (!line.trim()) continue;
      const [status, ...rest] = line.split("\t");
      const restPath = rest.join("\t").trim();
      const file = renameTarget(restPath);
      if (!file) continue;
      const count = counts.get(file) ?? { additions: 0, deletions: 0 };
      files.push({ path: file, status: status.trim(), unstaged: true, ...count });
    }
  } else {
    const porcelain = await git(cwd, ["-c", "core.quotepath=false", "status", "--porcelain"]);
    for (const line of porcelain.split("\n")) {
      if (!line.trim()) continue;
      const x = line[0] ?? " ";
      const y = line[1] ?? " ";
      const status = line.slice(0, 2).trim() || "??";
      const staged = x !== " " && x !== "?";
      const unstaged = y !== " " || status === "??";
      // Renames read `R  old -> new`; the new name is what the user sees.
      const rest = line.slice(3).trim();
      const file = rest.includes(" -> ")
        ? rest.split(" -> ").pop()!.trim()
        : rest;
      const count = counts.get(file) ?? { additions: 0, deletions: 0 };
      files.push({
        path: file,
        status,
        staged_status: staged ? x : "",
        worktree_status: status === "??" ? "U" : y !== " " ? y : "",
        staged,
        unstaged,
        ...count,
      });
    }
  }
  // Untracked files have no Git diff; tracked files carry their complete diff.
  for (const file of files) {
    if (file.status.includes("?")) continue;
    if (compareBranch) {
      const diff = await git(cwd, ["-c", "core.quotepath=false", "diff", base, "--", file.path]).catch(() => "");
      if (diff.trim()) file.diff = diff.trim();
    } else {
      if (file.staged) {
        const stagedDiff = await git(cwd, ["-c", "core.quotepath=false", "diff", "--cached", "--", file.path]).catch(() => "");
        if (stagedDiff.trim()) file.staged_diff = stagedDiff.trim();
      }
      if (file.unstaged) {
        const worktreeDiff = await git(cwd, ["-c", "core.quotepath=false", "diff", "--", file.path]).catch(() => "");
        if (worktreeDiff.trim()) file.diff = worktreeDiff.trim();
      }
      if (!file.diff && file.staged_diff) file.diff = file.staged_diff;
    }
  }
  // Fetch commit graph history (up to 40 recent commits on current branch/HEAD).
  const headHash = (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
  const outgoingSet = new Set(
    (await git(cwd, ["rev-list", "@{u}..HEAD"]).catch(() => ""))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const logRaw = await git(cwd, [
    "-c",
    "core.quotepath=false",
    "log",
    "--topo-order",
    "-n",
    "40",
    "--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%aI%x1f%D",
  ]).catch(() => "");
  const commits: WorkspaceGitCommit[] = logRaw
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [hash = "", short_hash = "", parentsRaw = "", subject = "", author = "", date = "", refsRaw = ""] = line.split("\x1f");
      const refs = refsRaw
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => r.replace(/^HEAD -> /, ""));
      return {
        hash,
        short_hash,
        parents: parentsRaw.split(" ").filter(Boolean),
        subject,
        author,
        date,
        refs: Array.from(new Set(refs)),
        is_head: Boolean(headHash && hash === headHash),
        is_outgoing: outgoingSet.has(hash),
      };
    });

  return {
    current_branch: currentBranch,
    compare_branch: compareBranch,
    branches,
    ahead,
    behind,
    changed_files: files.length,
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
    clean: files.length === 0,
    files,
    commits,
  };
}

/** `a => b` rename spellings resolve to the name the user sees (the new one). */
function renameTarget(file: string): string {
  return file.includes(" => ") ? file.split(" => ").pop()!.trim() : file;
}

function assertSafeGitRef(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw Error(`A ${label} is required`);
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.includes("..") ||
    trimmed.includes("@{") ||
    /[\x00-\x1f\x7f\s~^:?*\[\\]/.test(trimmed)
  ) {
    throw Error(`Invalid ${label}: "${trimmed}"`);
  }
  return trimmed;
}

function assertSafeCommitHash(value: string): string {
  const trimmed = value.trim();
  if (!/^[0-9a-f]{4,64}$/i.test(trimmed)) {
    throw Error(`Invalid commit hash: "${trimmed}"`);
  }
  return trimmed;
}

/**
 * Runs one git action in a workspace. Supports VS Code Source Control operations:
 * stage, unstage, discard, commit (staged if any, else all), push, pull, rollback.
 */
export async function gitAction(
  action: string,
  workspacePath: string,
  message: string,
  filePath = "",
  signal?: AbortSignal,
): Promise<{ success: boolean; result: string }> {
  const cwd = path.resolve(workspacePath || process.cwd());
  if (!(await isDirectory(cwd))) throw Error(`Folder not found: ${cwd}`);
  const runGit = (args: string[]) => git(cwd, args, signal);
  const target = filePath.trim();
  switch (action) {
    case "stage": {
      const args = target ? ["add", "--", target] : ["add", "-A"];
      const output = await runGit(args);
      return { success: true, result: output.trim() || "staged" };
    }
    case "unstage": {
      const args = target ? ["reset", "HEAD", "--", target] : ["reset", "HEAD"];
      const output = await runGit(args);
      return { success: true, result: output.trim() || "unstaged" };
    }
    case "discard": {
      if (target) {
        const tracked = await runGit(["ls-files", "--error-unmatch", "--", target]).then(() => true).catch(() => false);
        if (tracked) {
          const output = await runGit(["checkout", "--", target]);
          return { success: true, result: output.trim() || "discarded" };
        }
        const output = await runGit(["clean", "-fd", "--", target]);
        return { success: true, result: output.trim() || "removed" };
      }
      const output = await runGit(["checkout", "--", "."]);
      return { success: true, result: output.trim() || "discarded" };
    }
    case "commit": {
      const trimmed = message.trim();
      if (!trimmed) throw Error("A commit message is required");
      const stagedNames = (await runGit(["diff", "--cached", "--name-only"])).trim();
      if (!stagedNames) {
        await runGit(["add", "-A"]);
      }
      const output = await runGit(["commit", "-m", trimmed]);
      return { success: true, result: output.trim() || "committed" };
    }
    case "commit_push": {
      const trimmed = message.trim();
      if (!trimmed) throw Error("A commit message is required");
      const stagedNames = (await runGit(["diff", "--cached", "--name-only"])).trim();
      if (!stagedNames) {
        await runGit(["add", "-A"]);
      }
      const commitOut = await runGit(["commit", "-m", trimmed]);
      const branch = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
      const upstream = await runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "");
      const pushOut = upstream.trim()
        ? await runGit(["push"])
        : await runGit(["push", "--set-upstream", "origin", branch]);
      return { success: true, result: [commitOut.trim(), pushOut.trim()].filter(Boolean).join("\n") || "committed & pushed" };
    }
    case "fetch": {
      const output = await runGit(["fetch", "--all", "--prune"]);
      return { success: true, result: output.trim() || "fetched" };
    }
    case "checkout": {
      const branch = assertSafeGitRef(target, "branch name");
      const output = await runGit(["checkout", branch]);
      return { success: true, result: output.trim() || `switched to ${branch}` };
    }
    case "create_branch": {
      const branch = assertSafeGitRef(target, "branch name");
      const output = await runGit(["checkout", "-b", branch]);
      return { success: true, result: output.trim() || `created ${branch}` };
    }
    case "stash": {
      const args = message.trim() ? ["stash", "push", "-m", message.trim()] : ["stash", "push"];
      const output = await runGit(args);
      return { success: true, result: output.trim() || "stashed" };
    }
    case "stash_pop": {
      const output = await runGit(["stash", "pop"]);
      return { success: true, result: output.trim() || "popped stash" };
    }
    case "commit_files": {
      const commitHash = assertSafeCommitHash(target);
      const raw = await runGit(["-c", "core.quotepath=false", "show", "--name-status", "--format=", commitHash, "--"]);
      const files: Array<{ path: string; status: string; diff?: string }> = [];
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        const [status = "M", ...rest] = line.split("\t");
        const filePath = renameTarget(rest.join("\t").trim());
        if (!filePath) continue;
        const diff = await runGit(["-c", "core.quotepath=false", "show", "--format=", commitHash, "--", filePath]).catch(() => "");
        files.push({ path: filePath, status: status.trim(), ...(diff.trim() ? { diff: diff.trim() } : {}) });
      }
      return { success: true, result: JSON.stringify({ hash: commitHash, files }) };
    }
    case "pull": {
      const output = await runGit(["pull"]);
      return { success: true, result: output.trim() || "pulled" };
    }
    case "push": {
      const branch = (
        await runGit(["rev-parse", "--abbrev-ref", "HEAD"])
      ).trim();
      const upstream = await runGit([
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{u}",
      ]).catch(() => "");
      const output = upstream.trim()
        ? await runGit(["push"])
        : await runGit(["push", "--set-upstream", "origin", branch]);
      return { success: true, result: output.trim() || "pushed" };
    }
    case "rollback": {
      const output = await runGit(["checkout", "--", "."]);
      return { success: true, result: output.trim() || "rolled back" };
    }
    default:
      throw Error(`Unsupported git action: ${action}`);
  }
}
