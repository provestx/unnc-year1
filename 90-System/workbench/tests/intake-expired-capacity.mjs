// Disposable native D1/R2, synthetic originals, and no parser/model network.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  observeD1Failures,
  recordD1Catalog,
  settledUploadDiagnostic,
} from "./fixtures/d1-failure-diagnostics.mjs";
import {
  fixtureSchema,
  principal,
  draft,
  pdfBytes,
} from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-capacity-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { Miniflare, NoOpLog } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    resolveDir: app,
    loader: "ts",
    contents: ["service", "repository", "adapters"]
      .map((entry) => `export * from "./cloud/intake/${entry}.ts";`)
      .join(""),
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { IntakeService, IntakeRepository, R2PrivateStorage } = await import(
  pathToFileURL(path.join(temp, "api.mjs"))
);
const now = "2026-10-17T12:00:00.000Z";
const expired = "2026-10-17T11:59:59.999Z";
const live = "2026-10-17T12:00:00.001Z";
const who = principal();
const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  intakeId: status.intakeId,
  expectedRevision: status.revision,
});
const capacityError = (error) =>
  error.code === "INVALID_INPUT" && error.status === 413;
const uploadCapacityError = (error) =>
  error.diagnostic?.reason === "ACTIVE_INTAKES" &&
  ((error.code === "USAGE_LIMIT" &&
    error.status === 429 &&
    error.diagnostic.stage === "preflight") ||
    (error.code === "UNAVAILABLE" &&
      error.status === 503 &&
      error.diagnostic.stage === "after_write_failure"));
const executionBusy = (error) =>
  error.code === "UNAVAILABLE" &&
  error.status === 503 &&
  error.retryable === true;
const conflict = (error) =>
  error.code === "REVISION_CONFLICT" && error.status === 409;
function running(record, deadline = expired) {
  record.status.state = "awaiting_confirmation";
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "running",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.workDeadline = deadline;
  return record;
}
async function fixture(t) {
  let clock = now;
  let outbound = 0,
    modelCalls = 0,
    parserCalls = 0;
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('synthetic'); } };",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-intake-capacity" },
    d1Persist: false,
    r2Buckets: ["BUCKET"],
    r2Persist: false,
    outboundService() {
      outbound++;
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(async () => {
    await mf.dispose();
    assert.equal(outbound, 0);
    assert.equal(modelCalls, 0);
    assert.equal(parserCalls, 0);
  });
  const db = observeD1Failures(await mf.getD1Database("DB"));
  await db.batch(
    (
      fixtureSchema +
      fs.readFileSync(
        path.join(app, "cloud/migrations/0012-ai-daily-usage.sql"),
        "utf8",
      )
    )
      .replace(/^--.*$/gm, "")
      .split(";")
      .map((sql) => sql.trim())
      .filter(Boolean)
      .map((sql) => db.prepare(sql)),
  );
  await recordD1Catalog(db, "capacity_fixture_catalog");
  const repo = new IntakeRepository(db);
  const storage = new R2PrivateStorage(await mf.getR2Bucket("BUCKET"));
  const service = new IntakeService({
    repository: repo,
    storage,
    now: () => new Date(clock),
    requestDrivenIntake: true,
    parser: {
      async parse() {
        parserCalls++;
        throw Error("PARSER_NOT_AUTHORIZED");
      },
    },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        modelCalls++;
        throw Error("MODEL_NOT_AUTHORIZED");
      },
    },
    validator: async () => {
      throw Error("VALIDATOR_NOT_AUTHORIZED");
    },
    tasks: {
      async prepare() {
        throw Error("TASKS_NOT_AUTHORIZED");
      },
      async verify() {},
    },
    taskChecks: () => [],
  });
  const upload = () =>
    service.upload(who, {
      operationId: crypto.randomUUID(),
      filename: "synthetic.pdf",
      bytes: pdfBytes,
    });
  async function save(record) {
    await db
      .prepare(
        "UPDATE material_intakes SET state=?,revision=?,attempt=?,retention_until=?,payload=? WHERE intake_id=?",
      )
      .bind(
        record.status.state,
        record.status.revision,
        record.status.attempt,
        record.status.retentionUntil,
        JSON.stringify(record),
        record.status.intakeId,
      )
      .run();
  }
  async function seed(count, modify = (record) => record) {
    const records = [];
    for (let i = 0; i < count; i++) {
      const status = await upload();
      const record = modify(await repo.load(status.intakeId));
      await save(record);
      records.push(record);
    }
    return records;
  }
  return {
    db,
    repo,
    service,
    storage,
    upload,
    seed,
    save,
    setNow: (value) => {
      clock = value;
    },
    usage: () => repo.usage(who.accountId, now.slice(0, 10), now),
  };
}
async function oldEvidence(f, records) {
  return {
    rows: await Promise.all(
      records.map(async (record) =>
        f.db
          .prepare("SELECT * FROM material_intakes WHERE intake_id=?")
          .bind(record.status.intakeId)
          .first(),
      ),
    ),
    calls: (
      await f.db
        .prepare("SELECT * FROM material_model_calls ORDER BY attempt_id")
        .all()
    ).results,
    budget: (
      await f.db.prepare("SELECT * FROM workbench_snapshot ORDER BY id").all()
    ).results,
    dailyUsage: (
      await f.db
        .prepare("SELECT * FROM ai_daily_usage ORDER BY attempt_id")
        .all()
    ).results,
    originals: await Promise.all(
      records.map((record) => f.storage.get(record.original.privateStorageKey)),
    ),
  };
}

