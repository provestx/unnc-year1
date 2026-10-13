// Scoped recovery regression: synthetic HTTP and disposable SQLite/D1 only.
// The fixture learning model is disabled; every request stays in its public router.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { stage4Fixture, ALICE } from "./fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-material-recovery-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
// A fixed-source snapshot permits retaining before/after evidence while the
// shared branch is edited. Relative dependencies still resolve in this app.
const clientSource =
  process.env.UNNC_MATERIAL_LIFECYCLE_CLIENT_SOURCE ??
  path.join(app, "lib/materials/lifecycle-client.ts");
await build({
  stdin: {
    contents: fs.readFileSync(clientSource, "utf8"),
    resolveDir: path.join(app, "lib/materials"),
    sourcefile: clientSource,
    loader: "ts",
  },
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { createMaterialLifecycleClient, MaterialLifecycleMutationQueue } =
  await import(pathToFileURL(path.join(temp, "client.mjs")));

const contractVersion = "unnc-stage2-v1";
const ids = {
  owner: ALICE,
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
    sharedMaterial: "retain",
    otherActiveReferences: 1,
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
    sharedMaterial: "trash_restore_only",
    otherActiveReferences: 0,
    ...overrides,
  });
}
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const envelope = (lifecycle) => ({ contractVersion, lifecycle });
const failure = (code = "REVISION_CONFLICT", retryable = false) => ({
  contractVersion,
  error: { code, retryable, requestId: ids.operation },
});
const input = (materialVersionId = ids.material, expectedRevision = null) => ({
  materialVersionId,
  expectedRevision,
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
function receipt(action, body, material) {
  const domain = { ...body };
  delete domain.contractVersion;
  return {
    contractVersion,
    operationId: domain.operationId,
    requestHash: createHash("sha256")
      .update(sorted({ ownerId: ids.owner, action, input: domain }))
      .digest("hex"),
    action,
    material:
      material ??
      (action === "withdraw"
        ? withdrawn({ materialVersionId: body.materialVersionId })
        : active({
            materialVersionId: body.materialVersionId,
            revision: ids.newer,
          })),
  };
}
function client(fetch, controller = new AbortController()) {
  return createMaterialLifecycleClient({
    accountId: ids.owner,
    csrfToken: "SYNTHETIC_CSRF_ONLY",
    signal: controller.signal,
    fetch,
  });
}
const rejects = (promise, code) =>
  assert.rejects(promise, (error) => error.code === code);
const rejected = (
  code = "REVISION_CONFLICT",
  materialVersionId = ids.material,
) => [{ action: "withdraw", materialVersionId, code }];

test("only a strictly validated error envelope supplies status and retryable metadata", async () => {
  await assert.rejects(
    client(async () => json(failure(), 409)).mutate("withdraw", {
      operationId: ids.operation,
      ...input(),
    }),
    (error) =>
      error.code === "REVISION_CONFLICT" &&
      error.status === 409 &&
      error.retryable === false,
  );
  for (const value of [
    { ...failure(), extra: true },
    { ...failure(), contractVersion: "unknown-v1" },
    { contractVersion, error: { ...failure().error, privateKey: "SYNTHETIC" } },
    { contractVersion, error: { ...failure().error, retryable: "false" } },
    { contractVersion, error: { ...failure().error, requestId: "not-a-uuid" } },
  ])
    await assert.rejects(
      client(async () => json(value, 409)).mutate("withdraw", {
        operationId: ids.operation,
        ...input(),
      }),
      (error) =>
        error.code === "INVALID_RESPONSE" &&
        error.status === undefined &&
        error.retryable === undefined,
    );
});

for (const code of ["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT", "RECLAIMED"])
  test(`${code}: explicit rejected mutation requires GET reconciliation and a new user action`, async () => {
    const posts = [];
    const reads = [];
    let rejectMutation = true;
    const api = client(async (url, init) => {
      if (init.method !== "POST") {
        reads.push(url);
        return json(
          envelope(
            rejectMutation ? withdrawn() : active({ revision: ids.newer }),
          ),
        );
      }
      const body = JSON.parse(init.body);
      posts.push(body);
      if (rejectMutation) return json(failure(code), 409);
      return json(receipt("restore", body));
    });
    const queue = new MaterialLifecycleMutationQueue(api);
    await rejects(queue.perform("withdraw", input()), code);
    assert.equal(queue.hasPending, false);
    assert.deepEqual(queue.rejectedOperations, rejected(code));
    const detached = queue.rejectedOperations;
    detached[0].materialVersionId = ids.other;
    detached.length = 0;
    assert.deepEqual(queue.rejectedOperations, rejected(code));
    assert.throws(
      () => queue.perform("restore", input(ids.material, ids.revision)),
      (error) => error.code === "RECONCILIATION_REQUIRED",
    );
    await rejects(queue.retry(), "PENDING_OPERATION");
    assert.equal(posts.length, 1);
    assert.equal(reads.length, 0);
    const current = await queue.refreshRejected(ids.material);
    assert.deepEqual(current, withdrawn());
    assert.deepEqual(queue.rejectedOperations, []);
    assert.equal(posts.length, 1);
    assert.deepEqual(reads, [
      "/api/local/v2/materials/lifecycle?materialVersionId=" + ids.material,
    ]);
    rejectMutation = false;
    await queue.perform("restore", input(ids.material, current.revision));
    assert.equal(posts.length, 2);
    assert.equal(posts[1].expectedRevision, current.revision);
    assert.notEqual(posts[1].operationId, posts[0].operationId);
    assert.equal(queue.hasPending, false);
  });

test("malformed, retryable, wrong-status and unclassified failures preserve the exact pending mutation", async () => {
  for (const [value, status, code] of [
    [failure("REVISION_CONFLICT", true), 409, "REVISION_CONFLICT"],
    [failure("REVISION_CONFLICT"), 503, "REVISION_CONFLICT"],
    [failure("RECLAIMED"), 410, "RECLAIMED"],
    [failure("FORBIDDEN"), 409, "FORBIDDEN"],
    [{ ...failure(), extra: true }, 409, "INVALID_RESPONSE"],
    [failure(), 200, "INVALID_RESPONSE"],
  ]) {
    const posts = [];
    let resolveMutation = false;
    const queue = new MaterialLifecycleMutationQueue(
      client(async (_url, init) => {
        if (init.method !== "POST") return json(envelope(withdrawn()));
        const body = JSON.parse(init.body);
        posts.push(body);
        return resolveMutation
          ? json(receipt("withdraw", body))
          : json(value, status);
      }),
    );
    await rejects(queue.perform("withdraw", input()), code);
    assert.equal(queue.hasPending, true);
    assert.deepEqual(queue.rejectedOperations ?? [], []);
    assert.throws(
      () => queue.perform("withdraw", input(ids.other)),
      (error) => error.code === "PENDING_OPERATION",
    );
    resolveMutation = true;
    await queue.retry();
    assert.deepEqual(posts[1], posts[0]);
    assert.equal(queue.hasPending, false);
  }
});

test("a lost reply preserves its original operation ID until exact replay and strict readback", async () => {
  const posts = [];
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method !== "POST") return json(envelope(withdrawn()));
      const body = JSON.parse(init.body);
      posts.push(body);
      if (posts.length === 1) throw Error("SYNTHETIC_LOST_REPLY");
      return json(receipt("withdraw", body));
    }),
  );
  await assert.rejects(queue.perform("withdraw", input()));
  assert.equal(queue.hasPending, true);
  assert.deepEqual(queue.rejectedOperations ?? [], []);
  await queue.retry();
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(queue.hasPending, false);
});

