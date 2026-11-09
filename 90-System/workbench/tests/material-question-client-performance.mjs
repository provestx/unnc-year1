// Actual client modules with synthetic HTTP responses; no provider or business writes.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-material-read-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/materials/initial-question-read.ts"; export * from "./lib/materials/question-client.ts";',
    resolveDir: app,
  },
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  createInitialQuestionReader,
  regenerateQuestions,
  readQuestionGenerationStatus,
  reconcileQuestionGeneration,
  unstoredQuestionOperation,
} = await import(pathToFileURL(path.join(temp, "client.mjs")));
const ids = Array.from(
  { length: 8 },
  (_, i) =>
    `${i + 1}`.repeat(8) +
    `-${i + 1}${i + 1}${i + 1}${i + 1}-4${i + 1}${i + 1}${i + 1}-8${i + 1}${i + 1}${i + 1}-` +
    `${i + 1}`.repeat(12),
);
const [
  accountId,
  materialVersionId,
  operationId,
  intakeId,
  receiptId,
  originalId,
] = ids;
const input = () => ({
  accountId,
  csrfToken: "synthetic",
  materialVersionId,
  operationId,
  signal: new AbortController().signal,
});
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const reader = (overrides = {}) =>
  createInitialQuestionReader({ ...input(), ...overrides });
const tick = () => new Promise((resolve) => setImmediate(resolve));
function status(state = "running") {
  const date = "2026-10-17T10:00:00.000Z";
  return {
    contractVersion: "unnc-stage2-v1",
    intakeId,
    revision: "v1",
    state: "committed",
    attempt: 1,
    receipt: {
      receiptId,
      intakeId,
      accountId,
      serverSha256: "a".repeat(64),
      byteLength: 10,
      originalId,
      verifiedAt: date,
      materialVersionId,
      committedAt: date,
    },
    draft: null,
    modelJob: {
      operationId,
      intent: "recall_questions",
      state,
      revision: "j1",
      attempt: 1,
    },
    failure: null,
    retentionUntil: "2026-10-24T10:00:00.000Z",
  };
}

