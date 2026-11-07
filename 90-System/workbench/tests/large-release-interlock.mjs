import test from "node:test";
import assert from "node:assert/strict";
import { assertNoUnfinishedLargeRelease } from "../scripts/large-release-interlock.mjs";

test("only absent or verified checkpoints allow ordinary publishing", async () => {
  const query = (payloads) => async () => ({
    results: payloads.map((payload) => ({ payload })),
  });
  await assertNoUnfinishedLargeRelease({ query: query([]) });
  await assertNoUnfinishedLargeRelease({
    query: query([JSON.stringify({ phase: "container-health-verified" })]),
  });
  for (const value of [
    "bad",
    "null",
    JSON.stringify({ phase: "upload-starting" }),
    JSON.stringify({ phase: "closed-selection-starting" }),
    JSON.stringify({ phase: "container-health-failed" }),
    JSON.stringify({ phase: "activation-live-unverified" }),
  ])
    await assert.rejects(
      assertNoUnfinishedLargeRelease({ query: query([value]) }),
    );
  await assert.rejects(
    assertNoUnfinishedLargeRelease({ query: async () => ({}) }),
  );
});

test("health recovery verifies applications and atomically resolves only the active candidate", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { reconcileLargeHealth } =
    await import("../scripts/large-release-interlock.mjs");
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run("holder", Date.now() + 60000);
  const initial = {
    phase: "container-health-failed",
    sourceSha: "source",
    candidateVersionId: "candidate",
    images: {},
    applications: [],
  };
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("release:large-container-provision:v1", JSON.stringify(initial));
  const query = async (statement, params = []) => {
    const parsed = sql.prepare(statement);
    return {
      results: /^SELECT/.test(statement)
        ? parsed.all(...params)
        : (parsed.run(...params), []),
    };
  };
  let checked = 0;
  const options = {
    query,
    owner: "holder",
    sha: "source",
    active: { id: "candidate", version: {} },
    readActive: async () => ({ id: "candidate" }),
    verifyApps: async () => {
      checked++;
    },
  };
  await assert.rejects(
    reconcileLargeHealth({ ...options, active: { id: "other" } }),
    /reconciliation/,
  );
  assert.equal(checked, 0);
  await assert.rejects(
    reconcileLargeHealth({ ...options, owner: "wrong" }),
    /not confirmed/,
  );
  assert.equal(
    JSON.parse(sql.prepare("SELECT payload FROM task_sync_state").get().payload)
      .phase,
    "container-health-failed",
  );
  assert.equal(await reconcileLargeHealth(options), true);
  await assertNoUnfinishedLargeRelease({ query });
});

test("unknown upload observation preserves the blocking phase and requires matching state, lease and maintenance", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const {
    recordUnknownUploadObservation,
    largeReleaseCheckpointKey,
    assertNoUnfinishedLargeRelease,
  } = await import("../scripts/large-release-interlock.mjs");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
    );
    const sha = "a".repeat(40),
      id = "11111111-1111-4111-8111-111111111111",
      account = (await import("../scripts/release-backup.mjs")).accountId;
    const images = Object.fromEntries(
      ["pdf", "office", "image"].map((kind) => [
        kind,
        `registry.cloudflare.com/${account}/unnc-${kind}@sha256:${"c".repeat(64)}`,
      ]),
    );
    const record = {
      phase: "upload-starting",
      sourceSha: sha,
      runId: "123",
      owner: "old",
      activeVersionId: id,
      images,
    };
    db.prepare("INSERT INTO task_sync_state VALUES(?,?)").run(
      largeReleaseCheckpointKey,
      JSON.stringify(record),
    );
    db.prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)").run(
      '{"enabled":true}',
    );
    db.prepare("INSERT INTO study_writer_lease VALUES('study','new',?)").run(
      Date.now() + 60000,
    );
    const query = async (sql, params = []) => ({
      results: /^\s*SELECT/i.test(sql)
        ? db.prepare(sql).all(...params)
        : (db.prepare(sql).run(...params), []),
    });
    const state = {
      active: { id, version: { resources: { bindings: [] } } },
      latestVersionId: id,
      migrationTag: "v1",
    };
    const options = {
      query,
      owner: "new",
      runId: "124",
      sha,
      expectedRunId: "123",
      expectedActiveVersion: id,
      readState: async () => state,
      verifySource: async () => {},
      verifyImages: async () => true,
      verifyContainers: async () => true,
    };
    const result = await recordUnknownUploadObservation(options);
    assert.deepEqual(result, {
      phase: "upload-starting",
      outcome: "upload-result-unknown",
      retryAllowed: false,
    });
    const current = JSON.parse(
      db
        .prepare("SELECT payload FROM task_sync_state WHERE id=?")
        .get(largeReleaseCheckpointKey).payload,
    );
    assert.equal(current.phase, "upload-starting");
    assert.equal(current.uploadObservations.length, 1);
    await assert.rejects(assertNoUnfinishedLargeRelease({ query }));
    await assert.rejects(recordUnknownUploadObservation(options));
    await assert.rejects(
      recordUnknownUploadObservation({
        ...options,
        runId: "125",
        readState: async () => ({
          ...state,
          latestVersionId: "22222222-2222-4222-8222-222222222222",
        }),
      }),
    );
    await assert.rejects(
      recordUnknownUploadObservation({
        ...options,
        runId: "125",
        owner: "wrong",
      }),
    );
    db.prepare(
      "UPDATE task_sync_state SET payload=? WHERE id='site:maintenance'",
    ).run('{"enabled":false}');
    await assert.rejects(
      recordUnknownUploadObservation({ ...options, runId: "125" }),
    );
  } finally {
    db.close();
  }
});

