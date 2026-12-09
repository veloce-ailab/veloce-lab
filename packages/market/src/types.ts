export const categories = ["device", "adapter", "chat", "channel", "tool", "ui", "auth", "storage", "other"] as const;
export type PluginCategory = typeof categories[number];
export type LocalizedText = Partial<Record<"zh" | "en" | "ja", string>>;

export const packageActions = ["download", "update", "uninstall", "enable", "disable", "delete"] as const;
export type PackageAction = typeof packageActions[number];
export type InstanceAction = Extract<PackageAction, "enable" | "disable" | "delete">;
export const isInstanceAction = (action: PackageAction): action is InstanceAction =>
  action === "enable" || action === "disable" || action === "delete";

export interface PackageState {
  installed: boolean;
  currentVersion?: string;
  builtin: boolean;
  updateAvailable: boolean;
  canUninstall: boolean;
  canUpdate: boolean;
  instances: { id: string; enabled: boolean; requiredBy: string[] }[];
  requiredBy: string[];
  updateConflicts: string[];
}

export interface RegistryPackage extends Partial<PackageState> {
  name: string;
  version: string;
  title: LocalizedText;
  description: LocalizedText;
  category: PluginCategory;
  icon?: string;
  official: boolean;
  verified: boolean;
  keywords: string[];
  tags?: string[];
  author?: string;
  license?: string;
  homepage?: string;
  repository?: string;
  npmUrl?: string;
  publishedAt?: string;
  downloadsMonthly?: number;
  peerDependencies?: Record<string, string>;
  depend?: string[];
  installedDependencies?: string[];
  localOnly?: boolean;
}

export interface RegistryIndex {
  version: 1;
  registry: string;
  updatedAt: string;
  count: number;
  packages: RegistryPackage[];
  canManage?: boolean;
  canConfigure?: boolean;
  managementReason?: string;
  registryUnavailable?: boolean;
}