test("two consumers share one initial GET, including a later consumer in the same revision", async (t) => {
  const gate = deferred();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return gate.promise;
  });
  const read = reader();
  const first = read(materialVersionId);
  const second = read(materialVersionId);
  await tick();
  assert.equal(calls, 1);
  gate.resolve(json(null));
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(await read(materialVersionId), null);
  assert.equal(calls, 1);
});
test("one consumer abort cannot cancel another consumer", async (t) => {
  const gate = deferred();
  let actualSignal;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    actualSignal = options.signal;
    return gate.promise;
  });
  const read = reader();
  const a = new AbortController();
  const b = new AbortController();
  const first = read(materialVersionId, a.signal);
  const rejected = assert.rejects(first, { name: "AbortError" });
  const second = read(materialVersionId, b.signal);
  await tick();
  a.abort();
  await rejected;
  assert.equal(actualSignal.aborted, false);
  gate.resolve(json(null));
  assert.equal(await second, null);
});
test("all consumers abort the old request; a new consumer makes a fresh GET", async (t) => {
  const gate = deferred();
  let calls = 0,
    oldSignal;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    if (calls === 1) {
      oldSignal = options.signal;
      return gate.promise;
    }
    return json(null);
  });
  const read = reader(),
    a = new AbortController(),
    b = new AbortController();
  const first = assert.rejects(read(materialVersionId, a.signal), {
    name: "AbortError",
  });
  const second = assert.rejects(read(materialVersionId, b.signal), {
    name: "AbortError",
  });
  await tick();
  a.abort();
  b.abort();
  await Promise.all([first, second]);
  assert.equal(oldSignal.aborted, true);
  assert.equal(await read(materialVersionId), null);
  assert.equal(calls, 2);
  gate.resolve(json(null));
  await tick();
});
test("StrictMode-style cancelled setup does not launch its deferred GET", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return json(null);
  });
  const read = reader(),
    scope = new AbortController();
  const rejected = assert.rejects(read(materialVersionId, scope.signal), {
    name: "AbortError",
  });
  scope.abort();
  assert.equal(await read(materialVersionId), null);
  await rejected;
  assert.equal(calls, 1);
});
test("failed reads are not retained and a wrong version never fetches", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) throw Error("synthetic network");
    return json(null);
  });
  const read = reader();
  await assert.rejects(read(ids[7]));
  assert.equal(calls, 0);
  await assert.rejects(read(materialVersionId));
  assert.equal(await read(materialVersionId), null);
  assert.equal(calls, 2);
});
test("account, session, and revision reader instances never share a cached result", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return json(null);
  });
  for (const read of [
    reader(),
    reader({ accountId: ids[7] }),
    reader({ csrfToken: "next-session" }),
    reader(),
  ])
    await read(materialVersionId);
  assert.equal(calls, 4);
});
test("GET reconciles the exact operation without a body, account claim or CSRF mutation header", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const query = new URL(url, "https://synthetic.invalid");
    assert.equal(options.method, "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.headers["X-Workbench-CSRF"], undefined);
    assert.deepEqual(Object.fromEntries(query.searchParams), {
      contractVersion: "unnc-stage2-v1",
      operationId,
      materialVersionId,
    });
    return json(status());
  });
  assert.equal(
    (await readQuestionGenerationStatus(input())).modelJob.state,
    "running",
  );
});
for (const mismatch of ["account", "version", "operation", "intent"])
  test(`GET rejects mismatched ${mismatch}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => {
      const value = status();
      if (mismatch === "account") value.receipt.accountId = ids[7];
      if (mismatch === "version") value.receipt.materialVersionId = ids[7];
      if (mismatch === "operation") value.modelJob.operationId = ids[7];
      if (mismatch === "intent") delete value.modelJob.intent;
      return json(value);
    });
    await assert.rejects(readQuestionGenerationStatus(input()));
  });
test("POST permits a 90s backend stage and still sends only one explicit request", async (t) => {
  const timeouts = [],
    original = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    timeouts.push(ms);
    return original(ms);
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    assert.equal(options.method, "POST");
    return json(status());
  });
  await regenerateQuestions(input());
  assert.equal(calls, 1);
  assert.deepEqual(timeouts, [120000]);
});
for (const terminal of ["unknown", "failed", "cancelled"])
  test(`${terminal} reconciliation stops after one GET without POST`, async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (_url, options) => {
      calls++;
      assert.equal(options.method, "GET");
      return json(status(terminal));
    });
    assert.equal(
      (await reconcileQuestionGeneration(input())).modelJob.state,
      terminal,
    );
    assert.equal(calls, 1);
  });
test("pending reconciliation performs one read without replaying the paid request", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    assert.equal(options.method, "GET");
    return json(status("running"));
  });
  assert.equal(
    (await reconcileQuestionGeneration(input())).modelJob.state,
    "running",
  );
  assert.equal(calls, 1);
});
test("404 remains unresolved after one GET and does not start an intent", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    assert.equal(options.method, "GET");
    return json(
      {
        contractVersion: "unnc-stage2-v1",
        error: { code: "NOT_FOUND", retryable: false, requestId: "synthetic" },
      },
      404,
    );
  });
  await assert.rejects(reconcileQuestionGeneration(input()), {
    code: "NOT_FOUND",
  });
  assert.equal(calls, 1);
});
test("an unstored question operation is not kept as pending progress", () => {
  assert.deepEqual(unstoredQuestionOperation(false), {
    pending: false,
    reuseUnconfirmedId: true,
  });
  assert.deepEqual(unstoredQuestionOperation(true), {
    pending: false,
    reuseUnconfirmedId: false,
  });
});
test("abort between polls prevents every later GET", async (t) => {
  const scope = new AbortController();
  let calls = 0;
  t.mock.method(globalThis, "setTimeout", (callback) => {
    queueMicrotask(() => {
      scope.abort();
      callback();
    });
    return 1;
  });
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return json(status());
  });
  await assert.rejects(
    reconcileQuestionGeneration({ ...input(), signal: scope.signal }),
  );
  assert.equal(calls, 1);
});