test("rejection of one target permits unrelated actions and refreshing clears only that target", async () => {
  const posts = [];
  const reads = [];
  let rejectMutation = true;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (url, init) => {
      if (init.method !== "POST") {
        const materialVersionId = new URL(
          url,
          "http://127.0.0.1",
        ).searchParams.get("materialVersionId");
        reads.push(materialVersionId);
        return json(envelope(withdrawn({ materialVersionId })));
      }
      const body = JSON.parse(init.body);
      posts.push(body);
      return rejectMutation
        ? json(failure(), 409)
        : json(receipt("withdraw", body));
    }),
  );
  await rejects(queue.perform("withdraw", input()), "REVISION_CONFLICT");
  rejectMutation = false;
  await queue.perform("withdraw", input(ids.other));
  assert.deepEqual(queue.rejectedOperations, rejected());
  assert.equal(posts.length, 2);
  assert.deepEqual(reads, [ids.other]);
  rejectMutation = true;
  await rejects(
    queue.perform("withdraw", input(ids.other, ids.revision)),
    "REVISION_CONFLICT",
  );
  assert.equal(queue.rejectedOperations.length, 2);
  await queue.refreshRejected(ids.material);
  assert.deepEqual(
    queue.rejectedOperations,
    rejected("REVISION_CONFLICT", ids.other),
  );
  assert.equal(posts.length, 3);
  assert.deepEqual(reads, [ids.other, ids.material]);
});