test("metadata and both lists report exact admission slots for queued, running, expired, UNKNOWN and review records without writes", async (t) => {
  const f = await fixture(t);
  const cases = [
    ["queued", (r) => r, true, false],
    [
      "expired-staged",
      (r) => {
        r.status.retentionUntil = expired;
        return r;
      },
      false,
      false,
    ],
    ["running", (r) => running(r, live), true, true],
    ["expired-running", (r) => running(r), false, false],
    [
      "unknown",
      (r) => {
        running(r);
        r.status.modelJob.state = "unknown";
        r.workDeadline = null;
        return r;
      },
      false,
      false,
    ],
    [
      "review",
      (r) => {
        running(r);
        r.status.modelJob.state = "complete";
        r.workDeadline = null;
        r.draft = { revision: r.status.revision, value: draft(false) };
        r.status.draft = structuredClone(r.draft);
        return r;
      },
      false,
      false,
    ],
    [
      "legacy-draft",
      (r) => {
        r.status.state = "awaiting_confirmation";
        r.draft = { revision: r.status.revision, value: draft(false) };
        r.status.draft = structuredClone(r.draft);
        return r;
      },
      true,
      false,
    ],
    [
      "malformed-deadline",
      (r) => running(r, "not-a-canonical-date"),
      true,
      true,
    ],
  ];
  const records = [];
  for (const [, modify] of cases) records.push(...(await f.seed(1, modify)));
  const before = await oldEvidence(f, records);
  const pending = await f.service.pending(who),
    legacy = await f.service.legacy(who);
  for (const [index, [name, , pendingSlot, executionSlot]] of cases.entries()) {
    const id = records[index].status.intakeId;
    const expected = { pending: pendingSlot, executing: executionSlot };
    const metadata = await f.service.metadata(who, id);
    assert.deepEqual(metadata.capacity, expected, name);
    assert.deepEqual(
      legacy.items.find((r) => r.intakeId === id).capacity,
      expected,
      name,
    );
    assert.equal(
      pending.items.some((r) => r.intakeId === id),
      pendingSlot,
      name,
    );
    if (pendingSlot)
      assert.deepEqual(
        pending.items.find((r) => r.intakeId === id).capacity,
        expected,
        name,
      );
  }
  const usage = await f.usage();
  assert.equal(usage.active, cases.filter(([, , slot]) => slot).length);
  assert.equal(usage.executing, cases.filter(([, , , slot]) => slot).length);
  assert.deepEqual(await oldEvidence(f, records), before);
});

