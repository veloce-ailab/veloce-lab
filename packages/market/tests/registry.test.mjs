import assert from "node:assert/strict";
import { test } from "node:test";
import { config, indexData, json, loadModule, packageData } from "./harness.mjs";

test("registry index is fetched once from the configured path and keeps missing optional fields usable", async () => {
  const calls = [];
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async (...args) => { calls.push(args); return json(indexData); } });
  const result = await createRegistryClient(config).list();
  assert.equal(result.count, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.packages[0].description)), {});
  assert.equal(calls[0][0], "https://registry.example/index.json");
  assert.equal(calls[0][1].redirect, "error");
  assert.deepEqual(Object.keys(calls[0][1].headers), ["accept"]);
});

test("scoped detail names are encoded and package URLs/traversal are rejected without fetch", async () => {
  const calls = [];
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async (url) => { calls.push(url); return json(packageData); } });
  const client = createRegistryClient(config);
  assert.equal((await client.detail("@scope/example")).name, packageData.name);
  assert.equal(calls[0], "https://registry.example/v1/packages/%40scope%2Fexample");
  for (const name of ["", "..", "@scope/..", "../secret", "https://example.com", "pkg?name=x", "pkg#x", "a\\b", "a%2fb", "-flag", "a".repeat(215)]) {
    await assert.rejects(client.detail(name), (error) => error.status === 400);
  }
  assert.equal(calls.length, 1);
});

test("registry preserves explicit tags while accepting indexes that only provide keywords", async () => {
  const { parsePackage } = await loadModule("src/registry.ts");
  const parsed = parsePackage({ ...packageData, tags: ["AI", 12, "chat"] });
  assert.deepEqual(Array.from(parsed.tags), ["AI", "chat"]);
  assert.equal(parsePackage(packageData).tags, undefined);
});

test("upstream 404 remains distinct from server failure, and failures are not cached", async () => {
  const responses = [json({}, { status: 404 }), json({}, { status: 500 }), json(packageData)];
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async () => responses.shift() });
  const client = createRegistryClient(config);
  await assert.rejects(client.detail(packageData.name), (error) => error.status === 404);
  await assert.rejects(client.detail(packageData.name), (error) => error.status === 502);
  assert.equal((await client.detail(packageData.name)).name, packageData.name);
});

test("bad JSON, invalid index shape, and mismatched detail identity are rejected", async () => {
  const responses = [new Response("<html>bad gateway</html>"), json({ packages: [] }), json({ ...indexData, packages: [{ name: "x" }] }), json({ ...packageData, name: "different-package" })];
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async () => responses.shift() });
  const client = createRegistryClient(config);
  for (let i = 0; i < 3; i++) await assert.rejects(client.list(), (error) => error.status === 502);
  await assert.rejects(client.detail(packageData.name), (error) => error.status === 502);
});

test("streaming response limit cancels the body without buffering the rest", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(800)); },
    cancel() { cancelled = true; },
  });
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async () => new Response(body) });
  await assert.rejects(createRegistryClient({ ...config, maxResponseBytes: 1024 }).list(), (error) => error.status === 502 && /too large/.test(error.message));
  assert.equal(cancelled, true);
});

test("declared oversized body is cancelled before reading", async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async () => new Response(body, { headers: { "content-length": "9000" } }) });
  await assert.rejects(createRegistryClient(config).list(), (error) => error.status === 502);
  assert.equal(cancelled, true);
});

test("request timeout aborts the network operation", async () => {
  let aborted = false;
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  // AbortSignal.timeout is unref'ed; keep the test alive until its deadline.
  const keepAlive = setTimeout(() => {}, 1500);
  try { await assert.rejects(createRegistryClient(config).list(), (error) => error.status === 502); }
  finally { clearTimeout(keepAlive); }
  assert.equal(aborted, true);
});

test("plugin disposal aborts pending requests and disallows subsequent calls", async () => {
  let signal;
  const { createRegistryClient } = await loadModule("src/registry.ts", { fetch: async (_url, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  const client = createRegistryClient(config);
  const pending = client.list();
  client.dispose();
  await assert.rejects(pending, (error) => error.status === 503);
  assert.equal(signal.aborted, true);
  await assert.rejects(client.list(), (error) => error.status === 503);
});

test("registry config refuses unsafe protocols, embedded credentials and query URLs", async () => {
  const { createRegistryClient } = await loadModule("src/registry.ts");
  for (const registryBaseUrl of ["file:///tmp/index", "https://user:secret@example.com", "https://example.com?q=x", "https://example.com#fragment"]) {
    assert.throws(() => createRegistryClient({ ...config, registryBaseUrl }));
  }
});
