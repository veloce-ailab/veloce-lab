import type {
  DropZone,
  EditorGroupNode,
  EditorTab,
  SplitBranchNode,
  SplitDirection,
  SplitNode,
} from "./types.ts"

let idSeq = 0

export function createNodeId(prefix: "grp" | "br" | "tab"): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export function normalizeSizes(sizes: number[], count: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [100]
  if (sizes.length !== count) {
    const even = 100 / count
    return Array.from({ length: count }, () => even)
  }
  const positive = sizes.map((n) => (Number.isFinite(n) && n > 0 ? n : 1))
  const total = positive.reduce((sum, n) => sum + n, 0)
  if (total <= 0) {
    const even = 100 / count
    return Array.from({ length: count }, () => even)
  }
  return positive.map((n) => (n / total) * 100)
}

export function listGroups(root: SplitNode | null): EditorGroupNode[] {
  if (!root) return []
  if (root.type === "group") return [root]
  return root.children.flatMap(listGroups)
}

export function listAllTabs(root: SplitNode | null): Array<{ groupId: string; tab: EditorTab }> {
  return listGroups(root).flatMap((group) => group.tabs.map((tab) => ({ groupId: group.id, tab })))
}

export function findGroup(root: SplitNode | null, groupId: string): EditorGroupNode | undefined {
  if (!root || !groupId) return undefined
  if (root.type === "group") return root.id === groupId ? root : undefined
  for (const child of root.children) {
    const found = findGroup(child, groupId)
    if (found) return found
  }
  return undefined
}

export function findTabLocation(
  root: SplitNode | null,
  tabId: string,
): { group: EditorGroupNode; tab: EditorTab; index: number } | undefined {
  if (!root || !tabId) return undefined
  for (const group of listGroups(root)) {
    const index = group.tabs.findIndex((tab) => tab.id === tabId)
    if (index >= 0) return { group, tab: group.tabs[index], index }
  }
  return undefined
}

export function findTabByResourceKey(
  root: SplitNode | null,
  resourceKey: string,
  preferredGroupId?: string,
): { group: EditorGroupNode; tab: EditorTab; index: number } | undefined {
  if (!root || !resourceKey) return undefined
  const groups = listGroups(root)
  if (preferredGroupId) {
    const preferred = groups.find((g) => g.id === preferredGroupId)
    if (preferred) {
      const idx = preferred.tabs.findIndex((t) => t.resourceKey === resourceKey)
      if (idx >= 0) return { group: preferred, tab: preferred.tabs[idx], index: idx }
    }
  }
  for (const group of groups) {
    const idx = group.tabs.findIndex((t) => t.resourceKey === resourceKey)
    if (idx >= 0) return { group, tab: group.tabs[idx], index: idx }
  }
  return undefined
}

export function mapGroups(
  root: SplitNode | null,
  updater: (group: EditorGroupNode) => EditorGroupNode,
): SplitNode | null {
  if (!root) return null
  if (root.type === "group") return updater(root)
  let changed = false
  const nextChildren = root.children.map((child) => {
    const next = mapGroups(child, updater)
    if (next !== child) changed = true
    return next!
  })
  return changed ? { ...root, children: nextChildren } : root
}

/**
 * Enforces tree invariants:
 * 1. Removes empty groups.
 * 2. Collapses single-child branches.
 * 3. Flattens nested branches sharing the same direction while preserving relative ratios.
 * 4. Normalizes branch size arrays to sum to 100.
 */
