// Read-only comparison with the immutable pre-performance main; no remote calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
const base = "2b3bd7b1a632ff2daad945f25d2890945f0fa6cd";
const before = execFileSync(
  "git",
  ["show", base + ":90-System/workbench/lib/device-result-cache.ts"],
  { encoding: "utf8" },
);
async function moduleFor(source) {
  const result = await build(
    source
      ? {
          stdin: { contents: source, loader: "ts", resolveDir: process.cwd() },
          bundle: true,
          write: false,
          format: "esm",
          platform: "node",
        }
      : {
          entryPoints: ["lib/device-result-cache.ts"],
          bundle: true,
          write: false,
          format: "esm",
          platform: "node",
        },
  );
  return import(
    "data:text/javascript;base64," +
      Buffer.from(result.outputFiles[0].contents).toString("base64")
  );
}
const oldCache = await moduleFor(before),
  newCache = await moduleFor();
function measure(cache) {
  const stored = {},
    account = "11111111-1111-4111-8111-111111111111";
  Object.defineProperties(stored, {
    getItem: { value: (key) => stored[key] ?? null },
    setItem: { value: (key, value) => (stored[key] = value) },
    removeItem: { value: (key) => delete stored[key] },
  });
  const target = new EventTarget();
  target.localStorage = stored;
  globalThis.window = target;
  for (let i = 0; i < 20; i++)
    cache.writeDeviceResult(account, "row:" + i, {
      index: i,
      body: "x".repeat(19000),
    });
  for (let i = 0; i < 1000; i++) stored["unrelated:" + i] = "not JSON";
  const counts = { scans: 0, reads: 0, parses: 0, encodes: 0 },
    parse = JSON.parse,
    Encoder = globalThis.TextEncoder;
  target.localStorage = new Proxy(Object.create(stored), {
    ownKeys() {
      counts.scans++;
      return Reflect.ownKeys(stored);
    },
    getOwnPropertyDescriptor(_t, key) {
      const d = Object.getOwnPropertyDescriptor(stored, key);
      return d ? { ...d, configurable: true } : undefined;
    },
    get(_t, key) {
      return key === "getItem"
        ? (name) => {
            counts.reads++;
            return stored.getItem(name);
          }
        : stored[key];
    },
  });
  JSON.parse = (...args) => {
    counts.parses++;
    return parse(...args);
  };
  globalThis.TextEncoder = class extends Encoder {
    encode(value) {
      counts.encodes++;
      return super.encode(value);
    }
  };
  const start = performance.now();
  try {
    for (let i = 0; i < 200; i++)
      assert.equal(cache.readDeviceResult(account, "row:10").index, 10);
    return { ...counts, iterations: 200, ms: performance.now() - start };
  } finally {
    JSON.parse = parse;
    globalThis.TextEncoder = Encoder;
  }
}
test("single-key cache reads avoid global scans and unrelated parse/UTF-8 work", () => {
  const original = globalThis.window;
  try {
    const baseline = measure(oldCache),
      candidate = measure(newCache);
    assert.equal(candidate.scans, 0);
    assert.equal(candidate.reads, 200);
    assert.equal(candidate.parses, 200);
    assert.equal(candidate.encodes, 200);
    assert.ok(baseline.reads > candidate.reads);
    console.log(
      "DEVICE_CACHE_PERFORMANCE",
      JSON.stringify({ base, baseline, candidate }),
    );
  } finally {
    globalThis.window = original;
  }
});
