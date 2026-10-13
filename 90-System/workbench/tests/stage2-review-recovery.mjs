// Targeted independent-review reproductions using actual A+B and local D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";

function form(operationId) {
  const value = new FormData();
  value.set("contractVersion", "unnc-stage2-v1");
  value.set("operationId", operationId);
  value.set("filename", "review.pdf");
  value.set("file", new Blob([textPdf()]), "review.pdf");
  return value;
}
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: P1 committed upload with lost batch response retains original, replays once and parses successfully`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const batch = f.DB.batch.bind(f.DB);
    let lost = false;
    f.DB.batch = async (statements) => {
      const result = await batch(statements);
      if (!lost) {
        lost = true;
        throw Error("Synthetic committed response loss");
      }
      return result;
    };
    const operationId = crypto.randomUUID();
    const first = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form: form(operationId),
    });
    assert.equal(first.status, 200, await first.clone().text());
    const status = await first.json();
    assert.equal(lost, true, "response-loss injection must actually execute");
    const replay = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form: form(operationId),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), status);
    assert.equal(f.objects.size, 1);
    const artifact = await f.DB.prepare(
      "SELECT state,intake_id FROM material_intake_artifacts",
    ).first();
    assert.equal(artifact.state, "temporary");
    assert.equal(artifact.intake_id, status.intakeId);
    await f.flush();
    const ready = await (
      await f.call(ALICE, "/intake/status?intakeId=" + status.intakeId)
    ).json();
    assert.equal(ready.state, "awaiting_confirmation");
    assert.ok(ready.draft);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
      1,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_originals").first())
        .n,
      1,
    );
  });

test("D1: P1 ambiguous commit/read failure preserves bytes and a later identical retry restores dispatch", async (t) => {
  const f = await runtimeFixture(t, { runtime: "D1" });
  const batch = f.DB.batch.bind(f.DB),
    prepare = f.DB.prepare.bind(f.DB);
  let lost = false;
  let unavailableRecoveryReads = 0;
  f.DB.batch = async (statements) => {
    await batch(statements);
    lost = true;
    throw Error("Synthetic response lost");
  };
  f.DB.prepare = (query) => {
    if (
      lost &&
      query.startsWith("SELECT ") &&
      query.includes(" FROM material_intake_operations ")
    ) {
      unavailableRecoveryReads += 1;
      throw Error("Synthetic recovery read unavailable");
    }
    return prepare(query);
  };
  const operationId = crypto.randomUUID();
  const failed = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form: form(operationId),
  });
  assert.equal(lost, true, "committed response-loss injection must execute");
  assert.ok(
    unavailableRecoveryReads > 0,
    "recovery-read failure injection must execute despite additive columns",
  );
  assert.equal(failed.status, 503);
  assert.equal(f.objects.size, 1);
  f.DB.prepare = prepare;
  f.DB.batch = batch;
  const retry = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form: form(operationId),
  });
  assert.equal(retry.status, 200);
  await f.flush();
  const saved = await retry.json();
  assert.equal(
    (
      await (
        await f.call(ALICE, "/intake/status?intakeId=" + saved.intakeId)
      ).json()
    ).state,
    "awaiting_confirmation",
  );
  assert.equal(f.objects.size, 1);
});

test("D1: P1 confirmed uncreated artifact cleanup fences a delayed create and rolls every reference back", async (t) => {
  const f = await runtimeFixture(t, { runtime: "D1" });
  const batch = f.DB.batch.bind(f.DB);
  let delayed;
  f.DB.batch = async (statements) => {
    delayed = statements;
    throw Error("Synthetic batch not submitted yet");
  };
  const failed = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form: form(crypto.randomUUID()),
  });
  assert.equal(failed.status, 503);
  assert.equal(f.objects.size, 0);
  assert.equal(
    (await f.DB.prepare("SELECT state FROM material_intake_artifacts").first())
      .state,
    "reclaimed",
  );
  await assert.rejects(batch(delayed));
  for (const table of [
    "material_intakes",
    "material_originals",
    "material_intake_operations",
  ])
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM " + table).first()).n,
      0,
    );
});
