import test from "node:test";
import assert from "node:assert/strict";
import { legacyFixture } from "./fixtures/legacy-intake-fixture.mjs";
import { ALICE, BOB } from "./fixtures/stage2-runtime-fixture.mjs";

const safeKeys = [
  "intakeId",
  "filename",
  "state",
  "revision",
  "attempt",
  "uploadedAt",
  "updatedAt",
  "retentionUntil",
  "course",
  "hasDraft",
  "hasMaterial",
  "modelState",
  "failureCode",
  "capacity",
].sort();

test("owned legacy pages include absent/null automatic intent, preserve tie pagination and never serialize draft/receipt bodies", async (t) => {
  const f = await legacyFixture(t),
    before = await f.snapshot();
  const seen = [];
  let cursor;
  for (let page = 0; page < 8; page++) {
    const response = await f.call(
      ALICE,
      "/intake/legacy?limit=4" +
        (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /private.*no-store/);
    const text = await response.text();
    assert.doesNotMatch(
      text,
      /PRIVATE_DRAFT_BODY_SENTINEL|FOREIGN_FILENAME_SENTINEL|serverSha256|privateStorageKey|receiptId|accountId/,
    );
    const body = JSON.parse(text);
    for (const item of body.items) {
      assert.deepEqual(Object.keys(item).sort(), safeKeys);
      assert.equal(item.course, null);
      seen.push(item.intakeId);
    }
    if (!body.nextCursor) break;
    assert.notEqual(body.nextCursor, cursor);
    cursor = body.nextCursor;
  }
  assert.deepEqual(
    seen,
    f.records
      .map((record) => record.status.intakeId)
      .sort()
      .reverse(),
  );
  assert.equal(new Set(seen).size, 23);
  const first = await f.client.legacy();
  assert.equal(first.items.length, 20);
  assert.ok(first.nextCursor);
  assert.equal((await f.client.legacy(first.nextCursor)).items.length, 3);
  const queue = await (await f.call(ALICE, "/intake/queue")).json();
  assert.deepEqual(
    queue.items.map((item) => item.intakeId),
    [f.automaticId],
  );
  const pending = await f.client.pending();
  // A retained legacy draft without a parsed receipt is conservatively counted.
  assert.deepEqual(
    pending.items.map((item) => item.intakeId),
    [f.automaticId, f.records[0].status.intakeId],
  );
  assert.deepEqual(Object.keys(pending.items[0]).sort(), safeKeys);
  assert.deepEqual(await f.snapshot(), before);
  assert.equal(f.counters.models, 0);
  assert.equal(f.counters.parsers, 0);
});

test("safe metadata preserves draft and terminal distinctions, explicit automatic course, and the existing unknown projection", async (t) => {
  const f = await legacyFixture(t, { count: 4 }),
    before = await f.snapshot();
  const pending = await f.client.metadata(f.records[0].status.intakeId);
  assert.equal(pending.hasDraft, true);
  assert.equal(pending.state, "awaiting_confirmation");
  assert.equal(pending.course, null);
  assert.equal(pending.failureCode, "INVALID_INPUT");
  const committed = await f.client.metadata(f.records[1].status.intakeId);
  assert.equal(committed.state, "committed");
  assert.equal(committed.hasMaterial, true);
  assert.equal(committed.hasDraft, false);
  assert.equal(
    (await f.client.metadata(f.records[2].status.intakeId)).state,
    "failed",
  );
  assert.equal(
    (await f.client.metadata(f.records[3].status.intakeId)).state,
    "cancelled",
  );
  const auto = await f.client.metadata(f.automaticId);
  assert.deepEqual(auto.course, { courseId: f.course.courseId, name: "CCRT" });
  assert.deepEqual(await f.snapshot(), before);
  const record = structuredClone(f.records[0]);
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "running",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.workDeadline = "2026-10-01T00:00:00.000Z";
  await f.DB.prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .bind(JSON.stringify(record), record.status.intakeId)
    .run();
  const unknown = await f.client.metadata(record.status.intakeId);
  assert.equal(unknown.modelState, "unknown");
  assert.equal(unknown.failureCode, "UNAVAILABLE");
  assert.equal(unknown.hasDraft, true);
});

test("new GET routes preserve ownership, original linkage, bounded queries and strict input validation", async (t) => {
  const f = await legacyFixture(t, { count: 4 });
  assert.equal(
    (
      await f.call(
        BOB,
        "/intake/metadata?intakeId=" + f.records[0].status.intakeId,
      )
    ).status,
    404,
  );
  assert.equal(
    (await f.call(ALICE, "/intake/metadata?intakeId=" + f.foreignId)).status,
    404,
  );
  const bob = await (await f.call(BOB, "/intake/legacy?limit=1")).json();
  assert.equal(bob.items.length, 1);
  assert.equal(bob.items[0].intakeId, f.foreignId);
  const bobPending = await (await f.call(BOB, "/intake/pending")).json();
  assert.deepEqual(
    bobPending.items.map((item) => item.intakeId),
    [f.foreignId],
  );
  for (const path of [
    "/intake/legacy?limit=51",
    "/intake/legacy?limit=0",
    "/intake/legacy?ownerId=" + BOB,
    "/intake/legacy?cursor=invalid",
    "/intake/pending?limit=51",
    "/intake/pending?cursor=invalid",
    "/intake/pending?ownerId=" + BOB,
    "/intake/legacy?limit=1&limit=2",
    "/intake/metadata?intakeId=not-a-uuid",
    "/intake/metadata?intakeId=" + f.foreignId + "&ownerId=" + BOB,
  ])
    assert.equal((await f.call(ALICE, path)).status, 422, path);
  const anon = await f.api.cloudRequest(
    new Request(f.origin + "/api/local/v2/intake/legacy"),
    f.env,
  );
  assert.equal(anon.status, 401);
  const record = structuredClone(f.records[3]);
  record.original.ownerId = BOB;
  await f.DB.prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .bind(JSON.stringify(record), record.status.intakeId)
    .run();
  assert.equal(
    (await f.call(ALICE, "/intake/metadata?intakeId=" + record.status.intakeId))
      .status,
    404,
  );
  assert.equal((await f.call(ALICE, "/intake/legacy")).status, 404);
});

test("metadata clients reject substituted IDs, duplicate pages and unexpected private fields", async (t) => {
  const f = await legacyFixture(t, { count: 4 });
  const safe = await f.client.metadata(f.records[0].status.intakeId);
  for (const item of [
    { ...safe, intakeId: f.foreignId },
    { ...safe, receipt: { private: "FORBIDDEN" } },
    { ...safe, draft: { private: "FORBIDDEN" } },
  ]) {
    const client = f.api.createIntakeClient({
      async fetch() {
        return Response.json({ contractVersion: "unnc-stage2-v1", item });
      },
    });
    await assert.rejects(client.metadata(safe.intakeId), {
      code: "INVALID_RESPONSE",
    });
  }
  const client = f.api.createIntakeClient({
    async fetch() {
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        items: [safe, safe],
        nextCursor: null,
      });
    },
  });
  await assert.rejects(client.legacy(), { code: "INVALID_RESPONSE" });
});
