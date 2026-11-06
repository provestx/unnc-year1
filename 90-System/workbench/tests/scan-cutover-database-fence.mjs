// Isolated feasibility experiment only: not a production migration or enablement.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: a database send fence blocks old reserved attempts while accounting for pre-fence sends`, async (t) => {
    let db;
    if (runtime === "SQLite") {
      const sql = new DatabaseSync(":memory:");
      t.after(() => sql.close());
      db = sqliteDriver(sql);
    } else {
      const mf = new Miniflare({
        modules: true,
        script: "export default {fetch(){return new Response('synthetic')}}",
        compatibilityDate: "2026-05-15",
        host: "127.0.0.1",
        port: 0,
        inspectorPort: 0,
        cf: false,
        log: new NoOpLog(),
        d1Databases: { DB: "cutover-isolated" },
        d1Persist: false,
        outboundService: () => {
          throw Error("OUTBOUND_DISABLED");
        },
      });
      t.after(() => mf.dispose());
      db = await mf.getD1Database("DB");
    }
    const schema = fs
      .readFileSync(
        new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
        "utf8",
      )
      .replace(/^--.*$/gm, "");
    for (const statement of schema
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
    const add = (id, owner, state, amount = 10) =>
      db
        .prepare(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, ?, ?)",
        )
        .bind(id, owner, "a".repeat(64), amount, state);
    const alice = "native:alice",
      bob = "native:bob";
    await db.batch([
      add("old-delayed", alice, "reserved"),
      add("old-already-sent", alice, "sent", 11),
      add("old-unknown", bob, "unknown", 13),
    ]);
    // DDL, outstanding legacy inventory and fence are installed together; a
    // failure leaves the old database untouched. New permits are server-owned.
    await db.batch([
      db.prepare(
        "CREATE TABLE synthetic_cutover_permits(attempt_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL,principal_key TEXT NOT NULL)",
      ),
      db.prepare(`CREATE TRIGGER synthetic_permit_precedes_attempt BEFORE INSERT ON synthetic_cutover_permits
        WHEN EXISTS (SELECT 1 FROM ai_daily_usage u WHERE u.attempt_id=NEW.attempt_id)
        BEGIN SELECT RAISE(ABORT,'LEGACY_ATTEMPT'); END`),
      db.prepare(
        "CREATE TABLE synthetic_legacy_exposure(attempt_id TEXT PRIMARY KEY, state TEXT NOT NULL, reserved_cost_micros INTEGER NOT NULL)",
      ),
      db.prepare(
        "INSERT INTO synthetic_legacy_exposure SELECT attempt_id,state,reserved_cost_micros FROM ai_daily_usage WHERE state IN ('sent','unknown')",
      ),
      db.prepare(`CREATE TRIGGER synthetic_old_dispatch_fence BEFORE UPDATE OF state ON ai_daily_usage
        WHEN OLD.state='reserved' AND NEW.state='sent' AND NOT EXISTS
          (SELECT 1 FROM synthetic_cutover_permits p WHERE p.attempt_id=NEW.attempt_id AND p.request_hash=NEW.request_hash AND p.principal_key=NEW.principal_key)
        BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END`),
      db.prepare(`CREATE TRIGGER synthetic_no_sent_insert BEFORE INSERT ON ai_daily_usage
        WHEN NEW.state='sent' AND NOT EXISTS (SELECT 1 FROM synthetic_cutover_permits p
          WHERE p.attempt_id=NEW.attempt_id AND p.request_hash=NEW.request_hash AND p.principal_key=NEW.principal_key)
        BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END`),
    ]);
    const legacy = await db
      .prepare(
        "SELECT attempt_id,state,reserved_cost_micros FROM synthetic_legacy_exposure ORDER BY attempt_id",
      )
      .all();
    assert.deepEqual(
      legacy.results.map((r) => [
        r.attempt_id,
        r.state,
        r.reserved_cost_micros,
      ]),
      [
        ["old-already-sent", "sent", 11],
        ["old-unknown", "unknown", 13],
      ],
    );
    await assert.rejects(
      db
        .prepare(
          "UPDATE ai_daily_usage SET state='sent' WHERE attempt_id='old-delayed'",
        )
        .run(),
    );
    await assert.rejects(
      db
        .prepare(
          "INSERT INTO synthetic_cutover_permits VALUES('old-delayed',?,?)",
        )
        .bind("a".repeat(64), alice)
        .run(),
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT state FROM ai_daily_usage WHERE attempt_id='old-delayed'",
          )
          .first()
      ).state,
      "reserved",
    );
    await assert.rejects(add("old-direct", alice, "sent").run());
    // Already-sent legacy work remains accounted for and can settle; the
    // fence does not pretend it cancelled a provider request.
    await db
      .prepare(
        "UPDATE ai_daily_usage SET state='settled',charged_cost_micros=7 WHERE attempt_id='old-already-sent'",
      )
      .run();
    // The new path allocates its permit and reservation in one transaction.
    await db.batch([
      db
        .prepare("INSERT INTO synthetic_cutover_permits VALUES('new-bob',?,?)")
        .bind("a".repeat(64), bob),
      add("new-bob", bob, "prepared"),
      db.prepare(
        "UPDATE ai_daily_usage SET state='reserved' WHERE attempt_id='new-bob' AND state='prepared'",
      ),
    ]);
    await assert.rejects(
      db
        .prepare(
          "UPDATE ai_daily_usage SET principal_key=?,state='sent' WHERE attempt_id='new-bob'",
        )
        .bind(alice)
        .run(),
    );
    await db
      .prepare(
        "UPDATE ai_daily_usage SET state='sent' WHERE attempt_id='new-bob' AND state='reserved'",
      )
      .run();
    const sent = await db
      .prepare(
        "SELECT principal_key,state FROM ai_daily_usage WHERE attempt_id='new-bob'",
      )
      .first();
    assert.equal(sent.principal_key, bob);
    assert.equal(sent.state, "sent");
    assert.equal(
      (
        await db
          .prepare(
            "SELECT state FROM ai_daily_usage WHERE attempt_id='old-unknown'",
          )
          .first()
      ).state,
      "unknown",
    );
  });
}