test("unavailable, revoked, mismatched and malformed recovery reads retain the rejected target", async () => {
  const responses = [
    () => json(failure("UNAVAILABLE", true), 503),
    () => json(failure("FORBIDDEN"), 403),
    () => json(envelope(withdrawn({ materialVersionId: ids.other }))),
    () => json({ ...envelope(withdrawn()), extra: true }),
  ];
  let posts = 0;
  let reads = 0;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method === "POST") {
        posts++;
        return json(failure(), 409);
      }
      reads++;
      return responses.length
        ? responses.shift()()
        : json(envelope(withdrawn()));
    }),
  );
  await rejects(queue.perform("withdraw", input()), "REVISION_CONFLICT");
  for (const code of [
    "UNAVAILABLE",
    "FORBIDDEN",
    "INVALID_RESPONSE",
    "INVALID_RESPONSE",
  ]) {
    await rejects(queue.refreshRejected(ids.material), code);
    assert.deepEqual(queue.rejectedOperations, rejected());
    assert.equal(queue.hasPending, false);
    assert.throws(
      () => queue.perform("restore", input(ids.material, ids.revision)),
      (error) => error.code === "RECONCILIATION_REQUIRED",
    );
  }
  await queue.refreshRejected(ids.material);
  assert.deepEqual(queue.rejectedOperations, []);
  assert.equal(posts, 1);
  assert.equal(reads, 5);
});

test("a late recovery read after scope abort cannot clear the target rejection", async () => {
  const controller = new AbortController();
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  let posts = 0;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method === "POST") {
        posts++;
        return json(failure(), 409);
      }
      await waiting;
      return json(envelope(withdrawn()));
    }, controller),
  );
  await rejects(queue.perform("withdraw", input()), "REVISION_CONFLICT");
  const refreshing = queue.refreshRejected(ids.material);
  controller.abort();
  release();
  await rejects(refreshing, "ABORTED");
  assert.deepEqual(queue.rejectedOperations, rejected());
  assert.equal(posts, 1);
});

test("an in-flight recovery read prevents parallel recovery or mutation requests", async () => {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  let posts = 0;
  let reads = 0;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method === "POST") {
        posts++;
        return json(failure(), 409);
      }
      reads++;
      await waiting;
      return json(envelope(withdrawn()));
    }),
  );
  await rejects(queue.perform("withdraw", input()), "REVISION_CONFLICT");
  const refreshing = queue.refreshRejected(ids.material);
  await rejects(queue.refreshRejected(ids.material), "PENDING_OPERATION");
  await rejects(queue.retry(), "PENDING_OPERATION");
  assert.throws(
    () => queue.perform("withdraw", input(ids.other)),
    (error) => error.code === "PENDING_OPERATION",
  );
  assert.equal(posts, 1);
  assert.equal(reads, 1);
  release();
  await refreshing;
  assert.deepEqual(queue.rejectedOperations, []);
});

