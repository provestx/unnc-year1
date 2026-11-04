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
test("latest workspace lookup chooses the most recent valid unexpired shell", (t) => {
  const storage = setup(t);
  cache.writeDeviceResult(A, "tasks:workspace", { account: A });
  cache.writeDeviceResult(B, "tasks:workspace", { account: B });
  const nameA = `unnc:device-result:v2:${A}:tasks:workspace`;
  const nameB = `unnc:device-result:v2:${B}:tasks:workspace`;
  const older = JSON.parse(storage[nameA]);
  older.savedAt -= 1000;
  storage[nameA] = JSON.stringify(older);
  assert.equal(cache.latestDeviceResultOwner("tasks:workspace"), B);
  const expired = JSON.parse(storage[nameB]);
  expired.savedAt -= 31 * 60 * 1000;
  storage[nameB] = JSON.stringify(expired);
  assert.equal(cache.latestDeviceResultOwner("tasks:workspace"), A);
  storage[nameA] = "{broken";
  assert.equal(cache.latestDeviceResultOwner("tasks:workspace"), null);
});
test("write start fences caches without notifying legacy completion listeners", (t) => {
  setup(t);
  const started = [],
    completed = [];
  window.addEventListener("workbench-private-write-start", (event) =>
    started.push(event.detail),
  );
  window.addEventListener("workbench-private-write", (event) =>
    completed.push(event.detail),
  );
  cache.writeDeviceResult(A, "tasks:rows", [{ title: "before" }]);
  cache.invalidatePrivateReads(A, ["tasks:"], { deferRefresh: true });
  assert.equal(cache.readDeviceResult(A, "tasks:rows"), null);
  assert.equal(started.length, 1);
  assert.equal(completed.length, 0);
  cache.invalidatePrivateReads(A, ["tasks:"]);
  assert.equal(completed.length, 1);
  assert.deepEqual(completed[0].prefixes, ["tasks:"]);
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
  let removalReads = 0;
  cache.registerResultQuery(A, "reports:removed", () =>
    ++removalReads > 1
      ? Promise.resolve({ id: "remaining" })
      : new Promise((done) => {
          resolve = done;
        }),
  );
  const late = cache.refreshResultQuery(A, "reports:removed");
  await Promise.resolve();
  cache.removeResourceResults(A, "removed");
  resolve({ id: "removed" });
  await late;
  assert.deepEqual(cache.readDeviceResult(A, "reports:removed"), {
    id: "remaining",
  });
  assert.equal(removalReads, 2);
  // Keep the registered list reader available to refresh its remaining rows.
  cache.registerResultQuery(A, "reports:removed", async () => ({
    id: "remaining",
  }));
  await cache.refreshResultQuery(A, "reports:removed");
  assert.deepEqual(cache.readDeviceResult(A, "reports:removed"), {
    id: "remaining",
  });
});
for (const outcome of ["200", "409", "503", "lost-response"]) {
  test(`private write ${outcome} fences old GET and reconciles only a fresh read`, async (t) => {
    setup(t);
    const shown = [];
    let release,
      reads = 0;
    cache.registerResultQuery(
      A,
      "materials:library",
      () =>
        ++reads === 1
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Promise.resolve(["fresh-server-state"]),
      (value) => shown.push(value),
    );
    const pending = cache.refreshResultQuery(A, "materials:library");
    await Promise.resolve();
    cache.invalidatePrivateReads(A, ["materials:"]);
    cache.invalidatePrivateReads(A, ["materials:"]);
    cache.revalidateResultQueries(A, ["materials:"]);
    release(["old-before-write"]);
    assert.deepEqual(await pending, ["fresh-server-state"]);
    assert.deepEqual(shown, [["fresh-server-state"]]);
    assert.deepEqual(cache.readDeviceResult(A, "materials:library"), [
      "fresh-server-state",
    ]);
    assert.equal(reads, 2);
  });
}
test("continuous invalidation has one shared three-read budget and never publishes superseded values", async (t) => {
  setup(t);
  let reads = 0;
  const shown = [];
  cache.registerResultQuery(
    A,
    "courses:catalog",
    async () => {
      reads++;
      cache.invalidatePrivateReads(A, ["courses:"]);
      cache.revalidateResultQueries(A, ["courses:"]);
      return ["superseded"];
    },
    (value) => shown.push(value),
  );
  await assert.rejects(
    cache.refreshResultQuery(A, "courses:catalog"),
    /superseded/,
  );
  assert.equal(reads, 3);
  assert.deepEqual(shown, []);
  assert.equal(cache.readDeviceResult(A, "courses:catalog"), null);
});
test("epochs survive clear-all even without registered queries; old protocol entries are not reused", (t) => {
  const storage = setup(t);
  const before = cache.deviceReadEpoch(B);
  cache.clearDeviceResults();
  assert.ok(cache.deviceReadEpoch(B) > before);
  storage["unnc:device-result:v1:" + A + ":courses:catalog"] = JSON.stringify({
    accountId: A,
    key: "courses:catalog",
    savedAt: Date.now(),
    value: ["unbound-old-data"],
  });
  assert.equal(cache.readDeviceResult(A, "courses:catalog"), null);
  assert.equal(
    Object.keys(storage).some((key) =>
      key.startsWith("unnc:device-result:v1:"),
    ),
    false,
  );
});
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
test("grant activation rejects old device scopes and fences header-valid bodies still being parsed", async (t) => {
  setup(t);
  cache.activateDeviceReadScope(A, "G1");
  cache.writeDeviceResult(A, "courses:catalog", ["confirmed-G1"]);
  let release;
  const shown = [];
  cache.registerResultQuery(
    A,
    "courses:catalog",
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    (value) => shown.push(value),
  );
  const pending = cache.refreshResultQuery(A, "courses:catalog");
  await Promise.resolve();
  cache.activateDeviceReadScope(A, "G2");
  release(["old-body-G1"]);
  assert.equal(await pending, null);
  assert.deepEqual(shown, []);
  assert.equal(cache.readDeviceResult(A, "courses:catalog"), null);
  cache.writeDeviceResult(A, "courses:catalog", ["confirmed-G2"]);
  cache.activateDeviceReadScope(A, "G2");
  assert.deepEqual(cache.readDeviceResult(A, "courses:catalog"), [
    "confirmed-G2",
  ]);
});
test("disabled storage does not block scope activation or weaken its read epoch", (t) => {
  setup(t);
  const before = cache.deviceReadEpoch(A);
  Object.defineProperty(window, "localStorage", {
    get() {
      throw Error("SecurityError");
    },
  });
  assert.doesNotThrow(() =>
    cache.activateDeviceReadScope(A, "storage-blocked-grant"),
  );
  assert.ok(cache.deviceReadEpoch(A) > before);
  assert.equal(cache.readDeviceResult(A, "courses:catalog"), null);
});

