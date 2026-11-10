// Strict browser-client boundaries with synthetic HTTP only; no real accounts.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-material-lifecycle-client-"),
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/materials/lifecycle-client.ts")],
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  createMaterialLifecycleClient,
  MaterialLifecycleMutationQueue,
  canUseMaterialLifecycle,
} = await import(pathToFileURL(path.join(temp, "client.mjs")));
const contractVersion = "unnc-stage2-v1";
const ids = {
  owner: "11111111-1111-4111-8111-111111111111",
  other: "22222222-2222-4222-8222-222222222222",
  material: "33333333-3333-4333-8333-333333333333",
  receipt: "44444444-4444-4444-8444-444444444444",
  operation: "55555555-5555-4555-8555-555555555555",
  revision: "66666666-6666-4666-8666-666666666666",
  newer: "77777777-7777-4777-8777-777777777777",
};
const withdrawnAt = "2026-10-13T03:00:00.000Z";
const retentionUntil = "2026-11-12T03:00:00.000Z";
function active(overrides = {}) {
  return {
    materialVersionId: ids.material,
    revision: null,
    state: "active",
    receiptIds: [ids.receipt],
    withdrawnAt: null,
    retentionUntil: null,
    canRestore: false,
    permanentCleanupRequiresConfirmation: true,
    ...overrides,
  };
}
function withdrawn(overrides = {}) {
  return active({
    revision: ids.revision,
    state: "withdrawn",
    withdrawnAt,
    retentionUntil,
    canRestore: true,
    ...overrides,
  });
}
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const envelope = (view) => ({ contractVersion, lifecycle: view });
const payload = (overrides = {}) => ({
  operationId: ids.operation,
  materialVersionId: ids.material,
  expectedRevision: null,
  ...overrides,
});
const sorted = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
function receipt(action, body, overrides = {}) {
  const input = { ...body };
  delete input.contractVersion;
  return {
    contractVersion,
    operationId: input.operationId,
    requestHash: createHash("sha256")
      .update(sorted({ ownerId: ids.owner, action, input }))
      .digest("hex"),
    action,
    material:
      action === "withdraw" ? withdrawn() : active({ revision: ids.newer }),
    ...overrides,
  };
}
const client = (fetch, controller = new AbortController()) =>
  createMaterialLifecycleClient({
    accountId: ids.owner,
    csrfToken: "synthetic-csrf",
    signal: controller.signal,
    fetch,
  });
const rejects = (promise, code = "INVALID_RESPONSE") =>
  assert.rejects(promise, (error) => error.code === code);

test("lifecycle UI eligibility requires native UUID/self and upload capability", () => {
  const principal = {
    kind: "account",
    accountId: ids.owner,
    dataOwner: ids.owner,
    username: "SYNTHETIC",
    role: "user",
    capabilities: ["own:uploads:write"],
    grantRevision: "synthetic-grant",
  };
  assert.equal(canUseMaterialLifecycle(principal), true);
  for (const changed of [
    { kind: "legacy_admin" },
    { kind: "preview" },
    { accountId: "provest" },
    { dataOwner: ids.other },
    { capabilities: [] },
  ])
    assert.equal(canUseMaterialLifecycle({ ...principal, ...changed }), false);
});
test("POST hash binds trusted owner/action/full domain input but sends no owner claim", async () => {
  let sent;
  const api = client(async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return json(receipt("withdraw", sent.body));
  });
  const result = await api.mutate("withdraw", payload());
  assert.equal(sent.url, "/api/local/v2/materials/withdraw");
  assert.equal(sent.init.credentials, "same-origin");
  assert.equal(sent.init.cache, "no-store");
  assert.equal(sent.init.headers["X-Workbench-CSRF"], "synthetic-csrf");
  assert.deepEqual(sent.body, { contractVersion, ...payload() });
  assert.equal("ownerId" in sent.body, false);
  assert.equal(result.operationId, ids.operation);
});
test("lifecycle read checks exact selected version, envelope and unknown fields", async () => {
  assert.deepEqual(
    await client(async (_url, init) => {
      assert.equal(init.cache, "no-store");
      assert.equal(init.credentials, "same-origin");
      return json(envelope(active()));
    }).lifecycle(ids.material),
    active(),
  );
  for (const value of [
    envelope(active({ materialVersionId: ids.other })),
    { contractVersion: "unknown-v1", lifecycle: active() },
    { ...envelope(active()), privateStorageKey: "SYNTHETIC_PRIVATE_KEY" },
    envelope(active({ ownerId: ids.other })),
  ])
    await rejects(client(async () => json(value)).lifecycle(ids.material));
});
test("invalid 30-day retention and unsafe lifecycle combinations are rejected", async () => {
  for (const view of [
    withdrawn({ retentionUntil: "2026-11-11T03:00:00.000Z" }),
    withdrawn({ revision: null }),
    active({ canRestore: true }),
    withdrawn({ otherActiveReferences: null }),
    withdrawn({ permanentCleanupRequiresConfirmation: false }),
    withdrawn({ receiptIds: [ids.receipt, ids.receipt] }),
  ])
    await rejects(
      client(async () => json(envelope(view))).lifecycle(ids.material),
    );
});
test("trash cannot contain active entries, duplicate versions or extra fields", async () => {
  assert.deepEqual(
    await client(async () =>
      json({ contractVersion, materials: [withdrawn()] }),
    ).trash(),
    [withdrawn()],
  );
  for (const value of [
    { contractVersion, materials: [active()] },
    { contractVersion, materials: [withdrawn(), withdrawn()] },
    { contractVersion, materials: [withdrawn()], ownerId: ids.other },
  ])
    await rejects(client(async () => json(value)).trash());
});
test("paged trash falls back to an old Worker and rejects a non-advancing cursor", async () => {
  const calls = [];
  const old = client(async (url) => {
    calls.push(url);
    return url.includes("?page=")
      ? json(
          {
            contractVersion,
            error: {
              code: "INVALID_INPUT",
              retryable: false,
              requestId: ids.operation,
            },
          },
          422,
        )
      : json({ contractVersion, materials: [withdrawn()] });
  });
  assert.deepEqual((await old.trashPage(null)).materials, [withdrawn()]);
  assert.equal(calls.length, 2);
  const first = withdrawn();
  const repeating = client(async () =>
    json({ contractVersion, materials: [first], nextCursor: null }),
  );
  await rejects(
    repeating.trashPage({ withdrawnAt, materialVersionId: ids.material }),
  );
});

