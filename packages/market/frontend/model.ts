import type { LocalizedText, RegistryPackage } from "../src/types.js";

export function localizedText(value: LocalizedText, language: string): string {
  return value[language as keyof LocalizedText] || value.en || value.zh || value.ja || "";
}

function numericFilter(expression: string): (value: number | undefined) => boolean {
  const range = /^(\d+)\.\.(\d+)$/.exec(expression);
  const comparison = /^(>=|<=|>|<|=)?(\d+)$/.exec(expression);
  return value => {
    if (value === undefined || !Number.isFinite(value)) return false;
    if (range) return value >= Number(range[1]) && value <= Number(range[2]);
    if (!comparison) return false;
    const target = Number(comparison[2]);
    switch (comparison[1]) {
      case ">=": return value >= target;
      case "<=": return value <= target;
      case ">": return value > target;
      case "<": return value < target;
      default: return value === target;
    }
  };
}

function searchTerm(token: string): (item: RegistryPackage) => boolean {
  const qualifier = /^(tag|tags|keyword|keywords|downloads|author|name|category|source):(.*)$/.exec(token);
  if (qualifier) {
    const [, field, value] = qualifier;
    if (!value) return () => false;
    if (field === "downloads") {
      const matches = numericFilter(value);
      return item => matches(item.downloadsMonthly);
    }
    if (["tag", "tags", "keyword", "keywords"].includes(field)) {
      return item => [...item.keywords, ...(item.tags ?? [])].some(tag => tag.toLocaleLowerCase() === value);
    }
    if (field === "source") return item => value === (item.official ? "official" : "community");
    if (field === "category") return item => item.category === value;
    return item => (field === "author" ? item.author ?? "" : item.name).toLocaleLowerCase().includes(value);
  }
  return item => [item.name, item.author, ...Object.values(item.title), ...Object.values(item.description), ...item.keywords, ...(item.tags ?? [])]
    .join(" ").toLocaleLowerCase().includes(token);
}

export function filterPackages(packages: RegistryPackage[], query: string, category: string, source: string, status = ""): RegistryPackage[] {
  // Quoted values keep spaces; every term narrows the result, including existing dropdown filters.
  const terms = (query.toLocaleLowerCase().match(/(?:[^\s"]+|"[^"]*")+/g) ?? [])
    .map(token => token.replaceAll('"', "")).filter(Boolean).map(searchTerm);
  return packages.filter((item) =>
    (!category || item.category === category) &&
    (!source || (source === "official" ? item.official : !item.official)) &&
    (!status || (status === "downloaded" ? item.installed : status === "updates" ? item.updateAvailable : !item.installed)) &&
    terms.every(matches => matches(item)),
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
