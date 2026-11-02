import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const root = path.resolve(import.meta.dirname, "..");

test("course preferences retain creation identity, enforce owner and version, and replay the same operation", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "course-preferences-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const outfile = path.join(tmp, "writer.mjs");
  await build({
    entryPoints: [path.join(root, "cloud/materials/course-preferences.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    nodePaths: [path.join(root, "node_modules")],
  });
  const { createCoursePreferenceWriter } = await import(
    pathToFileURL(outfile).href
  );
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    `CREATE TABLE course_catalog(course_id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);`,
  );
  sql.exec(
    fs.readFileSync(
      path.join(
        root,
        "cloud/migrations/stage3-drafts/private-course-preferences.sql",
      ),
      "utf8",
    ),
  );
  const db = sqliteDriver(sql),
    owner = crypto.randomUUID(),
    other = crypto.randomUUID(),
    courseId = crypto.randomUUID();
  const original = {
    courseId,
    academicYear: "2025-2026",
    term: "other",
    name: "Original",
    code: "",
    aliases: [],
  };
  const placeholder = {
    ...original,
    academicYear: "2000-2001",
    name: "Private course",
    code: "PRIVATE",
  };
  const scope = JSON.stringify({
    courseId,
    ownerId: owner,
    requestHash: "a".repeat(64),
    course: original,
  });
  sql
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(courseId, JSON.stringify(placeholder));
  sql
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run("private-course:" + courseId, scope);
  const principal = (id) => ({ kind: "account", accountId: id, dataOwner: id });
  const identity = {
    revalidate: async (actor) => actor,
    transactionChecks: async () => [],
  };
  const save = createCoursePreferenceWriter(db, identity);
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    courseId,
    expectedRevision: null,
    name: "Corrected",
    code: "CS101",
    academicYear: "2026-2027",
    term: "semester_1",
    hidden: false,
  };
  await assert.rejects(
    save(principal(other), input),
    (e) => e.code === "FORBIDDEN",
  );
  const first = await save(principal(owner), input);
  assert.equal(first.course.courseId, courseId);
  assert.deepEqual(await save(principal(owner), input), first);
  await assert.rejects(
    save(principal(owner), { ...input, name: "Other" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT",
  );
  await assert.rejects(
    save(principal(owner), { ...input, operationId: crypto.randomUUID() }),
    (e) => e.code === "REVISION_CONFLICT",
  );
  const hidden = await save(principal(owner), {
    ...input,
    operationId: crypto.randomUUID(),
    expectedRevision: first.revision,
    hidden: true,
  });
  assert.equal(hidden.hidden, true);
  const restored = await save(principal(owner), {
    ...input,
    operationId: crypto.randomUUID(),
    expectedRevision: hidden.revision,
    hidden: false,
  });
  assert.equal(restored.hidden, false);
  assert.equal(
    sql
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get("private-course:" + courseId).payload,
    scope,
  );
  assert.deepEqual(
    await save(principal(owner), input),
    first,
    "original replay remains the original result after later changes",
  );
  sql.exec(
    "CREATE TRIGGER reject_preference_receipt BEFORE INSERT ON private_course_preference_receipts BEGIN SELECT RAISE(ABORT,'synthetic failure'); END",
  );
  await assert.rejects(
    save(principal(owner), {
      ...input,
      operationId: crypto.randomUUID(),
      expectedRevision: restored.revision,
      name: "Must roll back",
    }),
    (e) => e.code === "UNAVAILABLE",
  );
  assert.equal(
    sql
      .prepare(
        "SELECT revision FROM private_course_preferences WHERE owner_id=? AND course_id=?",
      )
      .get(owner, courseId).revision,
    restored.revision,
  );
});
