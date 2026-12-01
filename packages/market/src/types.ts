export const categories = ["device", "adapter", "chat", "channel", "tool", "ui", "auth", "storage", "other"] as const;
export type PluginCategory = typeof categories[number];
export type LocalizedText = Partial<Record<"zh" | "en" | "ja", string>>;

export interface PackageState {
  installed: boolean;
  currentVersion?: string;
  builtin: boolean;
  updateAvailable: boolean;
  canUninstall: boolean;
  canUpdate: boolean;
}

export interface RegistryPackage {
  name: string;
  version: string;
  title: LocalizedText;
  description: LocalizedText;
  category: PluginCategory;
  official: boolean;
  verified: boolean;
  keywords: string[];
  author?: string;
  license?: string;
  homepage?: string;
  repository?: string;
  npmUrl?: string;
  publishedAt?: string;
  downloadsMonthly?: number;
  peerDependencies?: Record<string, string>;
  depend?: string[];
  installed?: boolean;
  currentVersion?: string;
  builtin?: boolean;
  updateAvailable?: boolean;
  canUninstall?: boolean;
  canUpdate?: boolean;
  localOnly?: boolean;
}

export interface RegistryIndex {
  version: 1;
  registry: string;
  updatedAt: string;
  count: number;
  packages: RegistryPackage[];
  canManage?: boolean;
  managementReason?: string;
  registryUnavailable?: boolean;
}
