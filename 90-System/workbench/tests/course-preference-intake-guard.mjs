import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";

test("upload confirmation fences concurrent private course preference changes", async (t) => {
  const migration = fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
    ),
    "utf8",
  );
  let f,
    course,
    mutate = false,
    fired = 0;
  f = await runtimeFixture(t, {
    beforeRuntime: async ({ DB }) => DB.exec(migration),
    beforeTaskPrepare: async () => {
      if (!mutate) return;
      mutate = false;
      fired++;
      const change = {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        courseId: course.courseId,
        expectedRevision: null,
        name: "Changed during confirmation",
        code: "",
        academicYear: course.academicYear,
        term: course.term,
        hidden: false,
      };
      const response = await f.call(ALICE, "/course-preferences", {
        method: "POST",
        input: change,
      });
      assert.equal(response.status, 200, await response.clone().text());
    },
  });
  const created = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Original",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(created.status, 200);
  course = (await created.json()).course;
  const status = await f.upload(ALICE);
  const input = f.confirmation(status);
  input.classification = {
    ...input.classification,
    courseId: course.courseId,
    academicYear: course.academicYear,
    term: course.term,
  };
  mutate = true;
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input,
  });
  assert.equal(fired, 1);
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal((await response.json()).error.code, "REVISION_CONFLICT");
  const latest = await f.call(
    ALICE,
    `/intake/status?intakeId=${status.intakeId}`,
  );
  assert.notEqual((await latest.json()).state, "committed");
  const versions = await f.DB.prepare(
    "SELECT COUNT(*) AS n FROM material_versions",
  ).first();
  assert.equal(versions.n, 0);
});
