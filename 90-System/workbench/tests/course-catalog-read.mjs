import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "course-shared-"));
await build({
  stdin: {
    contents:
      'export * from "./lib/materials/course-catalog-read.ts";export {privateWriteCoordinator} from "./lib/private-write-coordinator.ts";',
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: dir + "/api.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
});
const previousWindow = globalThis.window,
  previousCustomEvent = globalThis.CustomEvent,
  previousFetch = globalThis.fetch;
globalThis.window = new EventTarget();
globalThis.CustomEvent = class extends Event {
  constructor(type, options) {
    super(type);
    this.detail = options?.detail;
  }
};
const { readSharedCourseCatalog: read, privateWriteCoordinator: writes } =
  await import(pathToFileURL(dir + "/api.mjs"));
const scope = { accountId: "A", grantRevision: "g1", csrfToken: "s1" };
const clear = () =>
  window.dispatchEvent(new Event("workbench-device-cache-cleared"));
const payload = (title = "course") => ({
  contractVersion: "unnc-stage2-v1",
  courses: [
    {
      courseId: "22222222-2222-4222-8222-222222222222",
      academicYear: "2026-2027",
      term: "semester_1",
      name: title,
      code: "SYN",
      aliases: [],
    },
  ],
});
const data = (owner = "A", grant = "g1", title = "course") =>
  new Response(JSON.stringify(payload(title)), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "X-Workbench-Read-Owner": owner,
      "X-Workbench-Read-Grant": grant,
    },
  });
const wait = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
test("account switch ignores a late response even when transport ignores abort", async () => {
  clear();
  const old = deferred();
  let calls = 0;
  globalThis.fetch = () =>
    ++calls === 1 ? old.promise : Promise.resolve(data("B", "g2", "new"));
  const first = read(scope, new AbortController().signal);
  clear();
  const second = read(
    { accountId: "B", grantRevision: "g2", csrfToken: "s2" },
    new AbortController().signal,
  );
  assert.deepEqual(await second, payload("new"));
  old.resolve(data("A", "g1", "old"));
  await assert.rejects(first);
  assert.equal(calls, 2);
});
test.after(() => {
  clear();
  globalThis.window = previousWindow;
  globalThis.CustomEvent = previousCustomEvent;
  globalThis.fetch = previousFetch;
  fs.rmSync(dir, { recursive: true, force: true });
});
test("shared same-scope reads and a short completed result; cancellation remains per caller", async () => {
  clear();
  const gate = deferred();
  let calls = 0,
    networkSignal;
  globalThis.fetch = (_url, init) => {
    calls++;
    networkSignal = init.signal;
    return gate.promise;
  };
  const one = new AbortController(),
    two = new AbortController();
  const first = read(scope, one.signal),
    second = read(scope, two.signal);
  one.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(networkSignal.aborted, false);
  gate.resolve(data());
  assert.deepEqual(await second, payload());
  assert.deepEqual(await read(scope, new AbortController().signal), payload());
  assert.equal(calls, 1);
});
test("last cancellation aborts network, and 401 or 403 errors do not become cached success", async () => {
  clear();
  let networkSignal,
    calls = 0;
  globalThis.fetch = (_u, init) => {
    calls++;
    networkSignal = init.signal;
    return new Promise((_r, reject) =>
      init.signal.addEventListener(
        "abort",
        () => reject(new Error("aborted")),
        { once: true },
      ),
    );
  };
  const first = new AbortController(),
    second = new AbortController();
  const a = read(scope, first.signal),
    b = read(scope, second.signal);
  first.abort();
  second.abort();
  await assert.rejects(a, { name: "AbortError" });
  await assert.rejects(b, { name: "AbortError" });
  assert.equal(networkSignal.aborted, true);
  assert.equal(calls, 1);
  for (const code of [401, 403]) {
    globalThis.fetch = async () => new Response("", { status: code });
    await assert.rejects(
      read(scope, new AbortController().signal),
      (e) => e.status === code,
    );
  }
  globalThis.fetch = async () => data();
  assert.deepEqual(await read(scope, new AbortController().signal), payload());
});
test("account, grant, session and response owner isolate reads", async () => {
  clear();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return data();
  };
  await read(scope, new AbortController().signal);
  await read({ ...scope, csrfToken: "s2" }, new AbortController().signal);
  assert.equal(calls, 2);
  await assert.rejects(
    read({ ...scope, accountId: "B" }, new AbortController().signal),
    /身份无法确认/,
  );
  await assert.rejects(
    read({ ...scope, grantRevision: "g2" }, new AbortController().signal),
    /身份无法确认/,
  );
});
test("write fences late old data, waits until settlement and starts one new read", async () => {
  clear();
  let calls = 0;
  const firstGate = deferred(),
    nextGate = deferred();
  globalThis.fetch = () => {
    calls++;
    return calls === 1 ? firstGate.promise : nextGate.promise;
  };
  const old = read(scope, new AbortController().signal);
  const finish = writes.begin(
    JSON.stringify([scope.accountId, scope.csrfToken]),
    ["courses:"],
  );
  window.dispatchEvent(
    new CustomEvent("workbench-private-write-start", {
      detail: { accountId: "A", prefixes: ["courses:"] },
    }),
  );
  const next = read(scope, new AbortController().signal);
  await wait();
  assert.equal(calls, 1);
  firstGate.resolve(data("A", "g1", "old"));
  await assert.rejects(old, { name: "AbortError" });
  finish();
  window.dispatchEvent(
    new CustomEvent("workbench-private-write", {
      detail: { accountId: "A", prefixes: ["courses:"] },
    }),
  );
  await wait();
  assert.equal(calls, 2);
  const concurrent = read(scope, new AbortController().signal);
  nextGate.resolve(data("A", "g1", "new"));
  assert.deepEqual(await next, payload("new"));
  assert.deepEqual(await concurrent, payload("new"));
  assert.equal(calls, 2);
});

