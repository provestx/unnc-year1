import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-device-cache-"));
await build({
  entryPoints: ["lib/device-result-cache.ts"],
  outfile: temp + "/cache.mjs",
  platform: "node",
  format: "esm",
  bundle: true,
});
const cache = await import(pathToFileURL(temp + "/cache.mjs"));
const A = "11111111-1111-4111-8111-111111111111",
  B = "22222222-2222-4222-8222-222222222222";
function setup(t) {
  const old = globalThis.window,
    oldCustomEvent = globalThis.CustomEvent;
  const target = new EventTarget();
  const values = {};
  Object.defineProperties(values, {
    getItem: { value: (key) => values[key] ?? null },
    setItem: {
      value: (key, value) => {
        values[key] = value;
      },
    },
    removeItem: {
      value: (key) => {
        delete values[key];
      },
    },
  });
  target.localStorage = values;
  globalThis.window = target;
  globalThis.CustomEvent = class extends Event {
    constructor(type, options) {
      super(type);
      this.detail = options?.detail;
    }
  };
  t.after(() => {
    cache.clearResultQueries();
    globalThis.window = old;
    globalThis.CustomEvent = oldCustomEvent;
  });
  return values;
}
test("device results isolate accounts, expire, reject damaged records and refuse credentials", (t) => {
  const storage = setup(t);
  cache.writeDeviceResult(A, "tasks:rows", [{ title: "confirmed" }]);
  assert.deepEqual(cache.readDeviceResult(A, "tasks:rows"), [
    { title: "confirmed" },
  ]);
  assert.equal(cache.readDeviceResult(B, "tasks:rows"), null);
  cache.writeDeviceResult(A, "bad", { csrfToken: "private" });
  assert.equal(cache.readDeviceResult(A, "bad"), null);
  const key = Object.keys(storage)[0];
  const entry = JSON.parse(storage[key]);
  entry.savedAt -= 30 * 60 * 1000;
  storage[key] = JSON.stringify(entry);
  assert.equal(cache.readDeviceResult(A, "tasks:rows"), null);
  storage[key] = "{broken";
  assert.equal(cache.readDeviceResult(A, "tasks:rows"), null);
});
test("device cache stays bounded and storage failures never block results", (t) => {
  const storage = setup(t);
  for (let i = 0; i < 25; i++) cache.writeDeviceResult(A, "result:" + i, { i });
  assert.equal(Object.keys(storage).length, 20);
  cache.writeDeviceResult(A, "unicode-huge", "中".repeat(23000));
  assert.equal(cache.readDeviceResult(A, "unicode-huge"), null);
  cache.writeDeviceResult(A, "huge", "x".repeat(65000 * 2));
  assert.equal(cache.readDeviceResult(A, "huge"), null);
  Object.defineProperty(window, "localStorage", {
    get() {
      throw Error("disabled");
    },
  });
  assert.doesNotThrow(() => cache.writeDeviceResult(A, "result", 1));
  assert.equal(cache.readDeviceResult(A, "result"), null);
});
test("same-key GET is shared, background refresh targets loaded dependencies and preserves content on failure", async (t) => {
  setup(t);
  let calls = 0,
    release,
    version = 1;
  const shown = [];
  cache.registerResultQuery(
    A,
    "tasks:rows",
    () => {
      calls++;
      return new Promise((resolve) => {
        release = () => resolve({ version });
      });
    },
    (value) => shown.push(value),
  );
  const a = cache.refreshResultQuery(A, "tasks:rows"),
    b = cache.refreshResultQuery(A, "tasks:rows");
  await Promise.resolve();
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 1);
  let unrelated = 0;
  cache.registerResultQuery(A, "reports:one", async () => {
    unrelated++;
  });
  version = 2;
  cache.revalidateResultQueries(A, ["tasks:"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 2);
  assert.equal(unrelated, 0);
  assert.deepEqual(shown.at(-1), { version: 2 });
  cache.registerResultQuery(A, "tasks:rows", async () => {
    throw Error("offline");
  });
  await assert.rejects(cache.refreshResultQuery(A, "tasks:rows"));
  assert.deepEqual(shown.at(-1), { version: 2 });
});
test("invalidated and logged-out reads cannot repopulate device cache; deletion removes matching results", async (t) => {
  setup(t);
  let resolve;
  cache.registerResultQuery(
    A,
    "materials:one",
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = cache.refreshResultQuery(A, "materials:one");
  await Promise.resolve();
  cache.clearResultQueries(A);
  resolve({ materialVersionId: "removed" });
  await pending;
  assert.equal(cache.readDeviceResult(A, "materials:one"), null);
  cache.writeDeviceResult(A, "materials:one", { materialVersionId: "removed" });
  cache.writeDeviceResult(A, "tasks:one", { id: "kept" });
  cache.removeResourceResults(A, "removed");
  assert.equal(cache.readDeviceResult(A, "materials:one"), null);
  assert.deepEqual(cache.readDeviceResult(A, "tasks:one"), { id: "kept" });
  cache.registerResultQuery(
    A,
    "reports:removed",
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const late = cache.refreshResultQuery(A, "reports:removed");
  await Promise.resolve();
  cache.removeResourceResults(A, "removed");
  resolve({ id: "removed" });
  await late;
  assert.equal(cache.readDeviceResult(A, "reports:removed"), null);
  // Keep the registered list reader available to refresh its remaining rows.
  cache.registerResultQuery(A, "reports:removed", async () => ({
    id: "remaining",
  }));
  await cache.refreshResultQuery(A, "reports:removed");
  assert.deepEqual(cache.readDeviceResult(A, "reports:removed"), {
    id: "remaining",
  });
});
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