test("D1: the fence stops the actual legacy daily-usage send transition", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {D1DailyUsage} from "./cloud/intake/daily-usage.ts";export {installDispatchFence,verifiedDispatchFence} from "./cloud/intake/dispatch-cutover.ts";export {parallelIntakeReady} from "./cloud/intake/automatic-runner-lease.ts";',
  });
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "cutover-actual-ledger" },
    d1Persist: false,
    outboundService: () => {
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    )
    .run();
  const schema = fs
    .readFileSync(
      new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
      "utf8",
    )
    .replace(/^--.*$/gm, "");
  for (const statement of schema
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  await db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .bind(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    )
    .run();
  const ledger = new api.D1DailyUsage(db, {
    now: () => new Date("2026-11-05T12:00:00Z"),
    disableMonetaryLimits: true,
  });
  const request = {
    principalKey: `native:${crypto.randomUUID()}`,
    attemptId: crypto.randomUUID(),
    requestHash: "b".repeat(64),
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1000,
  };
  assert.equal(await api.parallelIntakeReady(db), false);
  await ledger.reserve(request);
  const beforeStart = performance.now();
  for (let i = 0; i < 3; i++)
    await ledger.reserve({ ...request, attemptId: crypto.randomUUID() });
  const beforeMs = performance.now() - beforeStart;
  await assert.rejects(api.installDispatchFence(db));
  assert.equal(
    await db
      .prepare(
        "SELECT id FROM workbench_snapshot WHERE id='model-dispatch-fence:v1'",
      )
      .first(),
    null,
  );
  await db
    .prepare(
      "INSERT INTO task_sync_state VALUES('site:maintenance','{\"enabled\":true}')",
    )
    .run();
  const pending = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, 999, 'unknown')",
    )
    .bind(pending, request.principalKey, "c".repeat(64))
    .run();
  // An invalid preexisting marker refuses installation before mutation.
  await db
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('model-dispatch-fence:v1','{\"conflict\":true}')",
    )
    .run();
  await assert.rejects(api.installDispatchFence(db));
  assert.equal(
    await db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='model_dispatch_fence_update'",
      )
      .first(),
    null,
  );
  assert.equal(
    await db
      .prepare("SELECT id FROM workbench_snapshot WHERE id=?")
      .bind(`model-dispatch-legacy:${pending}`)
      .first(),
    null,
  );
  await db
    .prepare(
      "DELETE FROM workbench_snapshot WHERE id='model-dispatch-fence:v1'",
    )
    .run();
  // The inventory is bounded even when historical outcomes outnumber slots.
  await db
    .prepare(
      `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<256)
    INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state)
    SELECT printf('legacy-%03d',x),'2026-11-05',?,'upload',?,0,1,'sent' FROM n`,
    )
    .bind(request.principalKey, "d".repeat(64))
    .run();
  await assert.rejects(api.installDispatchFence(db));
  assert.equal(
    await db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='model_dispatch_fence_update'",
      )
      .first(),
    null,
  );
  // Retain 21 synthetic sent records plus the unknown record above.
  await db
    .prepare(
      "DELETE FROM ai_daily_usage WHERE attempt_id LIKE 'legacy-%' AND CAST(substr(attempt_id,8) AS INTEGER)>21",
    )
    .run();
  const failAfterDdl = {
    prepare: db.prepare.bind(db),
    batch: (statements) =>
      db.batch([...statements, db.prepare("SELECT json('invalid')")]),
  };
  await assert.rejects(api.installDispatchFence(failAfterDdl));
  assert.equal(
    await db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name='model_dispatch_fence_update'",
      )
      .first(),
    null,
  );
  assert.equal(
    await db
      .prepare("SELECT id FROM workbench_snapshot WHERE id=?")
      .bind(`model-dispatch-legacy:${pending}`)
      .first(),
    null,
  );
  const lostResponse = {
    prepare: db.prepare.bind(db),
    async batch(statements) {
      await db.batch(statements);
      throw Error("synthetic lost response");
    },
  };
  await api.installDispatchFence(lostResponse);
  await api.installDispatchFence(db); // exact readback: idempotent retry
  assert.equal(await api.parallelIntakeReady(db), true);
  const snapshot = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(`model-dispatch-legacy:${pending}`)
    .first();
  assert.equal(JSON.parse(snapshot.payload).reservedCostMicros, 999);
  const preserved = await db
    .prepare(
      "SELECT count(*) AS n, SUM(reserved_cost_micros) AS total FROM ai_daily_usage WHERE state IN ('sent','unknown')",
    )
    .first();
  const inventoried = await db
    .prepare(
      "SELECT count(*) AS n FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%'",
    )
    .first();
  assert.equal(preserved.n, 22);
  assert.equal(preserved.total, 1020);
  assert.equal(inventoried.n, 22);
  const afterStart = performance.now();
  for (let i = 0; i < 3; i++)
    await ledger.reserve({ ...request, attemptId: crypto.randomUUID() });
  const afterMs = performance.now() - afterStart;
  process.stdout.write(
    `synthetic D1 reserve: 3 before ${beforeMs.toFixed(1)} ms, 3 after ${afterMs.toFixed(1)} ms\n`,
  );
  await assert.rejects(ledger.beforeSend(request), { code: "ATTEMPT_REPLAY" });
  const row = await db
    .prepare("SELECT state,sent_at FROM ai_daily_usage WHERE attempt_id=?")
    .bind(request.attemptId)
    .first();
  assert.equal(row.state, "reserved");
  assert.equal(row.sent_at, null);
  const other = {
    ...request,
    principalKey: `native:${crypto.randomUUID()}`,
    attemptId: crypto.randomUUID(),
  };
  await ledger.reserve(other);
  await ledger.beforeSend(other);
  const newRow = await db
    .prepare(
      "SELECT state,principal_key FROM ai_daily_usage WHERE attempt_id=?",
    )
    .bind(other.attemptId)
    .first();
  assert.equal(newRow.state, "sent");
  assert.equal(newRow.principal_key, other.principalKey);
  await ledger.settle(other, { billing: "unknown" });
  assert.equal(
    await db
      .prepare("SELECT id FROM workbench_snapshot WHERE id=?")
      .bind(`model-dispatch-permit:${other.attemptId}`)
      .first(),
    null,
  );
  await assert.rejects(ledger.beforeSend(other), { code: "ATTEMPT_REPLAY" });
  const hundred = {
    ...other,
    attemptId: crypto.randomUUID(),
    purpose: "practice",
    questions: 100,
  };
  await ledger.reserve(hundred);
  const over = { ...hundred, attemptId: crypto.randomUUID(), questions: 1 };
  await assert.rejects(ledger.reserve(over), { code: "USAGE_LIMIT" });
  assert.equal(
    await db
      .prepare("SELECT id FROM workbench_snapshot WHERE id=?")
      .bind(`model-dispatch-permit:${over.attemptId}`)
      .first(),
    null,
  );
  // An installed but damaged fence cannot silently fall back to serial mode.
  await db.prepare("DROP TRIGGER model_dispatch_fence_update").run();
  await assert.rejects(api.parallelIntakeReady(db), { code: "UNAVAILABLE" });
});

