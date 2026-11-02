import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";

test("private course preference route enforces ownership and recovers hidden courses", async (t) => {
  const migration = fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
    ),
    "utf8",
  );
  const f = await runtimeFixture(t, {
    beforeRuntime: async ({ DB }) => DB.exec(migration),
  });
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    name: "Original",
    academicYear: "2026-2027",
    term: "other",
  };
  const created = await f.call(ALICE, "/courses", { method: "POST", input });
  assert.equal(created.status, 200, await created.clone().text());
  const { course } = await created.json();
  const initially = await f.call(ALICE, "/course-preferences");
  assert.equal(initially.status, 200, await initially.clone().text());
  const body = await initially.json();
  assert(body.courses.some((c) => c.courseId === course.courseId));
  assert.equal(body.preferences.length, 0);
  const snapshot = f.api.emptyAccountData();
  snapshot.courses.push({
    id: course.courseId,
    name: "Snapshot name",
    code: "OLD",
    semester: "old",
    dir: "",
    notion: null,
    files: [{ path: "synthetic", name: "Original file", week: "1", size: 1 }],
    questions: 0,
    due: 0,
  });
  const snapshotPayload = JSON.stringify(snapshot);
  await f.run(
    "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
    ALICE,
    snapshotPayload,
  );
  const change = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    courseId: course.courseId,
    expectedRevision: null,
    name: "Corrected",
    code: "CS101",
    academicYear: "2026-2027",
    term: "semester_1",
    hidden: true,
  };
  assert.equal(
    (
      await f.call(BOB, "/course-preferences", {
        method: "POST",
        input: change,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call(ALICE, "/course-preferences", {
        method: "POST",
        input: change,
        headers: { "X-Workbench-CSRF": "wrong" },
      })
    ).status,
    403,
  );
  const save = await f.call(ALICE, "/course-preferences", {
    method: "POST",
    input: change,
  });
  assert.equal(save.status, 200, await save.clone().text());
  const { preference } = await save.json();
  assert.equal(preference.hidden, true);
  const replay = await f.call(ALICE, "/course-preferences", {
    method: "POST",
    input: change,
  });
  assert.deepEqual((await replay.json()).preference, preference);
  const foreign = await (await f.call(BOB, "/course-preferences")).json();
  assert.equal(foreign.preferences.length, 0);
  assert(!foreign.courses.some((c) => c.courseId === course.courseId));
  const own = await (await f.call(ALICE, "/course-preferences")).json();
  assert.equal(own.preferences[0].course.name, "Corrected");
  const catalog = await (await f.call(ALICE, "/courses")).json();
  assert.equal(
    catalog.courses.find((c) => c.courseId === course.courseId).name,
    "Corrected",
  );
  assert(
    !(await (await f.call(BOB, "/courses")).json()).courses.some(
      (c) => c.courseId === course.courseId,
    ),
  );
  const dataResponse = await f.call(ALICE, "/api/local/data");
  assert.equal(dataResponse.status, 200, await dataResponse.clone().text());
  const data = await dataResponse.json();
  assert.equal(
    data.courses.find((c) => c.id === course.courseId).name,
    "Corrected",
  );
  assert.equal(
    data.courses.find((c) => c.id === course.courseId).semester,
    "2026-2027 · 第一学期",
  );
  assert.equal(
    data.courses.find((c) => c.id === course.courseId).files[0].name,
    "Original file",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      )
        .bind(ALICE)
        .first()
    ).payload,
    snapshotPayload,
  );

  assert(own.courses.some((c) => c.courseId === course.courseId));
  const stored = await f.DB.prepare(
    "SELECT payload FROM private_course_preferences WHERE owner_id=? AND course_id=?",
  )
    .bind(ALICE, course.courseId)
    .first();
  await f.run(
    "UPDATE private_course_preferences SET payload=? WHERE owner_id=? AND course_id=?",
    JSON.stringify({
      ...preference,
      course: { ...preference.course, name: "" },
    }),
    ALICE,
    course.courseId,
  );
  assert.equal(
    (await f.call(ALICE, "/courses")).status,
    503,
    "corrupt preferences must not silently present the old course name",
  );
  await f.run(
    "UPDATE private_course_preferences SET payload=? WHERE owner_id=? AND course_id=?",
    stored.payload,
    ALICE,
    course.courseId,
  );
  const stale = await f.call(ALICE, "/course-preferences", {
    method: "POST",
    input: { ...change, operationId: crypto.randomUUID(), hidden: false },
  });
  assert.equal(stale.status, 409);
  const restore = await f.call(ALICE, "/course-preferences", {
    method: "POST",
    input: {
      ...change,
      operationId: crypto.randomUUID(),
      expectedRevision: preference.revision,
      hidden: false,
    },
  });
  assert.equal(restore.status, 200, await restore.clone().text());
  assert.equal((await restore.json()).preference.hidden, false);
  const repeatCreate = await f.call(ALICE, "/courses", {
    method: "POST",
    input,
  });
  assert.deepEqual((await repeatCreate.json()).course, course);
});
