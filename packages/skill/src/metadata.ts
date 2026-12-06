export interface ParsedSkillFrontmatter {
  name: string;
  description: string;
  allowedTools: string[];
  compatibility: Record<string, unknown>;
  body: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitToolList(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return normalizeAllowedTools(parsed);
    } catch {
      // Fall through to token splitting.
    }
  }
  const items: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of trimmed) {
    if (ch === "(" || ch === "[") {
      depth += 1;
      current += ch;
    } else if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && (ch === "," || /\s/.test(ch))) {
      if (current.trim()) items.push(unquote(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(unquote(current));
  return items.filter(Boolean);
}

export function normalizeAllowedTools(input: unknown): string[] {
  const rawList: string[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string" && item.trim()) {
        rawList.push(...splitToolList(item));
      }
    }
  } else if (typeof input === "string") {
    rawList.push(...splitToolList(input));
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawList) {
    const cleaned = item.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

export function normalizeCompatibility(input: unknown): Record<string, unknown> {
  if (input === null || input === undefined) return {};
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Treat plain string as summary.
      }
    }
    return { summary: trimmed };
  }
  if (typeof input === "object" && !Array.isArray(input)) {
    const record: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (value === undefined) continue;
      if (typeof value === "string" && !value.trim()) continue;
      record[key] = value;
    }
    return record;
  }
  return {};
}

export function parseAllowedToolsJson(raw: unknown): string[] {
  if (Array.isArray(raw)) return normalizeAllowedTools(raw);
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    return normalizeAllowedTools(JSON.parse(raw));
  } catch {
    return normalizeAllowedTools(raw);
  }
}

export function parseCompatibilityJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return normalizeCompatibility(raw);
  }
  if (typeof raw !== "string" || !raw.trim()) return {};
  return normalizeCompatibility(raw);
}

export function isSkillCompatible(
  compatibility: Record<string, unknown> | undefined,
  context: { mode?: string },
): boolean {
  if (!compatibility || !Object.keys(compatibility).length) return true;
  const rawModes = compatibility.modes;
  if (Array.isArray(rawModes) && rawModes.length > 0 && context.mode) {
    const target = context.mode.trim().toLowerCase();
    const allowed = rawModes
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (allowed.length > 0 && !allowed.includes(target)) return false;
  }
  return true;
}

export function formatCompatibilitySummary(
  compatibility: Record<string, unknown> | undefined,
): string {
  if (!compatibility || !Object.keys(compatibility).length) return "";
  if (
    typeof compatibility.summary === "string" &&
    Object.keys(compatibility).length === 1
  ) {
    return compatibility.summary;
  }
  return JSON.stringify(compatibility);
}

export function parseSkillFrontmatter(
  content: string,
  fallbackName: string,
): ParsedSkillFrontmatter {
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  const fields: Record<string, unknown> = {};
  if (match) {
    const lines = match[1].split(/\r?\n/);
    let currentKey: string | null = null;
    let currentSubKey: string | null = null;
    for (const line of lines) {
      if (!line.trim() || /^\s*#/.test(line)) continue;
      const topLevel = /^([\w-]+):\s*(.*)$/.exec(line);
      if (topLevel) {
        currentKey = topLevel[1];
        currentSubKey = null;
        const value = topLevel[2].trim();
        fields[currentKey] = value ? unquote(value) : undefined;
        continue;
      }
      if (!currentKey) continue;
      const listItem = /^\s+-\s+(.+)$/.exec(line);
      if (listItem) {
        const item = unquote(listItem[1]);
        if (currentSubKey) {
          const parent =
            fields[currentKey] && typeof fields[currentKey] === "object" && !Array.isArray(fields[currentKey])
              ? (fields[currentKey] as Record<string, unknown>)
              : {};
          const arr = Array.isArray(parent[currentSubKey]) ? (parent[currentSubKey] as unknown[]) : [];
          arr.push(item);
          parent[currentSubKey] = arr;
          fields[currentKey] = parent;
        } else {
          const arr = Array.isArray(fields[currentKey]) ? (fields[currentKey] as unknown[]) : [];
          arr.push(item);
          fields[currentKey] = arr;
        }
        continue;
      }
      const nestedField = /^\s+([\w-]+):\s*(.*)$/.exec(line);
      if (nestedField) {
        const subKey = nestedField[1];
        const subVal = nestedField[2].trim();
        const parent =
          fields[currentKey] && typeof fields[currentKey] === "object" && !Array.isArray(fields[currentKey])
            ? (fields[currentKey] as Record<string, unknown>)
            : {};
        currentSubKey = subKey;
        parent[subKey] = subVal ? unquote(subVal) : undefined;
        fields[currentKey] = parent;
      }
    }
  }

  const body = match ? content.slice(match[0].length) : content;
  const rawName = typeof fields.name === "string" ? fields.name.trim() : "";
  const rawDescription =
    typeof fields.description === "string" ? fields.description.trim() : "";
  const allowedTools = normalizeAllowedTools(
    fields["allowed-tools"] ?? fields.allowed_tools ?? fields.allowedTools,
  );
  const compatibility = normalizeCompatibility(fields.compatibility);

  return {
    name: rawName || fallbackName,
    description:
      rawDescription ||
      body
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.replace(/^#+\s*/, "") ||
      "",
    allowedTools,
    compatibility,
    body,
  };
}
