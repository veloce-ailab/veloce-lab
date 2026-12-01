import type { LocalizedText, RegistryPackage } from "../src/types.js";

export function localizedText(value: LocalizedText, language: string): string {
  return value[language as keyof LocalizedText] || value.en || value.zh || value.ja || "";
}

export function filterPackages(packages: RegistryPackage[], query: string, category: string, source: string, status = ""): RegistryPackage[] {
  const needle = query.trim().toLocaleLowerCase();
  return packages.filter((item) =>
    (!category || item.category === category) &&
    (!source || (source === "official" ? item.official : !item.official)) &&
    (!status || (status === "downloaded" ? item.installed : status === "updates" ? item.updateAvailable : !item.installed)) &&
    (!needle || [item.name, ...Object.values(item.title), ...Object.values(item.description), ...item.keywords].join(" ").toLocaleLowerCase().includes(needle)),
  );
}

export function safeLink(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function displayDate(value: string | undefined, language: string): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(language);
}