test("five expired running nondrafts release capacity without mutating old rows, fees or R2 originals", async (t) => {
  const f = await fixture(t);
  const old = await f.seed(5, (record) => running(record));
  for (const record of old) {
    const attemptId = crypto.randomUUID();
    await f.db
      .prepare("INSERT INTO material_model_calls VALUES(?,?,'pending',?)")
      .bind(
        attemptId,
        record.status.intakeId,
        JSON.stringify({
          billing: "unknown",
          reservedCostMicros: 1000000,
          sentCount: 1,
        }),
      )
      .run();
    await f.db
      .prepare(
        "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,reserved_at,sent_at) VALUES(?,?,?,'upload',?,0,1000000,NULL,'sent',?,?)",
      )
      .bind(
        attemptId,
        now.slice(0, 10),
        `native:${who.accountId}`,
        "a".repeat(64),
        "2026-10-17T11:00:00.000Z",
        "2026-10-17T11:00:01.000Z",
      )
      .run();
  }
  await f.db
    .prepare("INSERT INTO workbench_snapshot VALUES('synthetic-budget',?)")
    .bind(
      JSON.stringify({
        state: "unknown",
        reservedCostMicros: 5000000,
        chargedCostMicros: null,
      }),
    )
    .run();
  const before = await oldEvidence(f, old);
  assert.deepEqual(await f.usage(), {
    active: 0,
    executing: 0,
    bytes: pdfBytes.length * 5,
  });
  for (const record of old) {
    const status = await f.service.status(who, record.status.intakeId);
    assert.equal(status.modelJob.state, "unknown");
    assert.equal(status.failure.retryable, false);
    await assert.rejects(f.service.draft(who, operation(status)), conflict);
    await assert.rejects(f.service.resume(who, operation(status)), conflict);
    await assert.rejects(
      f.service.confirm(who, {
        ...operation(status),
        draftRevision: status.revision,
        classification: draft(false).classification,
        tasks: [],
      }),
      conflict,
    );
  }
  assert.equal((await f.upload()).state, "staged");
  assert.equal((await f.usage()).active, 1);
  assert.deepEqual(await oldEvidence(f, old), before);
});

for (const kind of ["live", "root-draft", "status-draft", "unknown", "manual"])
  test(`five ${kind} records allow a new queued upload without changing old evidence`, async (t) => {
    const f = await fixture(t);
    const records = await f.seed(5, (record) => {
      running(record, kind === "live" ? live : expired);
      const editable = {
        revision: record.status.revision,
        value: draft(false),
      };
      if (kind === "root-draft") record.draft = editable;
      if (kind === "status-draft") record.status.draft = editable;
      if (kind === "unknown" || kind === "manual") {
        record.workDeadline = null;
        record.status.modelJob.state =
          kind === "unknown" ? "unknown" : "complete";
        record.draft = editable;
        record.status.draft = editable;
      }
      return record;
    });
    const before = await oldEvidence(f, records);
    assert.equal((await f.usage()).active, kind === "live" ? 5 : 0);
    assert.equal((await f.usage()).executing, kind === "live" ? 5 : 0);
    assert.equal((await f.upload()).state, "staged");
    assert.equal((await f.usage()).active, kind === "live" ? 6 : 1);
    assert.deepEqual(await oldEvidence(f, records), before);
  });

test("active projection fails closed on missing, malformed or noncanonical deadline and inconsistent job/draft state", async (t) => {
  const f = await fixture(t);
  const [record] = await f.seed(1, (value) => running(value));
  const variants = [
    (value) => {
      delete value.workDeadline;
    },
    ...[
      null,
      "",
      "invalid",
      0,
      false,
      {},
      "2026-02-30T00:00:00.000Z",
      "2026-10-17T24:00:00.000Z",
      "2026-13-01T00:00:00.000Z",
      "2026-10-17T11:00:00Z",
      "2026-10-17T11:00:00.000+00:00",
      "2026-10-17",
      " 2026-10-17T11:00:00.000Z",
      live,
    ].map((deadline) => (value) => {
      value.workDeadline = deadline;
    }),
    ...["queued", "complete", "failed"].map((state) => (value) => {
      value.status.modelJob.state = state;
    }),
    (value) => {
      delete value.status.modelJob;
    },
    (value) => {
      value.status.state = "parsing";
    },
    (value) => {
      value.status.draft = false;
    },
    (value) => {
      value.draft = {};
    },
  ];
  for (const modify of variants) {
    const changed = structuredClone(record);
    modify(changed);
    await f.save(changed);
    assert.equal(
      (await f.usage()).active,
      1,
      JSON.stringify(changed.workDeadline),
    );
  }
  for (const deadline of [expired, now]) {
    await f.save({ ...record, workDeadline: deadline });
    assert.equal((await f.usage()).active, 0);
  }
  const absentDrafts = structuredClone(record);
  delete absentDrafts.draft;
  delete absentDrafts.status.draft;
  await f.save(absentDrafts);
  assert.equal((await f.usage()).active, 0);
  const mismatchedState = structuredClone(record);
  mismatchedState.status.state = "parsing";
  await f.save(mismatchedState);
  await f.db
    .prepare(
      "UPDATE material_intakes SET state='awaiting_confirmation' WHERE intake_id=?",
    )
    .bind(record.status.intakeId)
    .run();
  assert.equal((await f.usage()).active, 1);
});

