// Real local HTTP coordinator, PDF parsing and SQLite/Miniflare D1 transactions.
// The only model response here is an explicitly synthetic source-backed draft.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { syntheticProvider } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function fixture(t, runtime, beforeTaskPrepare) {
  return runtimeFixture(t, {
    runtime,
    api: await stage2Api(t, {
      additionalExports: 'export * from "./cloud/learning/private-source.ts";',
    }),
    provider: {
      ...syntheticProvider,
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        return {
          ...draft,
          recallQuestions: [
            {
              prompt: "What does the synthetic source explain?",
              sources: [
                {
                  page: 1,
                  unit: "page",
                  excerpt: input.extractedPages[0].text,
                },
              ],
            },
          ],
        };
      },
    },
    beforeTaskPrepare,
    async beforeRuntime({ DB }) {
      for (const name of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(name).statements)
          await DB.prepare(sql).run();
    },
    extendModules(ports, options, { DB, api }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        privateLearningSource: api.createD1PrivateLearningSource(
          DB,
          options.storage,
          { materialLifecycle: true },
        ),
      });
    },
  });
}
async function course(f) {
  const response = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Private course",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).course;
}
function selection(f, status, c) {
  const input = f.confirmation(status);
  input.classification = {
    ...input.classification,
    courseId: c.courseId,
    academicYear: c.academicYear,
    term: c.term,
  };
  return input;
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: malformed private-course markers never expose initial question source text`, async (t) => {
    const f = await fixture(t, runtime),
      c = await course(f),
      status = await f.upload(ALICE);
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: selection(f, status, c),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const receipt = await response.json();
    const path =
      "/materials/initial-questions?materialVersionId=" +
      receipt.materialVersionId;
    const initial = await f.call(ALICE, path);
    assert.equal(initial.status, 200, await initial.clone().text());
    assert.ok((await initial.json()).questions[0].sourceText[0].text);
    const key = "private-course:" + c.courseId;
    const marker = (
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(key)
        .first()
    ).payload;
    for (const payload of [
      "",
      "null",
      "{}",
      JSON.stringify({ courseId: c.courseId, ownerId: ALICE }),
      JSON.stringify({ ...JSON.parse(marker), extra: true }),
      JSON.stringify({ ...JSON.parse(marker), ownerId: BOB }),
    ]) {
      await f.run(
        "UPDATE workbench_snapshot SET payload=? WHERE id=?",
        payload,
        key,
      );
      const listed = await (await f.call(ALICE, "/courses")).json();
      assert.ok(
        !listed.courses.some((course) => course.courseId === c.courseId),
      );
      const rejected = await f.call(ALICE, path);
      assert.equal(rejected.status, 403, await rejected.clone().text());
      assert.equal((await rejected.json()).error.code, "SOURCE_UNAVAILABLE");
    }
    await f.run(
      "UPDATE workbench_snapshot SET payload=? WHERE id=?",
      marker,
      key,
    );
    assert.equal((await f.call(ALICE, path)).status, 200);
    await f.run("DELETE FROM workbench_snapshot WHERE id=?", key);
    assert.equal((await f.call(ALICE, path)).status, 403);
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      key,
      marker,
    );
  });

  for (const mutation of [
    "transfer",
    "empty",
    "create-scope",
    "catalog",
    "private-metadata",
  ]) {
    test(`${runtime}: confirmation atomically rejects a ${mutation} course change during task preparation`, async (t) => {
      let f,
        c,
        toggle = false,
        fired = 0;
      f = await fixture(t, runtime, async () => {
        if (!toggle) return;
        toggle = false;
        fired++;
        const key = "private-course:" + c.courseId;
        if (mutation === "private-metadata")
          await f.run(
            "UPDATE workbench_snapshot SET payload=json_set(payload,'$.course.term','summer') WHERE id=?",
            key,
          );
        else if (mutation === "catalog")
          await f.run(
            "UPDATE course_catalog SET payload=json_set(payload,'$.term','summer') WHERE course_id=?",
            c.courseId,
          );
        else if (mutation === "create-scope")
          await f.run(
            "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
            key,
            JSON.stringify({
              courseId: c.courseId,
              ownerId: BOB,
              requestHash: "a".repeat(64),
              course: c,
            }),
          );
        else
          await f.run(
            "UPDATE workbench_snapshot SET payload=? WHERE id=?",
            mutation === "empty"
              ? ""
              : JSON.stringify({
                  courseId: c.courseId,
                  ownerId: BOB,
                  requestHash: "a".repeat(64),
                  course: c,
                }),
            key,
          );
      });
      c = await course(f);
      if (mutation === "create-scope") {
        await f.run(
          "DELETE FROM workbench_snapshot WHERE id=?",
          "private-course:" + c.courseId,
        );
        await f.run(
          "UPDATE course_catalog SET payload=? WHERE course_id=?",
          JSON.stringify(c),
          c.courseId,
        );
      }
      const status = await f.upload(ALICE),
        input = selection(f, status, c);
      const watched = [
        "workbench_snapshot",
        "user_workbench_snapshots",
        "account_task_content",
        "material_versions",
        "material_contributors",
        "material_task_links",
      ];
      const existing = (
        await f.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type='table'",
        ).all()
      ).results.map((row) => row.name);
      for (const name of watched)
        assert.ok(existing.includes(name), `watched table exists: ${name}`);
      const counts = async () =>
        Object.fromEntries(
          await Promise.all(
            watched.map(async (name) => [
              name,
              (await f.DB.prepare(`SELECT count(*) n FROM ${name}`).first()).n,
            ]),
          ),
        );
      const before = await counts();
      toggle = true;
      const result = await f.call(ALICE, "/intake/confirm", {
        method: "POST",
        input,
      });
      assert.equal(fired, 1, "the concurrent ownership hook ran exactly once");
      assert.equal(toggle, false);
      const lostScope = ["transfer", "empty", "create-scope"].includes(
        mutation,
      );
      assert.equal(
        result.status,
        lostScope ? 403 : 503,
        await result.clone().text(),
      );
      assert.equal(
        (await result.json()).error.code,
        lostScope ? "FORBIDDEN" : "UNAVAILABLE",
      );
      assert.deepEqual(
        await counts(),
        {
          ...before,
          workbench_snapshot:
            before.workbench_snapshot + (mutation === "create-scope" ? 1 : 0),
        },
        "only the deliberate concurrent scope insert changes counts; no task, material, contributor, or link partially commits",
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
          ).first()
        ).n,
        0,
      );
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) n FROM material_intake_operations WHERE route='/intake/confirm'",
          ).first()
        ).n,
        0,
      );
      const row = await f.DB.prepare(
        "SELECT state,revision FROM material_intakes WHERE intake_id=?",
      )
        .bind(status.intakeId)
        .first();
      assert.equal(row.state, "awaiting_confirmation");
      assert.equal(row.revision, status.revision);
    });
  }
}