test("account clearing removes review retry and preference records without touching another account", (t) => {
  const storage = setup(t);
  for (const owner of [A, B]) {
    storage.setItem(
      `learning:review-open:v1:${owner}:session:answer`,
      "pending",
    );
    storage.setItem(`learning:review-preferences:v1:${owner}`, "pending");
  }
  cache.clearDeviceResults(A);
  assert.equal(
    storage.getItem(`learning:review-open:v1:${A}:session:answer`),
    null,
  );
  assert.equal(storage.getItem(`learning:review-preferences:v1:${A}`), null);
  assert.equal(
    storage.getItem(`learning:review-open:v1:${B}:session:answer`),
    "pending",
  );
  assert.equal(
    storage.getItem(`learning:review-preferences:v1:${B}`),
    "pending",
  );
});

test("a superseded GET that rejects after write settlement still performs one fresh read", async (t) => {
  setup(t);
  let calls = 0,
    rejectFirst;
  const shown = [];
  cache.registerResultQuery(
    A,
    "courses:catalog",
    () => {
      calls++;
      return calls === 1
        ? new Promise((_resolve, reject) => {
            rejectFirst = reject;
          })
        : Promise.resolve(["fresh"]);
    },
    (value) => shown.push(value),
  );
  const old = cache.refreshResultQuery(A, "courses:catalog");
  await Promise.resolve();
  cache.invalidatePrivateReads(A, ["courses:"], { deferRefresh: true });
  cache.invalidatePrivateReads(A, ["courses:"]);
  cache.revalidateResultQueries(A, ["courses:"]);
  rejectFirst(new Error("aborted after settlement"));
  assert.deepEqual(await old, ["fresh"]);
  assert.deepEqual(shown, [["fresh"]]);
  assert.equal(calls, 2);
});