test("native D1 concurrent uploads admit exactly twenty pending rows beside expired nondrafts", async (t) => {
  const f = await fixture(t);
  const old = await f.seed(5, (record) => running(record));
  const before = await oldEvidence(f, old);
  const results = await Promise.allSettled(
    Array.from({ length: 30 }, () => f.upload()),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    20,
    settledUploadDiagnostic(results),
  );
  for (const result of results.filter((result) => result.status === "rejected"))
    assert.ok(
      uploadCapacityError(result.reason),
      settledUploadDiagnostic(results),
    );
  assert.equal((await f.usage()).active, 20);
  assert.equal(
    (await f.db.prepare("SELECT count(*) AS n FROM material_intakes").first())
      .n,
    25,
  );
  assert.deepEqual(await oldEvidence(f, old), before);
});

for (const state of ["failed", "expired-projection"])
  test(`native D1 change checkpoint rejects ${state} claiming a sixth execution`, async (t) => {
    const f = await fixture(t);
    const records = await f.seed(5, (record) => running(record, live));
    const previous = structuredClone(records[0]);
    previous.status.intakeId = crypto.randomUUID();
    previous.status.revision = crypto.randomUUID();
    previous.status.state =
      state === "failed" ? "failed" : "awaiting_confirmation";
    if (state !== "failed") running(previous);
    await f.db
      .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)")
      .bind(
        previous.status.intakeId,
        previous.ownerId,
        previous.status.state,
        previous.status.revision,
        previous.status.attempt,
        previous.status.retentionUntil,
        JSON.stringify(previous),
      )
      .run();
    const next = structuredClone(previous);
    next.status.revision = crypto.randomUUID();
    next.status.state = "validating";
    next.touchedAt = now;
    next.workDeadline = live;
    await assert.rejects(f.repo.change(previous, next), executionBusy);
    assert.deepEqual(await f.repo.load(previous.status.intakeId), previous);
    assert.equal((await f.usage()).active, 5);
  });

test("expired jobs still consume the unchanged 100 MiB daily byte allowance", async (t) => {
  const f = await fixture(t);
  const records = await f.seed(5, (record) => {
    running(record);
    // Synthetic historical aggregate size; the original byte count stays exact.
    record.uploadByteLength = 20 * 1024 * 1024;
    return record;
  });
  const before = await oldEvidence(f, records);
  assert.deepEqual(await f.usage(), {
    active: 0,
    executing: 0,
    bytes: 100 * 1024 * 1024,
  });
  await assert.rejects(
    f.upload(),
    (error) =>
      error.code === "USAGE_LIMIT" &&
      error.status === 429 &&
      error.diagnostic?.reason === "DAILY_UPLOAD_BYTES" &&
      error.diagnostic.stage === "preflight",
  );
  assert.deepEqual(await oldEvidence(f, records), before);
});

function expiredStaged(record) {
  record.status.retentionUntil = expired;
  return record;
}
function withAutomatic(record, lease = null) {
  record.autoProcess = {
    version: 1,
    authorizationRevision: crypto.randomUUID(),
    grantRevision: "synthetic",
    courseId: crypto.randomUUID(),
    courseName: "Synthetic",
    generateExercises: false,
    requestedAt: record.uploadedAt,
    uploadOperationId: crypto.randomUUID(),
    uploadRequestHash: "1".repeat(64),
    sourceSha256: record.original.serverSha256,
    parseOperationId: crypto.randomUUID(),
    archiveOperationId: crypto.randomUUID(),
    revokedAt: null,
    reviewRequired: true,
    state: "queued",
    stage: "parse",
    errorCode: null,
    lease,
  };
  return record;
}

