// Concurrent intake: isolation, per-account cap, and task leases.
// Local only, synthetic model, no egress, in-memory D1/SQLite.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE_ID,
  textPdf,
  syntheticProvider,
} from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const RUNTIMES = (process.env.AUDIT_RUNTIMES ?? "SQLite,D1").split(",");
const log = (...a) => console.log("[audit]", ...a);

async function setup(t, runtime, { parseDelayMs = 0 } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
  });
  let calls = 0;
  const provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify(input) {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      const value = await syntheticProvider.classify(input);
      value.classification.confidence = "high";
      value.warnings = [];
      value.tasks = [];
      if (input.generateExercises && !value.recallQuestions?.length)
        value.recallQuestions = [
          { prompt: "Q?", sources: value.classification.evidence },
        ];
      return input.generationIntent === "recall_questions"
        ? {
            schemaVersion: value.schemaVersion,
            recallQuestions: value.recallQuestions,
          }
        : value;
    },
  };
  const parser = parseDelayMs
    ? (() => {
        const base = api.createIntakeDocumentParser();
        return {
          async parse(...args) {
            await new Promise((r) => setTimeout(r, parseDelayMs));
            return base.parse(...args);
          },
          ...(base.parseRange
            ? { parseRange: base.parseRange.bind(base) }
            : {}),
        };
      })()
    : undefined;
  const f = await runtimeFixture(t, {
    api,
    runtime,
    provider,
    parser,
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      const sql = fs
        .readFileSync(
          path.resolve(
            import.meta.dirname,
            "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "");
      for (const s of sql
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean))
        await run(s);
      for (const s of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(s);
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
  async function upload(actor, generateExercises = false) {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "并发.pdf");
    form.set("file", new Blob([textPdf()]), "并发.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", String(generateExercises));
    const response = await f.call(actor, "/intake/upload", {
      method: "POST",
      form,
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: response.status, body };
  }
  return { ...f, api, repository, upload, calls: () => calls };
}

for (const runtime of RUNTIMES) {
  test(`[${runtime}] 2 accounts x 4 files uploaded in parallel, every intake run 3x concurrently: one model call each, all committed, owners intact`, async (t) => {
    const f = await setup(t, runtime);
    const actors = [ALICE, ALICE, ALICE, ALICE, BOB, BOB, BOB, BOB];
    const uploads = await Promise.all(actors.map((a) => f.upload(a, true)));
    log(runtime, "upload statuses", uploads.map((u) => u.status).join(","));
    assert.ok(
      uploads.every((u) => u.status === 200),
      JSON.stringify(uploads.filter((u) => u.status !== 200)),
    );
    const ids = uploads.map((u) => u.body.intakeId);
    assert.equal(new Set(ids).size, 8);
    const runs = await Promise.allSettled(
      ids.flatMap((id, i) =>
        [0, 1, 2].map(() => f.instance.automaticCandidate(actors[i], id)),
      ),
    );
    const rejected = runs.filter((r) => r.status === "rejected");
    log(
      runtime,
      "candidate runs",
      runs.length,
      "rejected",
      rejected.length,
      rejected.map((r) => String(r.reason?.code ?? r.reason)).join(";"),
    );
    for (let i = 0; i < 6; i++) await f.instance.automatic(false);
    const rows = (
      await f.DB.prepare(
        "SELECT intake_id,owner_id,state,json_extract(payload,'$.ownerId') pOwner,json_extract(payload,'$.autoProcess.state') auto FROM material_intakes",
      ).all()
    ).results;
    for (const [i, id] of ids.entries()) {
      const row = rows.find((r) => r.intake_id === id);
      assert.equal(row.owner_id, actors[i]);
      assert.equal(row.pOwner, actors[i]);
      assert.equal(row.state, "committed", `${id} ${row.state}/${row.auto}`);
    }
    assert.equal(
      f.calls(),
      8,
      "exactly one model call per file even with 3 concurrent runners per file",
    );
    for (const [i, id] of ids.entries()) {
      const other = actors[i] === ALICE ? BOB : ALICE;
      const own = await f.call(actors[i], "/intake/status?intakeId=" + id);
      const cross = await f.call(other, "/intake/status?intakeId=" + id);
      assert.equal(own.status, 200);
      assert.notEqual(
        cross.status,
        200,
        "other account must not read this intake",
      );
    }
    const leases = (
      await f.DB.prepare(
        "SELECT count(*) n FROM workbench_snapshot WHERE id GLOB 'automatic-upload-task:v1:*'",
      ).first()
    ).n;
    assert.equal(leases, 0);
  });

  test(`[${runtime}] one account uploads 25 files at once: 20 succeed and 5 return 429, other account is unaffected`, async (t) => {
    const f = await setup(t, runtime);
    const results = await Promise.all(
      Array.from({ length: 25 }, () => f.upload(ALICE, false)),
    );
    const ok = results.filter((r) => r.status === 200);
    const rejected = results.filter((r) => r.status !== 200);
    log(
      runtime,
      "alice accepted",
      ok.length,
      "rejected",
      rejected.map((r) => `${r.status}:${r.body?.error?.code}`).join(","),
    );
    const n = (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_intakes WHERE owner_id=?",
      )
        .bind(ALICE)
        .first()
    ).n;
    assert.equal(n, 20);
    assert.equal(ok.length, 20);
    assert.equal(rejected.length, 5);
    for (const r of rejected) {
      assert.equal(r.status, 429);
      assert.equal(r.body.error.code, "USAGE_LIMIT");
      assert.equal(r.body.error.retryable, false);
    }
    const bob = await f.upload(BOB, false);
    assert.equal(bob.status, 200);
    const orphanOriginals =
      [...f.objects.keys()].filter((k) => k.startsWith(`original/${ALICE}/`))
        .length - n;
    assert.equal(orphanOriginals, 0);
  });

  test(`[${runtime}] task lease: 10 concurrent claims of one file -> exactly 1; 30 concurrent claims of different files -> at most 24`, async (t) => {
    const f = await setup(t, runtime);
    const id = crypto.randomUUID();
    const same = await Promise.all(
      Array.from({ length: 10 }, () => f.api.acquireAutomaticTask(f.DB, id)),
    );
    assert.equal(same.filter(Boolean).length, 1);
    await f.DB.prepare(
      "DELETE FROM workbench_snapshot WHERE id GLOB 'automatic-upload-task:v1:*'",
    ).run();
    const many = await Promise.all(
      Array.from({ length: 30 }, () =>
        f.api.acquireAutomaticTask(f.DB, crypto.randomUUID()),
      ),
    );
    const live = (
      await f.DB.prepare(
        "SELECT count(*) n FROM workbench_snapshot WHERE id GLOB 'automatic-upload-task:v1:*'",
      ).first()
    ).n;
    assert.ok(live <= f.api.AUTOMATIC_TASK_CONCURRENCY);
    assert.equal(many.filter(Boolean).length, live);
  });

  test(`[${runtime}] stall counter read-modify-write under concurrency serializes to one stored stall`, async (t) => {
    const f = await setup(t, runtime);
    const id = crypto.randomUUID();
    const out = await Promise.all(
      Array.from({ length: 4 }, () => f.api.recordAutomaticTaskStall(f.DB, id)),
    );
    const row = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind(f.api.AUTOMATIC_TASK_BACKOFF_PREFIX + id)
      .first();
    assert.equal(JSON.parse(row.payload).stalls, 1);
    assert.equal(out.filter((n) => n === 1).length, 4);
  });
}

for (const runtime of RUNTIMES) {
  test(`[${runtime}] heavy account (10 files) + light account (1 file) all triggered at once: per-account execution cap and fairness`, async (t) => {
    const f = await setup(t, runtime);
    const ups = [];
    for (let i = 0; i < 10; i++) ups.push(f.upload(ALICE, false));
    ups.push(f.upload(BOB, false));
    const res = await Promise.all(ups);
    assert.ok(res.every((r) => r.status === 200));
    const actors = [...Array(10).fill(ALICE), BOB];
    const ids = res.map((r) => r.body.intakeId);
    const errors = [];
    const started = Date.now();
    const settled = await Promise.allSettled(
      ids.map((id, i) => f.instance.automaticCandidate(actors[i], id)),
    );
    const elapsed = Date.now() - started;
    for (const s of settled)
      if (s.status === "rejected")
        errors.push(String(s.reason?.code ?? s.reason?.message ?? s.reason));
    const rows = (
      await f.DB.prepare(
        "SELECT owner_id,state,json_extract(payload,'$.autoProcess.state') auto,json_extract(payload,'$.autoProcess.errorCode') code FROM material_intakes",
      ).all()
    ).results;
    const summary = {};
    for (const r of rows) {
      const k = `${r.owner_id === ALICE ? "alice" : "bob"}:${r.state}/${r.auto}/${r.code ?? "-"}`;
      summary[k] = (summary[k] ?? 0) + 1;
    }
    log(
      runtime,
      "first concurrent wave",
      elapsed,
      "ms; rejected:",
      errors.length,
      "states:",
      JSON.stringify(summary),
    );
    const bob = rows.find((r) => r.owner_id === BOB);
    assert.notEqual(
      bob.state,
      "staged",
      "light account's single file must progress in the first wave",
    );
    for (let i = 0; i < 6; i++) await f.instance.automatic(false);
    const after = (
      await f.DB.prepare(
        "SELECT owner_id,state,json_extract(payload,'$.autoProcess.state') auto FROM material_intakes",
      ).all()
    ).results;
    assert.ok(after.every((r) => r.state !== "staged" && r.auto !== "failed"));
  });
}