test("owner handoff binds actual version, current session, backup evidence and live lease to installation", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {installOwnerDispatchFence} from "./cloud/intake/dispatch-cutover.ts";',
  });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = sqliteDriver(sql);
  sql.exec(`CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,role TEXT NOT NULL);
    CREATE TABLE auth_sessions(user_id TEXT,token_hash TEXT,role TEXT,created_at INTEGER,last_seen_at INTEGER,expires_at INTEGER);
    CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY,user_id TEXT,revision TEXT);`);
  sql.exec(
    fs.readFileSync(
      new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
      "utf8",
    ),
  );
  const now = Date.now(),
    owner = {
      id: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      sessionHash: "a".repeat(64),
    };
  const legacyInsert = sql.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, 10, 'unknown')",
  );
  for (let index = 0; index < 22; index++)
    legacyInsert.run(
      `legacy-handoff-${index}`,
      `native:${owner.id}`,
      "e".repeat(64),
    );
  const handoff = {
    candidateId: crypto.randomUUID(),
    sourceSha: "b".repeat(40),
    backupSha256: "c".repeat(64),
    artifactId: "123",
    runId: "456",
    leaseOwner: "cutover:456",
  };
  const actual = {
    versionId: handoff.candidateId,
    sourceSha: handoff.sourceSha,
  };
  sql
    .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
    .run('{"enabled":true}');
  sql.prepare("INSERT INTO auth_users VALUES(?,'user')").run(owner.id);
  sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,?)")
    .run(owner.id, owner.revision);
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(owner.id, owner.sessionHash, now - 1000, now, now + 60000);
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run(handoff.leaseOwner, now + 60000);
  const installed = () =>
    sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE type='trigger' AND name='model_dispatch_fence_update'",
      )
      .get().n;
  await assert.rejects(
    api.installOwnerDispatchFence(
      db,
      { ...actual, versionId: crypto.randomUUID() },
      handoff,
      owner,
    ),
  );
  await assert.rejects(
    api.installOwnerDispatchFence(db, actual, handoff, owner),
  ); // no publisher evidence
  assert.equal(installed(), 0);
  sql
    .prepare(
      "INSERT INTO task_sync_state VALUES('scan-cutover:release-evidence:v1:456',?)",
    )
    .run(JSON.stringify({ version: 1, ...handoff }));
  sql.prepare("UPDATE study_writer_lease SET expires_at=?").run(now - 1);
  await assert.rejects(
    api.installOwnerDispatchFence(db, actual, handoff, owner),
  );
  assert.equal(installed(), 0);
  sql.prepare("UPDATE study_writer_lease SET expires_at=?").run(now + 60000);
  await assert.rejects(
    api.installOwnerDispatchFence(db, actual, handoff, {
      ...owner,
      sessionHash: "d".repeat(64),
    }),
  );
  assert.equal(installed(), 0);
  const nextHandoff = {
    ...handoff,
    runId: "457",
    artifactId: "124",
    leaseOwner: "cutover:457",
  };
  sql
    .prepare("UPDATE study_writer_lease SET owner=?")
    .run(nextHandoff.leaseOwner);
  await assert.rejects(
    api.installOwnerDispatchFence(db, actual, handoff, owner),
  );
  sql
    .prepare(
      "INSERT INTO task_sync_state VALUES('scan-cutover:release-evidence:v1:457',?)",
    )
    .run(JSON.stringify({ version: 1, ...nextHandoff }));
  await api.installOwnerDispatchFence(db, actual, nextHandoff, owner);
  assert.equal(installed(), 1);
  assert.equal(
    sql
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'scan-cutover:release-evidence:v1:%'",
      )
      .get().n,
    2,
  );
  await assert.rejects(
    api.installOwnerDispatchFence(db, actual, handoff, owner),
  );
});