export function normalizeNode(node: SplitNode | null): SplitNode | null {
  if (!node) return null
  if (node.type === "group") {
    return node.tabs.length > 0 ? node : null
  }
  const rawSizes = normalizeSizes(node.sizes, node.children.length)
  const nextChildren: SplitNode[] = []
  const nextSizes: number[] = []

  for (let i = 0; i < node.children.length; i += 1) {
    const normalized = normalizeNode(node.children[i])
    if (!normalized) continue
    const weight = rawSizes[i] ?? 100 / node.children.length
    if (normalized.type === "branch" && normalized.direction === node.direction) {
      const childSizes = normalizeSizes(normalized.sizes, normalized.children.length)
      for (let j = 0; j < normalized.children.length; j += 1) {
        nextChildren.push(normalized.children[j])
        nextSizes.push((weight * childSizes[j]) / 100)
      }
    } else {
      nextChildren.push(normalized)
      nextSizes.push(weight)
    }
  }

  if (nextChildren.length === 0) return null
  if (nextChildren.length === 1) return nextChildren[0]

  const finalSizes = normalizeSizes(nextSizes, nextChildren.length)
  const unchanged =
    nextChildren.length === node.children.length &&
    nextChildren.every((child, idx) => child === node.children[idx]) &&
    finalSizes.length === node.sizes.length &&
    finalSizes.every((size, idx) => Math.abs(size - node.sizes[idx]) < 1e-6)
  if (unchanged) return node

  return {
    ...node,
    children: nextChildren,
    sizes: finalSizes,
  }
}

export function directionFromZone(zone: Exclude<DropZone, "center">): {
  direction: SplitDirection
  before: boolean
} {
  if (zone === "left") return { direction: "horizontal", before: true }
  if (zone === "right") return { direction: "horizontal", before: false }
  if (zone === "top") return { direction: "vertical", before: true }
  return { direction: "vertical", before: false }
}

/** Inserts a new group adjacent to `targetGroupId` in the given split direction. */
export function insertSplitGroup(
  root: SplitNode | null,
  targetGroupId: string,
  newGroup: EditorGroupNode,
  zone: Exclude<DropZone, "center">,
): SplitNode {
  if (!root) return newGroup
  const { direction, before } = directionFromZone(zone)

  const replace = (node: SplitNode): SplitNode => {
    if (node.type === "group") {
      if (node.id !== targetGroupId) return node
      const branch: SplitBranchNode = {
        id: createNodeId("br"),
        type: "branch",
        direction,
        sizes: [50, 50],
        children: before ? [newGroup, node] : [node, newGroup],
      }
      return branch
    }
    const directIndex = node.children.findIndex((c) => c.type === "group" && c.id === targetGroupId)
    if (directIndex >= 0 && node.direction === direction) {
      const sizes = normalizeSizes(node.sizes, node.children.length)
      const splitShare = sizes[directIndex] / 2
      const nextChildren = [...node.children]
      const nextSizes = [...sizes]
      nextSizes[directIndex] = splitShare
      const insertAt = before ? directIndex : directIndex + 1
      nextChildren.splice(insertAt, 0, newGroup)
      nextSizes.splice(insertAt, 0, splitShare)
      return {
        ...node,
        children: nextChildren,
        sizes: normalizeSizes(nextSizes, nextChildren.length),
      }
    }
    let changed = false
    const nextChildren = node.children.map((child) => {
      const updated = replace(child)
      if (updated !== child) changed = true
      return updated
    })
    return changed ? { ...node, children: nextChildren } : node
  }

  return normalizeNode(replace(root)) ?? newGroup
}

export function updateBranchSizes(
  root: SplitNode | null,
  branchId: string,
  sizes: number[],
): SplitNode | null {
  if (!root) return null
  if (root.type === "group") return root
  if (root.id === branchId) {
    return { ...root, sizes: normalizeSizes(sizes, root.children.length) }
  }
  let changed = false
  const nextChildren = root.children.map((child) => {
    const next = updateBranchSizes(child, branchId, sizes)
    if (next !== child) changed = true
    return next!
  })
  return changed ? { ...root, children: nextChildren } : root
}

export function equalizeBranchSizes(root: SplitNode | null, branchId: string): SplitNode | null {
  if (!root) return null
  if (root.type === "group") return root
  if (root.id === branchId) {
    const even = 100 / root.children.length
    return { ...root, sizes: root.children.map(() => even) }
  }
  let changed = false
  const nextChildren = root.children.map((child) => {
    const next = equalizeBranchSizes(child, branchId)
    if (next !== child) changed = true
    return next!
  })
  return changed ? { ...root, children: nextChildren } : root
}