test("expired staged nondrafts free only active slots, retaining rows, originals, operations and daily bytes", async (t) => {
  const f = await fixture(t);
  f.setNow("2026-10-10T11:59:59.999Z");
  const old = await f.seed(5);
  f.setNow(now);
  const before = await oldEvidence(f, old);
  assert.ok(old.every((record) => record.status.retentionUntil === expired));
  assert.deepEqual(await f.usage(), { active: 0, executing: 0, bytes: 0 });
  assert.equal(
    (await f.service.status(who, old[0].status.intakeId)).state,
    "staged",
  );
  assert.equal(
    await f.service.process({
      intakeId: old[0].status.intakeId,
      revision: old[0].status.revision,
      attempt: old[0].status.attempt,
    }),
    false,
  );
  assert.equal((await f.upload()).state, "staged");
  assert.deepEqual(await f.usage(), {
    active: 1,
    executing: 0,
    bytes: pdfBytes.length,
  });
  assert.deepEqual(await oldEvidence(f, old), before);
});

test("staged expiry is canonical and fail-closed; retained work, drafts and live leases keep a slot", async (t) => {
  const f = await fixture(t),
    [base] = await f.seed(1, expiredStaged);
  const variants = [
    ["plain expired", (value) => value, 0],
    [
      "boundary inclusive",
      (value) => {
        value.status.retentionUntil = now;
      },
      0,
    ],
    [
      "live retention",
      (value) => {
        value.status.retentionUntil = live;
      },
      1,
    ],
    ...[
      "",
      "invalid",
      "2026-10-17T11:59:59Z",
      "2026-10-17T19:59:59.999+08:00",
      "2026-02-30T00:00:00.000Z",
    ].map((date) => [
      "invalid retention " + date,
      (value) => {
        value.status.retentionUntil = date;
      },
      1,
    ]),
    [
      "expired automatic lease",
      (value) =>
        withAutomatic(value, { token: crypto.randomUUID(), until: expired }),
      0,
    ],
    ...["paused", "failed", "cancelled"].map((state) => [
      "expired automatic " + state,
      (value) => {
        withAutomatic(value);
        value.autoProcess.state = state;
      },
      0,
    ]),
    ...["unknown", "archived", "unrecognized"].map((state) => [
      "uncertain automatic " + state,
      (value) => {
        withAutomatic(value);
        value.autoProcess.state = state;
      },
      1,
    ]),
    [
      "live automatic lease",
      (value) =>
        withAutomatic(value, { token: crypto.randomUUID(), until: live }),
      1,
    ],
    [
      "missing lease token",
      (value) => withAutomatic(value, { until: expired }),
      1,
    ],
    [
      "invalid lease token",
      (value) => withAutomatic(value, { token: "not-a-token", until: expired }),
      1,
    ],
    [
      "invalid automatic lease",
      (value) =>
        withAutomatic(value, { token: crypto.randomUUID(), until: "invalid" }),
      1,
    ],
    [
      "missing lease field",
      (value) => {
        withAutomatic(value);
        delete value.autoProcess.lease;
      },
      1,
    ],
    [
      "offset lease",
      (value) =>
        withAutomatic(value, {
          token: crypto.randomUUID(),
          until: "2026-10-17T19:59:59.999+08:00",
        }),
      1,
    ],
    [
      "root draft",
      (value) => {
        value.draft = { revision: value.status.revision, value: draft(false) };
      },
      1,
    ],
    [
      "status draft",
      (value) => {
        value.status.draft = {
          revision: value.status.revision,
          value: draft(false),
        };
      },
      1,
    ],
    ...["running", "unknown", "queued", "failed"].map((state) => [
      "model " + state,
      (value) => {
        value.status.modelJob = { state };
      },
      1,
    ]),
    [
      "work deadline",
      (value) => {
        value.workDeadline = expired;
      },
      1,
    ],
    [
      "missing work deadline",
      (value) => {
        delete value.workDeadline;
      },
      1,
    ],
    [
      "malformed automatic intent",
      (value) => {
        value.autoProcess = {};
      },
      1,
    ],
  ];
  for (const [name, modify, active] of variants) {
    const value = structuredClone(base);
    modify(value);
    await f.save(value);
    assert.equal((await f.usage()).active, active, name);
  }
  await f.save(base);
  for (const mutate of [
    (value) => {
      delete value.status.retentionUntil;
    },
    (value) => {
      value.status.retentionUntil = null;
    },
    (value) => {
      value.status.state = "failed";
    },
  ]) {
    const value = structuredClone(base);
    mutate(value);
    await f.db
      .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
      .bind(JSON.stringify(value), base.status.intakeId)
      .run();
    assert.equal((await f.usage()).active, 1);
  }
  for (const state of [
    "failed",
    "committed",
    "cancelled",
    "reclaim_pending",
    "reclaimed",
  ]) {
    const value = structuredClone(base);
    value.status.state = state;
    await f.save(value);
    assert.equal((await f.usage()).active, 0, state);
  }
});

