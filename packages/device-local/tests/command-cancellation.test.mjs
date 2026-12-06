import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { runCommand } from "../dist/actions.js";

test("interrupting a running local command stops its child before it can finish", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "veloce-interrupt-"));
  const controller = new AbortController();
  try {
    await writeFile(path.join(root, "child.cjs"), [
      'require("node:fs").writeFileSync("started", String(process.pid));',
      'setTimeout(() => require("node:fs").writeFileSync("finished", "yes"), 5000);',
    ].join("\n"));
    const pending = runCommand({ workspace_path: root, command: "node child.cjs" }, controller.signal);
    const rejected = assert.rejects(pending, { name: "AbortError" });
    let pid;
    for (let i = 0; !pid && i < 100; i++) {
      pid = Number(await readFile(path.join(root, "started"), "utf8").catch(() => ""));
      if (!pid) await delay(25);
    }
    assert.ok(pid, "child must have started before interrupt");
    const stoppedAt = Date.now();
    controller.abort();
    await rejected;
    assert.ok(Date.now() - stoppedAt < 3000);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await assert.rejects(readFile(path.join(root, "finished")), { code: "ENOENT" });
  } finally {
    controller.abort();
    await rm(root, { recursive: true, force: true });
  }
});