test("receipt binding rejects a different operation/hash/action/material version", async () => {
  for (const override of [
    { operationId: ids.other },
    { requestHash: "0".repeat(64) },
    { action: "restore", material: active({ revision: ids.newer }) },
    { material: withdrawn({ materialVersionId: ids.other }) },
    { unknown: true },
  ])
    await rejects(
      client(async (_url, init) =>
        json(receipt("withdraw", JSON.parse(init.body), override)),
      ).mutate("withdraw", payload()),
    );
});
test("client rejects owner/storage/clock claims before sending a mutation", async () => {
  let sends = 0;
  const api = client(async () => {
    sends++;
    throw new Error("must not send");
  });
  for (const extra of [
    { ownerId: ids.owner },
    { now: withdrawnAt },
    { receiptIds: [ids.receipt] },
    { privateStorageKey: "SYNTHETIC" },
  ])
    await assert.rejects(api.mutate("withdraw", { ...payload(), ...extra }));
  assert.equal(sends, 0);
});
test("lost response keeps original operation/action/payload and blocks a fresh mutation", async () => {
  const bodies = [];
  const api = client(async (url, init) => {
    if (url.includes("lifecycle?")) return json(envelope(withdrawn()));
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) throw new Error("SYNTHETIC_LOST_REPLY");
    return json(receipt("withdraw", body));
  });
  const queue = new MaterialLifecycleMutationQueue(api);
  const input = { materialVersionId: ids.material, expectedRevision: null };
  await assert.rejects(queue.perform("withdraw", input));
  input.materialVersionId = ids.other;
  assert.equal(queue.hasPending, true);
  assert.throws(
    () => queue.perform("restore", input),
    (error) => error.code === "PENDING_OPERATION",
  );
  await queue.retry();
  assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(bodies[1].materialVersionId, ids.material);
  assert.equal(queue.hasPending, false);
});
test("confirmed old receipt uses separately verified newer current lifecycle", async () => {
  const api = client(async (url, init) =>
    url.includes("lifecycle?")
      ? json(envelope(active({ revision: ids.newer })))
      : json(receipt("withdraw", JSON.parse(init.body))),
  );
  const queue = new MaterialLifecycleMutationQueue(api);
  const result = await queue.perform("withdraw", {
    materialVersionId: ids.material,
    expectedRevision: null,
  });
  assert.equal(result.receipt.material.state, "withdrawn");
  assert.equal(result.receipt.material.revision, ids.revision);
  assert.equal(result.lifecycle.state, "active");
  assert.equal(result.lifecycle.revision, ids.newer);
  assert.equal(queue.hasPending, false);
});
test("failed or mismatched current readback retains the exact saved operation", async () => {
  const bodies = [];
  let validRead = false;
  const api = client(async (url, init) => {
    if (url.includes("lifecycle?"))
      return json(
        envelope(withdrawn(validRead ? {} : { materialVersionId: ids.other })),
      );
    const body = JSON.parse(init.body);
    bodies.push(body);
    return json(receipt("withdraw", body));
  });
  const queue = new MaterialLifecycleMutationQueue(api);
  await rejects(
    queue.perform("withdraw", {
      materialVersionId: ids.material,
      expectedRevision: null,
    }),
  );
  assert.equal(queue.hasPending, true);
  validRead = true;
  await queue.retry();
  assert.deepEqual(bodies[1], bodies[0]);
});
test("one in-flight operation cannot issue parallel retries or a second action", async () => {
  let release;
  let sends = 0;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const api = client(async (url, init) => {
    if (url.includes("lifecycle?")) return json(envelope(withdrawn()));
    sends++;
    await waiting;
    return json(receipt("withdraw", JSON.parse(init.body)));
  });
  const queue = new MaterialLifecycleMutationQueue(api);
  const first = queue.perform("withdraw", {
    materialVersionId: ids.material,
    expectedRevision: null,
  });
  await rejects(queue.retry(), "PENDING_OPERATION");
  assert.throws(
    () =>
      queue.perform("restore", {
        materialVersionId: ids.material,
        expectedRevision: ids.revision,
      }),
    (error) => error.code === "PENDING_OPERATION",
  );
  release();
  await first;
  assert.equal(sends, 1);
});
test("aborted identity/selection scope rejects a late adapter response", async () => {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const controller = new AbortController();
  const api = client(async () => {
    await waiting;
    return json(envelope(active()));
  }, controller);
  const reading = api.lifecycle(ids.material);
  controller.abort();
  release();
  await rejects(reading, "ABORTED");
});
test(
  "compact lifecycle read times out in about five seconds without waiting on a hung GET",
  { timeout: 8000 },
  async () => {
    let aborted = false;
    const started = Date.now();
    const reading = client((url, init) => {
      assert.match(url, /lifecycle\?materialVersionId=/);
      return new Promise((_, reject) => {
        init.signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(
              typeof DOMException === "function"
                ? new DOMException("Aborted", "AbortError")
                : Object.assign(new Error("Aborted"), { name: "AbortError" }),
            );
          },
          { once: true },
        );
      });
    }).lifecycle(ids.material, { timeoutMs: 5000 });
    await rejects(reading, "TIMEOUT");
    assert.equal(aborted, true);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 4500);
    assert.ok(elapsed < 7500);
  },
);
test(
  "omitted compact timeout keeps the 15s GET budget through a 2s Worker/D1 delay",
  { timeout: 5000 },
  async () => {
    const started = Date.now();
    const view = await client(async (url, init) => {
      assert.match(url, /lifecycle\?materialVersionId=/);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      assert.equal(init.signal.aborted, false);
      return json(envelope(active()));
    }).lifecycle(ids.material);
    assert.equal(view.materialVersionId, ids.material);
    assert.ok(Date.now() - started >= 1900);
  },
);
test(
  "compact 5s timeout still accepts a 2s delayed lifecycle GET",
  { timeout: 5000 },
  async () => {
    const view = await client(async (url, init) => {
      assert.match(url, /lifecycle\?materialVersionId=/);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      assert.equal(init.signal.aborted, false);
      return json(envelope(active({ affectedQuestionCount: null })));
    }).lifecycle(ids.material, { timeoutMs: 5000 });
    assert.equal(view.affectedQuestionCount, null);
  },
);
test("malformed content type and oversize streamed responses never expose a trash list", async () => {
  await rejects(
    client(
      async () =>
        new Response("{}", { headers: { "content-type": "text/html" } }),
    ).trash(),
  );
  await rejects(
    client(async () => json({ padding: "x".repeat(1024 * 1024 + 1) })).trash(),
  );
});

test("a retained withdrawal keeps its exact operation without sending a write during read recovery", async () => {
  const calls = [];
  const api = client(async (url, options) => {
    calls.push({ url, method: options.method || "GET" });
    return json(envelope(active({ affectedQuestionCount: 2 })));
  });
  const input = payload();
  const queue = new MaterialLifecycleMutationQueue(api, {
    action: "withdraw",
    input,
  });
  assert.deepEqual(queue.pendingOperation, { action: "withdraw", input });
  assert.equal(calls.length, 0);
  await api.lifecycle(ids.material);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET"],
  );
  assert.equal(queue.hasPending, true);
  assert.deepEqual(queue.pendingOperation, { action: "withdraw", input });
});