test("concurrent uploads beside expired staged records still admit exactly twenty pending rows", async (t) => {
  const f = await fixture(t),
    old = await f.seed(5, expiredStaged),
    before = await oldEvidence(f, old);
  const results = await Promise.allSettled(
    Array.from({ length: 30 }, () => f.upload()),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    20,
    settledUploadDiagnostic(results),
  );
  for (const result of results.filter((result) => result.status === "rejected"))
    assert.ok(
      uploadCapacityError(result.reason),
      settledUploadDiagnostic(results),
    );
  assert.equal((await f.usage()).active, 20);
  assert.deepEqual(await oldEvidence(f, old), before);
});

test("a delayed automatic lease cannot reactivate an excluded staged row as the sixth active task", async (t) => {
  const f = await fixture(t),
    [previous] = await f.seed(1, (value) =>
      withAutomatic(expiredStaged(value)),
    );
  await f.seed(5, (record) => running(record, live));
  const before = await oldEvidence(f, [previous]);
  const next = structuredClone(previous);
  next.autoProcess.state = "processing";
  next.autoProcess.lease = { token: crypto.randomUUID(), until: live };
  next.touchedAt = now;
  await assert.rejects(f.repo.compareAutomatic(previous, next));
  assert.deepEqual(await oldEvidence(f, [previous]), before);
  assert.equal((await f.usage()).active, 5);
  const stale = structuredClone(previous);
  stale.status.revision = crypto.randomUUID();
  const staleNext = structuredClone(stale);
  staleNext.autoProcess.lease = next.autoProcess.lease;
  assert.equal(await f.repo.compareAutomatic(stale, staleNext), false);
  const paused = structuredClone(previous);
  paused.autoProcess.state = "paused";
  paused.autoProcess.errorCode = "FORBIDDEN";
  paused.touchedAt = now;
  assert.equal(await f.repo.compareAutomatic(previous, paused), true);
  assert.equal((await f.usage()).active, 5);
});

test("staged TTL renewal, new work or a draft cannot reactivate a twenty-first queued task through the general CAS", async (t) => {
  const f = await fixture(t),
    [previous] = await f.seed(1, expiredStaged);
  await f.seed(20);
  const before = await oldEvidence(f, [previous]);
  for (const mutate of [
    (value) => {
      value.status.retentionUntil = live;
    },
    (value) => {
      value.draft = { revision: value.status.revision, value: draft(false) };
    },
    (value) => {
      value.status.modelJob = { state: "unknown" };
    },
  ]) {
    const next = structuredClone(previous);
    next.status.revision = crypto.randomUUID();
    next.touchedAt = now;
    mutate(next);
    await assert.rejects(f.repo.change(previous, next), capacityError);
    assert.deepEqual(await oldEvidence(f, [previous]), before);
    assert.equal((await f.usage()).active, 20);
  }
});

// New policy boundaries, with actual D1 rollback and no parser/provider calls.
test("two execution claims race for the fifth slot while queued uploads remain admitted", async (t) => {
  const f = await fixture(t);
  const runningRows = await f.seed(4, (record) => running(record, live));
  const waiting = await f.seed(2);
  const before = await oldEvidence(f, runningRows);
  const claims = waiting.map((record) => {
    const next = running(structuredClone(record), live);
    next.status.revision = crypto.randomUUID();
    next.touchedAt = now;
    return f.repo.change(record, next);
  });
  const results = await Promise.allSettled(claims);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.ok(
    executionBusy(
      results.find((result) => result.status === "rejected").reason,
    ),
  );
  assert.equal((await f.usage()).executing, 5);
  assert.equal((await f.upload()).state, "staged");
  assert.equal((await f.usage()).active, 7);
  assert.equal((await f.usage()).executing, 5);
  assert.deepEqual(await oldEvidence(f, runningRows), before);
});