test("synthetic full handoff records downloaded backup, installs as owner and confirms fence", async (t) => {
  const { recordScanCutoverEvidence } =
    await import("../scripts/record-scan-cutover-evidence.mjs");
  const { confirmScanCutover, verifyInstalledScanFence } =
    await import("../scripts/confirm-scan-cutover.mjs");
  const { databaseId } = await import("../scripts/release-backup.mjs");
  const os = await import("node:os"),
    path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "full-handoff-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const backup = path.join(root, "backup"),
    downloaded = path.join(root, "downloaded");
  fs.mkdirSync(backup);
  fs.mkdirSync(downloaded);
  const sha = "b".repeat(40),
    candidateId = crypto.randomUUID(),
    activeId = crypto.randomUUID();
  fs.writeFileSync(path.join(backup, "database.sql"), "synthetic sql");
  fs.writeFileSync(
    path.join(backup, "recovery.json"),
    JSON.stringify({
      databaseId,
      sha,
      capturedAt: new Date().toISOString(),
      recovery: { bookmark: "synthetic" },
    }),
  );
  for (const file of ["database.sql", "recovery.json"])
    fs.copyFileSync(path.join(backup, file), path.join(downloaded, file));
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    EXPECTED_RELEASE_SHA: sha,
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "1",
    UNNC_LEASE_OWNER: "release:123",
    RELEASE_BACKUP_ARTIFACT_ID: "456",
    RELEASE_VERIFIED_BACKUP_DIR: downloaded,
  };
  const api = await stage2Api(t, {
    additionalExports:
      'export {installOwnerDispatchFence} from "./cloud/intake/dispatch-cutover.ts";',
  });
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = sqliteDriver(sql);
  sql.exec(
    `CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE task_sync_state(id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires_at INTEGER NOT NULL);CREATE TABLE auth_users(id TEXT PRIMARY KEY,role TEXT NOT NULL);CREATE TABLE auth_sessions(user_id TEXT,token_hash TEXT,role TEXT,created_at INTEGER,last_seen_at INTEGER,expires_at INTEGER);CREATE TABLE platform_owner(singleton INTEGER PRIMARY KEY,user_id TEXT,revision TEXT);`,
  );
  sql.exec(
    fs.readFileSync(
      new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
      "utf8",
    ),
  );
  const now = Date.now(),
    owner = {
      id: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      sessionHash: "a".repeat(64),
    };
  sql
    .prepare("INSERT INTO task_sync_state VALUES('site:maintenance',?)")
    .run('{"enabled":true}');
  sql
    .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
    .run(env.UNNC_LEASE_OWNER, now + 60000);
  const legacyRecords = sql.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, 10, 'unknown')",
  );
  for (let index = 0; index < 22; index++)
    legacyRecords.run(
      `legacy-full-${index}`,
      `native:${owner.id}`,
      "e".repeat(64),
    );
  sql.prepare("INSERT INTO auth_users VALUES(?,'user')").run(owner.id);
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(owner.id, owner.sessionHash, now - 1000, now, now + 60000);
  sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,?)")
    .run(owner.id, owner.revision);
  const query = async (text, params = []) => {
    const statement = sql.prepare(text);
    return {
      results: /^\s*SELECT/i.test(text)
        ? statement.all(...params)
        : (statement.run(...params), []),
    };
  };
  const options = {
    env,
    directory: backup,
    activeId,
    candidateId,
    artifactId: "456",
    query,
    lock: async () => ({ held: true }),
    staged: async () => ({
      candidate: {
        version: {
          annotations: { "workers/message": `UNNC Study 1.1 ${sha}` },
          resources: {
            bindings: [
              { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
            ],
          },
        },
      },
    }),
  };
  const receipt = await recordScanCutoverEvidence(options);
  assert.equal(await confirmScanCutover(receipt, { query }), false);
  assert.equal(await verifyInstalledScanFence({ query }), false);
  const nextEnv = {
    ...env,
    GITHUB_RUN_ID: "124",
    UNNC_LEASE_OWNER: "release:124",
    RELEASE_BACKUP_ARTIFACT_ID: "457",
  };
  sql
    .prepare("UPDATE study_writer_lease SET owner=? WHERE id='study'")
    .run(nextEnv.UNNC_LEASE_OWNER);
  const nextReceipt = await recordScanCutoverEvidence({
    ...options,
    env: nextEnv,
    artifactId: "457",
  });
  assert.equal(
    sql
      .prepare(
        "SELECT count(*) n FROM task_sync_state WHERE id LIKE 'scan-cutover:release-evidence:v1:%'",
      )
      .get().n,
    2,
  );
  await assert.rejects(
    api.installOwnerDispatchFence(
      db,
      { versionId: candidateId, sourceSha: sha },
      receipt,
      owner,
    ),
  );
  await api.installOwnerDispatchFence(
    db,
    { versionId: candidateId, sourceSha: sha },
    nextReceipt,
    owner,
  );
  assert.equal(await confirmScanCutover(receipt, { query }), false);
  assert.equal(await confirmScanCutover(nextReceipt, { query }), true);
  assert.equal(await verifyInstalledScanFence({ query }), true);
  assert.equal(
    sql
      .prepare(
        "SELECT count(*) AS n FROM workbench_snapshot WHERE id LIKE 'model-dispatch-legacy:%'",
      )
      .get().n,
    22,
  );
  const { checkRangeActivationReadiness } =
    await import("../scripts/range-activation-readiness.mjs");
  const readinessInput = {
    db,
    leaseOwner: nextEnv.UNNC_LEASE_OWNER,
    sourceRevision: sha,
    requireParallel: true,
    candidateVersionId: candidateId,
    cutoverReceipt: nextReceipt,
    async assertLease(expected) {
      assert.equal(
        sql
          .prepare("SELECT owner FROM study_writer_lease WHERE id='study'")
          .get().owner,
        expected,
      );
    },
    async inspectMigration() {
      return { state: "already-applied-readback-confirmed", migration: "0024" };
    },
    confirmFence: (receipt) => confirmScanCutover(receipt, { query }),
  };
  assert.equal(
    (await checkRangeActivationReadiness(readinessInput)).parallelFenceVerified,
    true,
  );
  sql.exec("DROP TRIGGER model_dispatch_fence_update");
  await assert.rejects(
    checkRangeActivationReadiness(readinessInput),
    /cutover/,
  );
  assert.equal(await confirmScanCutover(nextReceipt, { query }), false);
  assert.equal(await verifyInstalledScanFence({ query }), false);
});
