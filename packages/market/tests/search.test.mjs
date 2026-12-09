import assert from "node:assert/strict";
import test from "node:test";
import { loadModule, packageData } from "./harness.mjs";

const { filterPackages } = await loadModule("frontend/model.ts");
const packages = [
  { ...packageData, name: "@scope/chat-ai", title: { en: "Smart Chat", zh: "智能聊天" }, author: "Example Team", tags: ["AI", "machine learning"], downloadsMonthly: 2000, installed: true, updateAvailable: true },
  { ...packageData, name: "@scope/chat-tools", title: { en: "Chat Tools" }, keywords: ["ai"], category: "chat", official: true, downloadsMonthly: 50 },
  { ...packageData, name: "@scope/zero", tags: ["ai"], downloadsMonthly: 0 },
  { ...packageData, name: "@scope/unknown", tags: ["ai"] },
];
const search = (query, category = "", source = "", status = "") =>
  Array.from(filterPackages(packages, query, category, source, status), item => item.name);

test("text, tags, numeric qualifiers and dropdowns combine with AND", () => {
  assert.deepEqual(search("chat tags:AI downloads:>1000", "tool", "community", "updates"), ["@scope/chat-ai"]);
  assert.deepEqual(search("chat tags:ai", "chat", "official"), ["@scope/chat-tools"]);
  assert.deepEqual(search("chat tags:missing"), []);
  assert.deepEqual(search("tags:ai", "", "", "downloaded"), ["@scope/chat-ai"]);
});

test("tag aliases match exact tags or keywords, with quoted values", () => {
  for (const field of ["tag", "tags", "keyword", "keywords"]) {
    assert.deepEqual(search(`${field}:ai downloads:>0`), ["@scope/chat-ai", "@scope/chat-tools"]);
  }
  assert.deepEqual(search('tags:"machine learning"'), ["@scope/chat-ai"]);
  assert.deepEqual(search("tag:a"), []);
  assert.deepEqual(search("tags:ai tags:searchable downloads:>0"), ["@scope/chat-ai"]);
});

test("numeric filters support comparisons, inclusive ranges and real zero counts", () => {
  for (const [query, expected] of [
    ["downloads:2000", ["@scope/chat-ai"]],
    ["downloads:=50", ["@scope/chat-tools"]],
    ["downloads:<2000 downloads:>0", ["@scope/chat-tools"]],
    ["downloads:<50", ["@scope/zero"]],
    ["downloads:>=2000", ["@scope/chat-ai"]],
    ["downloads:<=50", ["@scope/chat-tools", "@scope/zero"]],
    ["downloads:0", ["@scope/zero"]],
    ["downloads:50..2000", ["@scope/chat-ai", "@scope/chat-tools"]],
  ]) assert.deepEqual(search(query), expected, query);
  assert.equal(search("downloads:>=0").includes("@scope/unknown"), false);
});

test("invalid numeric filters never silently broaden the search", () => {
  for (const query of ["downloads:", "downloads:many", "downloads:>=", "downloads:-1", "downloads:500..100", "downloads:1.5", "tags:"]) {
    assert.deepEqual(search(query), [], query);
  }
});

test("text remains case insensitive and searchable across translations, tags and authors", () => {
  assert.deepEqual(search("智能"), ["@scope/chat-ai"]);
  assert.deepEqual(search('"SMART CHAT"'), ["@scope/chat-ai"]);
  assert.deepEqual(search('author:"EXAMPLE TEAM" name:chat category:tool source:community'), ["@scope/chat-ai"]);
  assert.deepEqual(search("source:official"), ["@scope/chat-tools"]);
  assert.deepEqual(search("source:unknown"), []);
  assert.deepEqual(search("machine"), ["@scope/chat-ai"]);
  assert.deepEqual(search("   "), packages.map(item => item.name));
});
