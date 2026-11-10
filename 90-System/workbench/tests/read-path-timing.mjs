// Local fixture timings for queue GET overlap and library hasPageText SQL.
// Synthetic records only; no production D1, R2, or model calls.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const OLD_PAGE_TEXT = `CASE WHEN EXISTS (
  SELECT 1 FROM json_each(COALESCE(json_extract(payload,'$.pages'),'[]'))
  WHERE length(trim(COALESCE(json_extract(value,'$.text'),'')))>0
) THEN 1 ELSE 0 END`;
const NEW_PAGE_TEXT = `CASE WHEN json_type(payload,'$.emptyPageCount')='integer'
  AND COALESCE(json_array_length(payload,'$.pages'),0)
    > CAST(json_extract(payload,'$.emptyPageCount') AS INTEGER)
  THEN 1
  WHEN EXISTS (
    SELECT 1 FROM json_each(COALESCE(json_extract(payload,'$.pages'),'[]'))
    WHERE length(trim(COALESCE(json_extract(value,'$.text'),'')))>0
  ) THEN 1 ELSE 0 END`;

function parseTiming(header) {
  const values = {};
  for (const part of String(header ?? "").split(",")) {
    const match = /^\s*([A-Za-z0-9_-]+);dur=([0-9.]+)/.exec(part);
    if (match) values[match[1]] = Number(match[2]);
  }
  return values;
}

function payload(pages, emptyPageCount) {
  return JSON.stringify({
    pages: pages.map((text, index) => ({ page: index + 1, text })),
    ...(emptyPageCount === undefined ? {} : { emptyPageCount }),
  });
}

function measureSql(sql, rows, repeats = 8) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE material_intakes(payload TEXT)");
  const insert = db.prepare("INSERT INTO material_intakes(payload) VALUES(?)");
  for (const row of rows) insert.run(row);
  const statement = db.prepare(
    `SELECT ${sql} AS hasPageText FROM material_intakes`,
  );
  statement.all();
  const started = performance.now();
  let last;
  for (let i = 0; i < repeats; i++) last = statement.all();
  const ms = (performance.now() - started) / repeats;
  db.close();
  return { ms, last };
}

function hasPageText(sql, row) {
  return measureSql(sql, [row], 1).last[0].hasPageText;
}

test("library hasPageText uses emptyPageCount without scanning page bodies", () => {
  const pages = Array.from({ length: 450 }, (_, index) =>
    index % 17 === 0 ? `page ${index + 1} synthetic` : " ",
  );
  const withCount = payload(pages, pages.filter((text) => !text.trim()).length);
  const missingCount = payload(pages);
  const empty = payload(
    Array.from({ length: 80 }, () => "  "),
    80,
  );
  const emptyMissing = payload(Array.from({ length: 80 }, () => "  "));
  const emptyArray = payload([], 0);
  const nullCount = JSON.stringify({
    pages: pages.map((text, index) => ({ page: index + 1, text })),
    emptyPageCount: null,
  });
  const staleOcr = payload(
    Array.from({ length: 12 }, (_, index) =>
      index < 3 ? "" : `ocr page ${index + 1}`,
    ),
    12,
  );
  const spaceOnly = payload(["  ", " ", ""], 3);
  const newlineOnly = payload(["\n"], 1);
  assert.equal(hasPageText(NEW_PAGE_TEXT, withCount), 1);
  assert.equal(hasPageText(NEW_PAGE_TEXT, empty), 0);
  assert.equal(hasPageText(NEW_PAGE_TEXT, emptyMissing), 0);
  assert.equal(hasPageText(NEW_PAGE_TEXT, emptyArray), 0);
  assert.equal(hasPageText(NEW_PAGE_TEXT, nullCount), 1);
  assert.equal(hasPageText(OLD_PAGE_TEXT, nullCount), 1);
  assert.equal(hasPageText(NEW_PAGE_TEXT, staleOcr), 1);
  assert.equal(hasPageText(OLD_PAGE_TEXT, staleOcr), 1);
  assert.equal(hasPageText(NEW_PAGE_TEXT, spaceOnly), 0);
  assert.equal(hasPageText(OLD_PAGE_TEXT, spaceOnly), 0);
  // SQLite trim() drops spaces only; a newline-only page stays "present" in
  // json_each. emptyPageCount uses JS trim, so the fast path must not treat
  // count===length as empty.
  assert.equal(hasPageText(NEW_PAGE_TEXT, newlineOnly), 1);
  assert.equal(hasPageText(OLD_PAGE_TEXT, newlineOnly), 1);
  assert.equal(hasPageText(OLD_PAGE_TEXT, withCount), 1);
  const old = measureSql(OLD_PAGE_TEXT, Array.from({ length: 4 }, () => withCount));
  const next = measureSql(NEW_PAGE_TEXT, Array.from({ length: 4 }, () => withCount));
  const fallback = measureSql(
    NEW_PAGE_TEXT,
    Array.from({ length: 4 }, () => missingCount),
  );
  assert.ok(
    next.ms < old.ms / 3,
    `emptyPageCount path ${next.ms.toFixed(2)}ms should beat json_each ${old.ms.toFixed(2)}ms`,
  );
  assert.equal(next.last[0].hasPageText, old.last[0].hasPageText);
  assert.equal(fallback.last[0].hasPageText, 1);
  globalThis.readPathTiming = {
    hasPageTextOldMs: old.ms,
    hasPageTextNewMs: next.ms,
    hasPageTextFallbackMs: fallback.ms,
  };
});

test("queue GET overlaps catalog and lifecycle D1 reads on one request", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/intake/automatic-processing.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "SQLite",
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
      api.bindSiteMaintenance(DB);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
        materialLifecycle: true,
      });
    },
  });
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "timing-review.pdf");
  form.set("file", new Blob([textPdf()]), "timing-review.pdf");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "false");
  const uploaded = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const staged = await uploaded.json();
  await f.instance.automatic(false);
  const status = await (
    await f.call(ALICE, "/intake/status?intakeId=" + staged.intakeId)
  ).json();
  assert.equal(status.state, "awaiting_confirmation", JSON.stringify(status));
  const confirmed = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
      draftRevision: status.draft.revision,
      classification: {
        courseId: COURSE_ID,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: null,
        materialType: "lecture",
        title: "Timing",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
    },
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const receipt = await confirmed.json();
  const record = await repository.load(status.intakeId);
  record.autoProcess.state = "needs_review";
  record.pages = Array.from({ length: 120 }, (_, index) => ({
    page: index + 1,
    text: `synthetic page ${index + 1}`,
  }));
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    status.intakeId,
  );
  const withdrawn = {
    ownerId: ALICE,
    materialVersionId: receipt.materialVersionId,
    revision: crypto.randomUUID(),
    state: "withdrawn",
    withdrawnAt: new Date().toISOString(),
    retentionUntil: new Date(Date.now() + 86400000).toISOString(),
  };
  await f.run(
    "INSERT INTO material_lifecycle(owner_id,version_id,revision,state,withdrawn_at,retention_until,payload) VALUES(?,?,?,'withdrawn',?,?,?)",
    ALICE,
    receipt.materialVersionId,
    withdrawn.revision,
    withdrawn.withdrawnAt,
    withdrawn.retentionUntil,
    JSON.stringify(withdrawn),
  );

  const delayMs = 40;
  let inflight = 0;
  let maxInflight = 0;
  const originalPrepare = f.DB.prepare.bind(f.DB);
  f.DB.prepare = (sql) => {
    const statement = originalPrepare(sql);
    const wrap = (target) =>
      new Proxy(target, {
        get(object, key) {
          if (key === "bind")
            return (...args) => wrap(object.bind(...args));
          if (key === "all" || key === "first")
            return async (...args) => {
              inflight += 1;
              maxInflight = Math.max(maxInflight, inflight);
              await new Promise((resolve) => setTimeout(resolve, delayMs));
              try {
                return await object[key](...args);
              } finally {
                inflight -= 1;
              }
            };
          return Reflect.get(object, key);
        },
      });
    return wrap(statement);
  };

  const started = performance.now();
  const response = await f.call(ALICE, "/intake/queue?limit=20");
  const elapsed = performance.now() - started;
  assert.equal(response.status, 200);
  const timing = parseTiming(response.headers.get("Server-Timing"));
  const page = await response.json();
  assert.equal(page.items[0].state, "deleted");
  assert.equal(page.items[0].intakeId, status.intakeId);
  assert.match(response.headers.get("Server-Timing") ?? "", /queue_lifecycle;dur=/);
  assert.ok(timing.queue_catalog >= delayMs - 5, JSON.stringify(timing));
  assert.ok(timing.queue_lifecycle >= delayMs - 5, JSON.stringify(timing));
  assert.ok(
    maxInflight >= 2,
    `catalog and lifecycle should overlap; maxInflight=${maxInflight}`,
  );
  const serialFollow = timing.queue_catalog + timing.queue_lifecycle;
  assert.ok(
    Math.abs(timing.queue_catalog - timing.queue_lifecycle) < delayMs / 2,
    JSON.stringify(timing),
  );
  globalThis.readPathTiming = {
    ...globalThis.readPathTiming,
    queueElapsedMs: elapsed,
    queueTiming: timing,
    maxInflight,
    serialFollowMs: serialFollow,
  };
});
