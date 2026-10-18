// Disposable native D1/R2, synthetic originals, and no parser/model network.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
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
  const db = await mf.getD1Database("DB");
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
  assert.deepEqual(await f.usage(), { active: 0, bytes: pdfBytes.length * 5 });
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

for (const kind of ["live", "root-draft", "status-draft"])
  test(`five ${kind} records still reject a sixth upload`, async (t) => {
    const f = await fixture(t);
    const records = await f.seed(5, (record) => {
      running(record, kind === "live" ? live : expired);
      const editable = {
        revision: record.status.revision,
        value: draft(false),
      };
      if (kind === "root-draft") record.draft = editable;
      if (kind === "status-draft") record.status.draft = editable;
      return record;
    });
    const before = await oldEvidence(f, records);
    assert.equal((await f.usage()).active, 5);
    await assert.rejects(f.upload(), uploadCapacityError);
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
    ...["queued", "unknown", "complete", "failed"].map((state) => (value) => {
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

test("native D1 concurrent uploads admit exactly five new active rows beside expired nondrafts", async (t) => {
  const f = await fixture(t);
  const old = await f.seed(5, (record) => running(record));
  const before = await oldEvidence(f, old);
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, () => f.upload()),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    5,
  );
  for (const result of results.filter((result) => result.status === "rejected"))
    assert.ok(uploadCapacityError(result.reason));
  assert.equal((await f.usage()).active, 5);
  assert.equal(
    (await f.db.prepare("SELECT count(*) AS n FROM material_intakes").first())
      .n,
    10,
  );
  assert.deepEqual(await oldEvidence(f, old), before);
});

for (const state of ["failed", "expired-projection", "expired-to-draft"])
  test(`native D1 change checkpoint rejects ${state} becoming active above five`, async (t) => {
    const f = await fixture(t);
    const records = await f.seed(5);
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
    next.status.state =
      state === "expired-to-draft" ? "awaiting_confirmation" : "validating";
    next.touchedAt = now;
    if (state === "expired-to-draft")
      next.draft = { revision: next.status.revision, value: draft(false) };
    else next.workDeadline = live;
    await assert.rejects(f.repo.change(previous, next), capacityError);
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
  assert.deepEqual(await f.usage(), { active: 0, bytes: 100 * 1024 * 1024 });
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
  assert.deepEqual(await f.usage(), { active: 0, bytes: 0 });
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
  assert.deepEqual(await f.usage(), { active: 1, bytes: pdfBytes.length });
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

test("concurrent uploads beside expired staged records still admit exactly five new active rows", async (t) => {
  const f = await fixture(t),
    old = await f.seed(5, expiredStaged),
    before = await oldEvidence(f, old);
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, () => f.upload()),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    5,
  );
  for (const result of results.filter((result) => result.status === "rejected"))
    assert.ok(uploadCapacityError(result.reason));
  assert.equal((await f.usage()).active, 5);
  assert.deepEqual(await oldEvidence(f, old), before);
});

test("a delayed automatic lease cannot reactivate an excluded staged row as the sixth active task", async (t) => {
  const f = await fixture(t),
    [previous] = await f.seed(1, (value) =>
      withAutomatic(expiredStaged(value)),
    );
  await f.seed(5);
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

test("staged TTL renewal, new work or a draft cannot reactivate a sixth task through the general CAS", async (t) => {
  const f = await fixture(t),
    [previous] = await f.seed(1, expiredStaged);
  await f.seed(5);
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
    assert.equal((await f.usage()).active, 5);
  }
});