test("manual refresh bypasses a just-completed success and invalid JSON is never retained", async () => {
  clear();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return calls === 1
      ? data()
      : calls === 2
        ? new Response("", { status: 403 })
        : calls === 3
          ? new Response('{"courses":[]}', {
              headers: {
                "content-type": "application/json",
                "X-Workbench-Read-Owner": "A",
                "X-Workbench-Read-Grant": "g1",
              },
            })
          : data();
  };
  await read(scope, new AbortController().signal);
  await assert.rejects(
    read(scope, new AbortController().signal, { force: true }),
    (e) => e.status === 403,
  );
  await assert.rejects(read(scope, new AbortController().signal));
  assert.deepEqual(await read(scope, new AbortController().signal), payload());
  assert.equal(calls, 4);
});

test("a confirmed course change invalidates the shared catalog", async () => {
  clear();
  let calls = 0;
  globalThis.fetch = async () =>
    data("A", "g1", ++calls === 1 ? "old" : "corrected");
  assert.deepEqual(
    await read(scope, new AbortController().signal),
    payload("old"),
  );
  window.dispatchEvent(
    new CustomEvent("workbench-private-write", {
      detail: { accountId: "A", prefixes: ["courses:"] },
    }),
  );
  assert.deepEqual(
    await read(scope, new AbortController().signal),
    payload("corrected"),
  );
  assert.equal(calls, 2);
});

test("exam visits share the catalog with other readers for a bounded time and respect manual refresh", async (t) => {
  clear();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  let calls = 0;
  globalThis.fetch = async () => data("A", "g1", String(++calls));
  const get = (options) => read(scope, new AbortController().signal, options);
  await get();
  await get({ retainForNavigation: true });
  t.mock.timers.tick(14999);
  assert.deepEqual(await get(), payload("1"));
  t.mock.timers.tick(1);
  assert.deepEqual(await get({ retainForNavigation: true }), payload("2"));
  window.dispatchEvent(
    new CustomEvent("workbench-private-write", {
      detail: { accountId: "A", prefixes: ["courses:catalog:exams"] },
    }),
  );
  assert.deepEqual(await get(), payload("3"));
  clear();
});