test("late completed draft can be stored at full queue and execution capacity without releasing unknown fees", async (t) => {
  const f = await fixture(t);
  const [old] = await f.seed(1, (record) => running(record));
  await f.seed(5, (record) => running(record, live));
  await f.seed(15);
  const attemptId = crypto.randomUUID();
  await f.db
    .prepare("INSERT INTO material_model_calls VALUES(?,?,'pending',?)")
    .bind(
      attemptId,
      old.status.intakeId,
      JSON.stringify({
        billing: "unknown",
        sentCount: 1,
        reservedCostMicros: 1000000,
      }),
    )
    .run();
  const evidence = await oldEvidence(f, [old]);
  const next = structuredClone(old);
  next.status.revision = crypto.randomUUID();
  next.status.modelJob.state = "complete";
  next.workDeadline = null;
  next.draft = next.status.draft = {
    revision: next.status.revision,
    value: draft(false),
  };
  next.touchedAt = now;
  assert.equal(await f.repo.change(old, next), true);
  assert.equal((await f.usage()).active, 20);
  assert.equal((await f.usage()).executing, 5);
  const after = await oldEvidence(f, [next]);
  assert.deepEqual(after.calls, evidence.calls);
  assert.deepEqual(after.dailyUsage, evidence.dailyUsage);
  assert.deepEqual(after.budget, evidence.budget);
  assert.deepEqual(after.originals, evidence.originals);
  await assert.rejects(f.upload(), uploadCapacityError);
});

test("review drafts are parked but automatic archive-ready drafts stay bounded until archived", async (t) => {
  const f = await fixture(t);
  const [base] = await f.seed(1, (record) => {
    running(record);
    record.workDeadline = null;
    record.status.modelJob.state = "complete";
    return record;
  });
  for (const [state, tasks, active] of [
    ["needs_review", true, 0],
    ["queued", true, 0],
    ["queued", false, 1],
    ["processing", false, 1],
    ["paused", false, 0],
  ]) {
    const record = withAutomatic(structuredClone(base));
    record.autoProcess.state = state;
    record.draft = record.status.draft = {
      revision: record.status.revision,
      value: draft(tasks),
    };
    await f.save(record);
    assert.equal((await f.usage()).active, active, state + ":" + tasks);
    assert.equal((await f.usage()).executing, 0);
  }
});

test("committed question regeneration shares execution slots and account ownership remains isolated", async (t) => {
  const f = await fixture(t);
  await f.seed(5, (record) => running(record, live));
  const [base] = await f.seed(1, (record) => {
    record.status.state = "committed";
    return record;
  });
  const next = running(structuredClone(base), live);
  next.status.state = "committed";
  next.status.modelJob.intent = "recall_questions";
  next.status.revision = crypto.randomUUID();
  next.touchedAt = now;
  await assert.rejects(f.repo.change(base, next), executionBusy);
  assert.deepEqual(await f.repo.load(base.status.intakeId), base);
  const otherOwner = crypto.randomUUID();
  const other = structuredClone(next);
  other.ownerId = otherOwner;
  other.status.intakeId = crypto.randomUUID();
  await f.db
    .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)")
    .bind(
      other.status.intakeId,
      otherOwner,
      other.status.state,
      other.status.revision,
      other.status.attempt,
      other.status.retentionUntil,
      JSON.stringify(other),
    )
    .run();
  assert.equal(
    (await f.repo.usage(otherOwner, now.slice(0, 10), now)).executing,
    1,
  );
  assert.equal((await f.usage()).executing, 5);
});