test("readback 409 and a later replay 409 cannot discard an already verified receipt", async () => {
  const posts = [];
  let reads = 0;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method !== "POST") {
        reads++;
        return reads === 1 ? json(failure(), 409) : json(envelope(withdrawn()));
      }
      const body = JSON.parse(init.body);
      posts.push(body);
      return posts.length === 2
        ? json(failure("IDEMPOTENCY_CONFLICT"), 409)
        : json(receipt("withdraw", body));
    }),
  );
  await rejects(queue.perform("withdraw", input()), "REVISION_CONFLICT");
  assert.equal(queue.hasPending, true);
  assert.deepEqual(queue.rejectedOperations ?? [], []);
  await rejects(queue.retry(), "IDEMPOTENCY_CONFLICT");
  assert.equal(queue.hasPending, true);
  assert.deepEqual(queue.rejectedOperations ?? [], []);
  assert.equal(reads, 1);
  await queue.retry();
  assert.equal(posts.length, 3);
  for (const post of posts) assert.deepEqual(post, posts[0]);
  assert.equal(queue.hasPending, false);
});

test("mismatched readback keeps a verified mutation pending without creating a target rejection", async () => {
  const posts = [];
  let reads = 0;
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method !== "POST") {
        reads++;
        return json(
          envelope(
            withdrawn(reads === 1 ? { materialVersionId: ids.other } : {}),
          ),
        );
      }
      const body = JSON.parse(init.body);
      posts.push(body);
      return json(receipt("withdraw", body));
    }),
  );
  await rejects(queue.perform("withdraw", input()), "INVALID_RESPONSE");
  assert.equal(queue.hasPending, true);
  assert.deepEqual(queue.rejectedOperations ?? [], []);
  await queue.retry();
  assert.deepEqual(posts[1], posts[0]);
});

test("expired recovery returns canRestore=false and retained receipt evidence without another POST", async () => {
  let posts = 0;
  let reads = 0;
  const expired = withdrawn({ canRestore: false });
  const queue = new MaterialLifecycleMutationQueue(
    client(async (_url, init) => {
      if (init.method === "POST") {
        posts++;
        return json(failure("RECLAIMED"), 409);
      }
      reads++;
      return json(envelope(expired));
    }),
  );
  await rejects(
    queue.perform("restore", input(ids.material, ids.revision)),
    "RECLAIMED",
  );
  assert.deepEqual(queue.rejectedOperations, [
    { action: "restore", materialVersionId: ids.material, code: "RECLAIMED" },
  ]);
  const current = await queue.refreshRejected(ids.material);
  assert.deepEqual(current, expired);
  assert.equal(current.canRestore, false);
  assert.deepEqual(current.receiptIds, [ids.receipt]);
  assert.equal(current.retentionUntil, retentionUntil);
  assert.equal(current.permanentCleanupRequiresConfirmation, true);
  assert.equal(posts, 1);
  assert.equal(reads, 1);
});

async function responseJson(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}

