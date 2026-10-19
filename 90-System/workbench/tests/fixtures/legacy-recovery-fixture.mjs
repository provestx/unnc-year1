// Real routes, synthetic recognition only while seeding; recovery must not call it.
import assert from "node:assert/strict";
import { legacyFixture } from "./legacy-intake-fixture.mjs";
import { textPdf } from "./stage2-dataset.mjs";
import { ALICE } from "./stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
export const operation = (status, id = crypto.randomUUID()) => ({
  contractVersion: status.contractVersion,
  operationId: id,
  intakeId: status.intakeId,
  expectedRevision: status.revision,
});
export async function recoveryFixture(t, options = {}) {
  const f = await legacyFixture(t, { ...options, count: 0, processing: true });
  for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
    await f.run(sql);
  async function success(response) {
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const read = async (id) =>
    JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(id)
          .first()
      ).payload,
    );
  const save = (record) =>
    f.run(
      "UPDATE material_intakes SET state=?,revision=?,attempt=?,retention_until=?,payload=? WHERE intake_id=?",
      record.status.state,
      record.status.revision,
      record.status.attempt,
      record.status.retentionUntil,
      JSON.stringify(record),
      record.status.intakeId,
    );
  const status = (id) =>
    f.call(ALICE, "/intake/status?intakeId=" + id).then(success);
  const cancel = async (s) =>
    success(
      await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: operation(s),
      }),
    );
  await cancel(await status(f.automaticId));
  async function stage(filename, automatic = false, parse = true) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      filename,
    }))
      form.set(key, value);
    form.set("file", new File([textPdf()], filename));
    if (automatic)
      for (const [key, value] of Object.entries({
        processingMode: "automatic",
        courseId: f.course.courseId,
        generateExercises: "false",
      }))
        form.set(key, value);
    const s = await success(
      await f.call(ALICE, "/intake/upload", { method: "POST", form }),
    );
    if (!parse) return s;
    return success(
      await f.call(ALICE, "/intake/draft", {
        method: "POST",
        input: operation(s),
      }),
    );
  }
  async function drafted(filename, automatic = false) {
    const parsed = await stage(filename, automatic);
    return success(
      await f.call(ALICE, "/intake/draft", {
        method: "POST",
        input: operation(parsed, parsed.modelJob.operationId),
      }),
    );
  }
  const draftedStatus = await drafted("legacy-ready.pdf");
  const unknown = await stage("legacy-unknown.pdf"),
    value = await read(unknown.intakeId);
  value.status.modelJob.state = "running";
  value.workDeadline = new Date(Date.now() + 60000).toISOString();
  await save(value);
  const held = {
    attemptId: crypto.randomUUID(),
    intakeId: value.status.intakeId,
    operationId: value.status.modelJob.operationId,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: new Date().toISOString(),
    approvalId: "synthetic_unknown_reservation",
    reservedCostMicros: 1000000,
  };
  await new f.api.D1DraftAttemptLedger(f.DB).begin(held);
  value.status.modelJob.state = "unknown";
  value.status.failure = { code: "UNAVAILABLE", retryable: false };
  value.workDeadline = null;
  await save(value);
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state,reserved_at,sent_at) VALUES(?,?,?,'upload',?,0,1000000,NULL,'unknown',?,?)",
    held.attemptId,
    new Date().toISOString().slice(0, 10),
    "native:" + ALICE,
    "b".repeat(64),
    held.startedAt,
    held.startedAt,
  );
  const automaticDraft = await drafted("automatic-archive-failed.pdf", true),
    auto = await read(automaticDraft.intakeId);
  auto.autoProcess.state = "failed";
  auto.autoProcess.stage = "archive";
  auto.autoProcess.errorCode = "INVALID_INPUT";
  await save(auto);
  const fees = async () => ({
    ledger: (
      await f.DB.prepare(
        "SELECT * FROM material_model_calls ORDER BY attempt_id",
      ).all()
    ).results,
    daily: (
      await f.DB.prepare(
        "SELECT * FROM ai_daily_usage ORDER BY attempt_id",
      ).all()
    ).results,
  });
  return {
    ...f,
    read,
    save,
    status,
    stage,
    drafted,
    success,
    fees,
    draftedStatus,
    unknownStatus: value.status,
    automaticDraft,
  };
}