test("legacy executions above the new bound may finish but cannot acquire another slot", async (t) => {
  const f = await fixture(t);
  const records = await f.seed(7);
  for (const record of records) {
    running(record, live);
    record.status.state = "committed";
    record.status.modelJob.intent = "recall_questions";
    await f.save(record);
  }
  assert.equal((await f.usage()).executing, 7);
  const next = structuredClone(records[0]);
  next.status.modelJob.state = "complete";
  next.workDeadline = null;
  next.status.revision = crypto.randomUUID();
  next.touchedAt = now;
  assert.equal(await f.repo.change(records[0], next), true);
  assert.equal((await f.usage()).executing, 6);
  assert.equal((await f.upload()).state, "staged");
  assert.equal((await f.usage()).active, 1);
  assert.equal((await f.usage()).executing, 6);
  const renewed = running(structuredClone(next), live);
  renewed.status.state = "committed";
  renewed.status.modelJob.intent = "recall_questions";
  renewed.status.revision = crypto.randomUUID();
  await assert.rejects(f.repo.change(next, renewed), executionBusy);
  assert.equal((await f.usage()).executing, 6);
});

test("retained UNKNOWN and human-review records allow twenty queued uploads, then reject overflow without mutating evidence", async (t) => {
  const f = await fixture(t);
  const retained = [];
  for (const state of ["unknown", "complete"]) {
    retained.push(
      ...(await f.seed(5, (record) => {
        running(record);
        record.workDeadline = null;
        record.status.modelJob.state = state;
        record.draft = record.status.draft = {
          revision: record.status.revision,
          value: draft(true),
        };
        withAutomatic(record);
        record.autoProcess.state =
          state === "unknown" ? "unknown" : "needs_review";
        return record;
      })),
    );
  }
  const before = await oldEvidence(f, retained);
  assert.equal((await f.usage()).active, 0);
  assert.equal((await f.usage()).executing, 0);
  assert.deepEqual(await f.repo.automaticCandidates(new Date(now), 4), []);
  await f.seed(19);
  assert.equal((await f.upload()).state, "staged");
  assert.equal((await f.usage()).active, 20);
  assert.equal((await f.usage()).executing, 0);
  await assert.rejects(f.upload(), uploadCapacityError);
  assert.equal((await f.usage()).active, 20);
  assert.deepEqual(await oldEvidence(f, retained), before);
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    30,
  );
});

test("failed inactive recognition is parked while a new upload still acquires capacity", async (t) => {
  const f = await fixture(t);
  const retained = await f.seed(20, (record) => {
    running(record);
    record.workDeadline = null;
    record.status.modelJob.state = "failed";
    withAutomatic(record);
    record.autoProcess.state = "failed";
    record.autoProcess.lease = null;
    return record;
  });
  const before = await oldEvidence(f, retained);
  assert.equal((await f.usage()).active, 0);
  assert.equal((await f.usage()).executing, 0);
  assert.equal((await f.upload()).state, "staged");
  assert.deepEqual(await oldEvidence(f, retained), before);
  await f.seed(19);
  const resumed = structuredClone(retained[0]);
  resumed.status.revision = crypto.randomUUID();
  resumed.status.modelJob.state = "queued";
  resumed.autoProcess.state = "queued";
  resumed.touchedAt = now;
  await assert.rejects(f.repo.change(retained[0], resumed), capacityError);
  assert.deepEqual(await oldEvidence(f, retained), before);
});

test("a full twenty-record queue permits only the fifth execution claim and rolls back the sixth", async (t) => {
  const f = await fixture(t);
  const executing = await f.seed(4, (record) => running(record, live));
  const queued = await f.seed(16);
  const before = await oldEvidence(f, executing);
  const candidates = queued.slice(0, 2);
  const results = await Promise.allSettled(
    candidates.map((record) => {
      const next = running(structuredClone(record), live);
      next.status.revision = crypto.randomUUID();
      next.touchedAt = now;
      return f.repo.change(record, next);
    }),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const loserIndex = results.findIndex(
    (result) => result.status === "rejected",
  );
  assert.ok(executionBusy(results[loserIndex].reason));
  assert.deepEqual(
    await f.repo.load(candidates[loserIndex].status.intakeId),
    candidates[loserIndex],
  );
  assert.equal((await f.usage()).active, 20);
  assert.equal((await f.usage()).executing, 5);
  await assert.rejects(f.upload(), uploadCapacityError);
  assert.deepEqual(await oldEvidence(f, executing), before);
});