for (const runtime of ["SQLite", "D1"])
  test(
    `${runtime}: actual stale withdrawal rejection refreshes once then explicitly restores with a fresh operation`,
    { timeout: 60000 },
    async (t) => {
      const f = await stage4Fixture(t, { runtime, modelMode: "disabled" });
      const staged = await f.upload(ALICE);
      const saved = await responseJson(
        await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input: f.confirmation(staged),
        }),
      );
      const versionId = saved.materialVersionId;
      const originalRows = (
        await f.DB.prepare(
          "SELECT * FROM material_originals ORDER BY original_id",
        ).all()
      ).results;
      const objectsBefore = [...f.objects];
      const sendsBefore = f.sendCount;
      const stale = (
        await responseJson(
          await f.call(
            ALICE,
            "/materials/lifecycle?materialVersionId=" + versionId,
          ),
        )
      ).lifecycle;
      assert.equal(stale.state, "active");
      const winningOperationId = crypto.randomUUID();
      const winner = await responseJson(
        await f.call(ALICE, "/materials/withdraw", {
          method: "POST",
          input: {
            contractVersion,
            operationId: winningOperationId,
            ...input(versionId, stale.revision),
          },
        }),
      );
      const requests = [];
      const api = createMaterialLifecycleClient({
        accountId: ALICE,
        csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
        signal: new AbortController().signal,
        fetch: async (url, init) => {
          const post = init.method === "POST";
          const body = post ? JSON.parse(init.body) : undefined;
          const request = new Request(
            await f.request(ALICE, url, {
              method: init.method ?? "GET",
              ...(post ? { input: body } : {}),
              headers: init.headers ?? {},
            }),
            { signal: init.signal },
          );
          assert.equal(
            request.url.startsWith(f.origin + "/api/local/v2/materials/"),
            true,
          );
          const response = await f.api.cloudRequest(request, f.env);
          requests.push({
            method: request.method,
            url,
            body,
            status: response.status,
          });
          return response;
        },
      });
      const queue = new MaterialLifecycleMutationQueue(api);
      await assert.rejects(
        queue.perform("withdraw", input(versionId, stale.revision)),
        (error) =>
          error.code === "REVISION_CONFLICT" &&
          error.status === 409 &&
          error.retryable === false,
      );
      assert.equal(queue.hasPending, false);
      assert.deepEqual(queue.rejectedOperations, [
        {
          action: "withdraw",
          materialVersionId: versionId,
          code: "REVISION_CONFLICT",
        },
      ]);
      assert.deepEqual(
        requests.map((request) => [request.method, request.status]),
        [["POST", 409]],
      );
      const rejectedOperationId = requests[0].body.operationId;
      const operations = async () =>
        (
          await f.DB.prepare(
            "SELECT operation_id,route FROM material_lifecycle_operations WHERE owner_id=? AND version_id=? ORDER BY operation_id",
          )
            .bind(ALICE, versionId)
            .all()
        ).results.map((row) => ({ ...row }));
      assert.deepEqual(await operations(), [
        { operation_id: winningOperationId, route: "withdraw" },
      ]);
      assert.throws(
        () =>
          queue.perform("restore", input(versionId, winner.material.revision)),
        (error) => error.code === "RECONCILIATION_REQUIRED",
      );
      const current = await queue.refreshRejected(versionId);
      assert.equal(current.state, "withdrawn");
      assert.equal(current.canRestore, true);
      assert.equal(current.revision, winner.material.revision);
      assert.deepEqual(current.receiptIds, [saved.uploadReceiptId]);
      assert.deepEqual(
        requests.map((request) => [request.method, request.status]),
        [
          ["POST", 409],
          ["GET", 200],
        ],
      );
      assert.equal((await operations()).length, 1);
      const result = await queue.perform(
        "restore",
        input(versionId, current.revision),
      );
      assert.equal(result.lifecycle.state, "active");
      assert.notEqual(result.lifecycle.revision, current.revision);
      assert.equal(requests[2].body.expectedRevision, current.revision);
      assert.notEqual(requests[2].body.operationId, rejectedOperationId);
      assert.equal(result.receipt.operationId, requests[2].body.operationId);
      assert.deepEqual(
        requests.map((request) => [request.method, request.status]),
        [
          ["POST", 409],
          ["GET", 200],
          ["POST", 200],
          ["GET", 200],
        ],
      );
      const committed = await operations();
      assert.equal(committed.length, 2);
      assert.equal(
        committed.some(
          (operation) => operation.operation_id === rejectedOperationId,
        ),
        false,
      );
      assert.equal(
        committed.filter((operation) => operation.route === "restore").length,
        1,
      );
      assert.equal(
        committed.find((operation) => operation.route === "restore")
          .operation_id,
        result.receipt.operationId,
      );
      const uploadReceipts = (
        await f.DB.prepare(
          "SELECT receipt_id,revoked_at FROM material_upload_receipts WHERE owner_id=? AND version_id=?",
        )
          .bind(ALICE, versionId)
          .all()
      ).results.map((row) => ({ ...row }));
      assert.deepEqual(uploadReceipts, [
        { receipt_id: saved.uploadReceiptId, revoked_at: null },
      ]);
      assert.deepEqual(
        (
          await f.DB.prepare(
            "SELECT * FROM material_originals ORDER BY original_id",
          ).all()
        ).results,
        originalRows,
      );
      assert.deepEqual([...f.objects], objectsBefore);
      assert.equal(f.sendCount, sendsBefore);
      assert.equal(f.sendCount, 0);
      assert.equal(queue.hasPending, false);
      assert.deepEqual(queue.rejectedOperations, []);
    },
  );
