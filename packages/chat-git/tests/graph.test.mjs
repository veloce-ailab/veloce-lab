import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { computeGitGraphLayout, GIT_GRAPH_PALETTE } from "../frontend/graph.ts";

test("mainline stays on col 0 (blue) for real repo topo-order history", () => {
  const raw = execFileSync(
    "git",
    ["log", "--topo-order", "-n", "20", "--format=%H%x1f%P%x1f%s"],
    { encoding: "utf8" },
  );
  const commits = raw
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line, index) => {
      const [hash, parentsRaw = "", subject = ""] = line.split("\x1f");
      return {
        hash,
        parents: parentsRaw.split(" ").filter(Boolean),
        subject,
        is_head: index === 0,
      };
    });

  const layout = computeGitGraphLayout(commits);
  assert.ok(layout.maxLanes >= 3, `expected >= 3 parallel lanes, got ${layout.maxLanes}`);

  // Walk first-parent mainline from HEAD and verify every mainline commit stays on col 0 with blue
  const byHash = new Map(commits.map((c, idx) => [c.hash, { commit: c, row: layout.rows[idx] }]));
  let cur = commits[0]?.hash;
  let checked = 0;
  while (cur && byHash.has(cur)) {
    const entry = byHash.get(cur);
    assert.equal(
      entry.row.col,
      0,
      `mainline commit ${cur.slice(0, 7)} (${entry.commit.subject}) drifted to col ${entry.row.col}`,
    );
    assert.equal(
      entry.row.color,
      GIT_GRAPH_PALETTE[0],
      `mainline commit ${cur.slice(0, 7)} lost mainline blue color`,
    );
    cur = entry.commit.parents[0];
    checked += 1;
  }
  assert.ok(checked >= 5, `expected to verify >= 5 mainline commits, checked ${checked}`);
});
