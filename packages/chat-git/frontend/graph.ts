export interface GitGraphCommitInput {
  hash: string;
  parents: string[];
  is_head?: boolean;
  is_outgoing?: boolean;
}

export interface GitGraphEdge {
  fromCol: number;
  toCol: number;
  color: string;
}

export interface GitGraphLaneLine {
  col: number;
  color: string;
}

export interface GitGraphRowLayout {
  hash: string;
  col: number;
  color: string;
  isMerge: boolean;
  isHead: boolean;
  isOutgoing: boolean;
  /** Whether a vertical line enters this node from the top of the row. */
  hasTopLine: boolean;
  /** Extra columns that converge into this node from the top half of the row. */
  inEdges: GitGraphEdge[];
  /** Edges leaving this node toward its parents in the bottom half of the row. */
  outEdges: GitGraphEdge[];
  /** Active lanes that pass straight through this row without touching the node. */
  passThrough: GitGraphLaneLine[];
  /** Active lanes exiting the bottom of this row (used for expanded commit details). */
  continuationLanes: GitGraphLaneLine[];
}

export interface GitGraphLayout {
  rows: GitGraphRowLayout[];
  maxLanes: number;
}

// VS Code Source Control Graph inspired high-contrast lane palette
export const GIT_GRAPH_PALETTE = [
  "#38bdf8", // sky blue (main rail)
  "#f59e0b", // amber / gold
  "#ec4899", // magenta / pink
  "#a855f7", // purple
  "#14b8a6", // teal
  "#f97316", // orange
  "#22c55e", // green
  "#6366f1", // indigo
] as const;

interface ActiveLane {
  hash: string;
  colorIdx: number;
}

function colorAt(index: number): string {
  return GIT_GRAPH_PALETTE[index % GIT_GRAPH_PALETTE.length];
}

function allocateLane(
  lanes: Array<ActiveLane | null>,
  minCol = 0,
  forbidden?: Set<number>,
): number {
  for (let i = Math.max(0, minCol); i < lanes.length; i += 1) {
    if (lanes[i] === null && !forbidden?.has(i)) return i;
  }
  while (lanes.length < minCol) {
    lanes.push(null);
  }
  lanes.push(null);
  return lanes.length - 1;
}

function trimTrailingNulls(lanes: Array<ActiveLane | null>): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
  }
}

export function computeGitGraphLayout(
  commits: GitGraphCommitInput[],
): GitGraphLayout {
  const lanes: Array<ActiveLane | null> = [];
  let nextColorIdx = 0;
  let maxLanes = 1;
  const rows: GitGraphRowLayout[] = [];

  for (const commit of commits) {
    const matchingCols: number[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (lanes[i]?.hash === commit.hash) matchingCols.push(i);
    }

    let col: number;
    let colorIdx: number;
    let hasTopLine = false;
    const inEdges: GitGraphEdge[] = [];

    const releasedInRow = new Set<number>();

    if (matchingCols.length > 0) {
      col = matchingCols[0];
      colorIdx = lanes[col]!.colorIdx;
      hasTopLine = true;
      for (let i = 1; i < matchingCols.length; i += 1) {
        const mergeCol = matchingCols[i];
        const mergeLane = lanes[mergeCol]!;
        inEdges.push({
          fromCol: mergeCol,
          toCol: col,
          color: colorAt(mergeLane.colorIdx),
        });
        lanes[mergeCol] = null;
        releasedInRow.add(mergeCol);
      }
    } else {
      col = allocateLane(lanes);
      colorIdx = nextColorIdx;
      nextColorIdx += 1;
    }

    // Record lanes passing straight through this row before mutating for parents
    const passThrough: GitGraphLaneLine[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      if (i === col) continue;
      const lane = lanes[i];
      if (lane) {
        passThrough.push({ col: i, color: colorAt(lane.colorIdx) });
      }
    }

    const outEdges: GitGraphEdge[] = [];
    const parents = commit.parents ?? [];

    if (parents.length === 0) {
      lanes[col] = null;
    } else {
      // First parent stays in current lane unless an earlier (leftmost) lane already tracks it
      const firstParent = parents[0];
      const existingFirstCol = lanes.findIndex(
        (lane, idx) => idx < col && lane?.hash === firstParent,
      );
      if (existingFirstCol >= 0) {
        lanes[col] = null;
        releasedInRow.add(col);
        outEdges.push({
          fromCol: col,
          toCol: existingFirstCol,
          color: colorAt(colorIdx),
        });
      } else {
        lanes[col] = { hash: firstParent, colorIdx };
        outEdges.push({
          fromCol: col,
          toCol: col,
          color: colorAt(colorIdx),
        });
      }

      // Secondary parents (merge commits) branch out to existing or newly allocated lanes to the right
      for (let p = 1; p < parents.length; p += 1) {
        const parentHash = parents[p];
        const existingCol = lanes.findIndex((lane) => lane?.hash === parentHash);
        if (existingCol >= 0) {
          const targetLane = lanes[existingCol]!;
          outEdges.push({
            fromCol: col,
            toCol: existingCol,
            color: colorAt(targetLane.colorIdx),
          });
        } else {
          const newCol = allocateLane(lanes, col + 1, releasedInRow);
          const branchColorIdx = nextColorIdx;
          nextColorIdx += 1;
          lanes[newCol] = { hash: parentHash, colorIdx: branchColorIdx };
          outEdges.push({
            fromCol: col,
            toCol: newCol,
            color: colorAt(branchColorIdx),
          });
        }
      }
    }

    trimTrailingNulls(lanes);

    const continuationLanes: GitGraphLaneLine[] = [];
    for (let i = 0; i < lanes.length; i += 1) {
      const lane = lanes[i];
      if (lane) {
        continuationLanes.push({ col: i, color: colorAt(lane.colorIdx) });
      }
    }

    const rowPeak = Math.max(
      col + 1,
      lanes.length,
      ...inEdges.map((e) => Math.max(e.fromCol, e.toCol) + 1),
      ...outEdges.map((e) => Math.max(e.fromCol, e.toCol) + 1),
      ...passThrough.map((l) => l.col + 1),
    );
    if (rowPeak > maxLanes) maxLanes = rowPeak;

    rows.push({
      hash: commit.hash,
      col,
      color: colorAt(colorIdx),
      isMerge: parents.length > 1,
      isHead: Boolean(commit.is_head),
      isOutgoing: Boolean(commit.is_outgoing),
      hasTopLine,
      inEdges,
      outEdges,
      passThrough,
      continuationLanes,
    });
  }

  return { rows, maxLanes };
}
