import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
export async function loadModule(entry, { fetch, stubs = {}, globals = {} } = {}) {
  const context = vm.createContext({ console, URL, URLSearchParams, Buffer, AbortController, AbortSignal, fetch, ...globals });
  const cache = new Map();
  function load(file) {
    if (!cache.has(file)) cache.set(file, loadUncached(file));
    return cache.get(file);
  }
  async function loadUncached(file) {
    if (Object.hasOwn(stubs, file)) {
      const exports = stubs[file];
      const module = new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
      }, { context, identifier: file });
      await module.link(() => { throw Error("Unexpected stub dependency"); });
      return module;
    }
    const source = await readFile(file, "utf8");
    const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
    } });
    const module = new vm.SourceTextModule(outputText, {
      context, identifier: file,
      initializeImportMeta(meta) { meta.url = new URL(`file:///${file.replaceAll("\\", "/")}`).href; },
    });
    await module.link((specifier) => {
      if (Object.hasOwn(stubs, specifier)) return load(specifier);
      const target = path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".ts"));
      return load(target);
    });
    return module;
  }
  const module = await load(path.join(root, entry));
  await module.evaluate();
  return module.namespace;
}

export const config = { registryBaseUrl: "https://registry.example", requestTimeoutMs: 1000, maxResponseBytes: 2048 };
export const packageData = { name: "@scope/example", version: "1.2.3", title: { zh: "示例", en: "Example" }, description: {}, category: "tool", official: false, verified: false, keywords: ["searchable"] };
export const indexData = { version: 1, registry: "https://registry.example", updatedAt: "2026-12-01T00:00:00Z", count: 1, packages: [packageData] };
export const json = (value, init) => new Response(JSON.stringify(value), { ...init, headers: { "content-type": "application/json", ...init?.headers } });