test("explicit unverified release accepts only a fully identified live activation", async () => {
  const record = {
    phase: "activation-live-unverified",
    activationVersionId: "11111111-1111-4111-8111-111111111111",
    activationRunId: "12345",
    sourceSha: "a".repeat(40),
  };
  const query = (entry) => async () => ({
    results: [{ payload: JSON.stringify(entry) }],
  });
  await assert.rejects(
    assertNoUnfinishedLargeRelease({ query: query(record) }),
  );
  assert.deepEqual(
    await assertNoUnfinishedLargeRelease({
      query: query(record),
      allowLiveUnverified: true,
    }),
    {
      unverifiedVersionId: record.activationVersionId,
      selection: undefined,
      checkpointPayload: JSON.stringify(record),
    },
  );
  for (const entry of [
    { ...record, phase: "upload-starting" },
    { ...record, activationVersionId: "invalid" },
    { ...record, sourceSha: "invalid" },
    { ...record, activationRunId: "invalid" },
  ])
    await assert.rejects(
      assertNoUnfinishedLargeRelease({
        query: query(entry),
        allowLiveUnverified: true,
      }),
    );
});

test("code release lineage preserves old acceptance and rejects stale or unleased writes", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { recordUnverifiedCodeRelease } =
    await import("../scripts/large-release-interlock.mjs");
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL)",
  );
  const old = {
    phase: "activation-live-unverified",
    sourceSha: "a".repeat(40),
    activationRunId: "123",
    activationVersionId: "11111111-1111-4111-8111-111111111111",
  };
  const payload = JSON.stringify(old);
  db.prepare("INSERT INTO task_sync_state VALUES (?,?)").run(
    "release:large-container-provision:v1",
    payload,
  );
  db.prepare("INSERT INTO study_writer_lease VALUES ('study',?,?)").run(
    "holder",
    Date.now() + 60000,
  );
  const query = async (statement, args = []) => ({
    results: /^SELECT/.test(statement)
      ? db.prepare(statement).all(...args)
      : (db.prepare(statement).run(...args), []),
  });
  const options = {
    query,
    checkpointPayload: payload,
    owner: "holder",
    versionId: "22222222-2222-4222-8222-222222222222",
    previousVersionId: old.activationVersionId,
    sourceSha: "b".repeat(40),
    status: "selecting",
  };
  await assert.rejects(
    recordUnverifiedCodeRelease({ ...options, owner: "wrong" }),
    /unconfirmed/,
  );
  const intent = await recordUnverifiedCodeRelease(options);
  await assert.rejects(assertNoUnfinishedLargeRelease({ query }));
  const pending = await assertNoUnfinishedLargeRelease({
    query,
    allowLiveUnverified: true,
  });
  assert.equal(pending.selection.versionId, options.versionId);
  const done = await recordUnverifiedCodeRelease({
    ...options,
    checkpointPayload: intent,
    status: "selected",
  });
  const saved = JSON.parse(done);
  assert.equal(saved.phase, old.phase);
  assert.equal(saved.activationVersionId, old.activationVersionId);
  assert.equal(saved.sourceSha, old.sourceSha);
  assert.equal(saved.activationRunId, old.activationRunId);
  assert.deepEqual(saved.ordinaryCodeRelease, {
    status: "selected",
    versionId: options.versionId,
    previousVersionId: options.previousVersionId,
    sourceSha: options.sourceSha,
  });
  await assert.rejects(assertNoUnfinishedLargeRelease({ query }));
  const next = await assertNoUnfinishedLargeRelease({
    query,
    allowLiveUnverified: true,
  });
  assert.equal(next.unverifiedVersionId, options.versionId);
  await assert.rejects(
    recordUnverifiedCodeRelease({
      ...options,
      versionId: "33333333-3333-4333-8333-333333333333",
    }),
    /unconfirmed/,
  );
  db.close();
});