test("replacing an aborted course loader retries with the new loader, while unmount alone does not", async (t) => {
  setup(t);
  let rejectOld,
    calls = 0;
  const unsubscribe = cache.registerResultQuery(A, "courses:catalog", () => {
    calls++;
    return new Promise((_resolve, reject) => {
      rejectOld = reject;
    });
  });
  const pending = cache.refreshResultQuery(A, "courses:catalog");
  await Promise.resolve();
  unsubscribe();
  cache.registerResultQuery(
    A,
    "courses:catalog",
    async () => {
      calls++;
      return ["new scope"];
    },
    undefined,
    { supersedePending: true },
  );
  rejectOld(Error("old loader aborted"));
  assert.deepEqual(await pending, ["new scope"]);
  assert.equal(calls, 2);

  let rejectUnmount;
  const dispose = cache.registerResultQuery(A, "courses:other", () => {
    calls++;
    return new Promise((_resolve, reject) => {
      rejectUnmount = reject;
    });
  });
  const unmounted = cache.refreshResultQuery(A, "courses:other");
  await Promise.resolve();
  dispose();
  rejectUnmount(Error("unmounted"));
  await assert.rejects(unmounted, /unmounted/);
  assert.equal(calls, 3);
});

test("permission failure discards only the current loader and epoch", (t) => {
  setup(t);
  const discarded = [];
  window.addEventListener("workbench-result-discarded", (event) =>
    discarded.push(event.detail),
  );
  const old = async () => ["old"],
    current = async () => ["current"];
  cache.registerResultQuery(A, "courses:catalog", old);
  cache.writeDeviceResult(A, "courses:catalog", ["old"]);
  const epoch = cache.deviceReadEpoch(A);
  cache.registerResultQuery(A, "courses:catalog", current);
  assert.equal(
    cache.discardResultQuery(A, "courses:catalog", old, epoch),
    false,
  );
  assert.deepEqual(cache.readDeviceResult(A, "courses:catalog"), ["old"]);
  assert.equal(
    cache.discardResultQuery(A, "courses:catalog", current, epoch),
    true,
  );
  assert.equal(cache.readDeviceResult(A, "courses:catalog"), null);
  assert.deepEqual(discarded, [
    { accountId: A, key: "courses:catalog", epoch },
  ]);
  cache.invalidatePrivateReads(A, ["courses:"], { deferRefresh: true });
  assert.equal(
    cache.discardResultQuery(A, "courses:catalog", current, epoch),
    false,
  );
});

test("single-key reads never enumerate or parse unrelated device records", (t) => {
  const storage = setup(t);
  cache.writeDeviceResult(A, "target", { confirmed: true });
  for (let i = 0; i < 1000; i++) storage["unrelated:" + i] = "{broken";
  let scans = 0,
    reads = 0;
  window.localStorage = new Proxy(Object.create(storage), {
    ownKeys() {
      scans++;
      return Reflect.ownKeys(storage);
    },
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Object.getOwnPropertyDescriptor(storage, key);
      return descriptor ? { ...descriptor, configurable: true } : undefined;
    },
    get(_target, key) {
      if (key === "getItem")
        return (name) => {
          reads++;
          return storage.getItem(name);
        };
      return Reflect.get(storage, key);
    },
  });
  assert.deepEqual(cache.readDeviceResult(A, "target"), { confirmed: true });
  assert.equal(scans, 0);
  assert.equal(reads, 1);
});
test("direct reads remove only the requested malformed, future, foreign or obsolete scope entry", (t) => {
  const storage = setup(t),
    key = "unnc:device-result:v2:" + A + ":target";
  cache.activateDeviceReadScope(A, "direct-scope");
  cache.writeDeviceResult(A, "other", { confirmed: true });
  for (const entry of [
    null,
    [],
    { accountId: B, key: "target", savedAt: Date.now(), value: "foreign" },
    {
      accountId: A,
      key: "target",
      savedAt: Date.now() + 10000,
      value: "future",
      scope: "direct-scope",
    },
    {
      accountId: A,
      key: "target",
      savedAt: Date.now(),
      value: "old grant",
      scope: "old",
    },
  ]) {
    storage[key] = JSON.stringify(entry);
    assert.equal(cache.readDeviceResult(A, "target"), null);
    assert.equal(storage[key], undefined);
    assert.deepEqual(cache.readDeviceResult(A, "other"), { confirmed: true });
  }
  storage["unnc:device-result:v1:" + A + ":target"] = "old";
  cache.readDeviceResult(A, "target");
  assert.equal(storage["unnc:device-result:v1:" + A + ":target"], undefined);
});
