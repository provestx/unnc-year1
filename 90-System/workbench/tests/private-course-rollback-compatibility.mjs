// Simulated rollback uses retained 1.0 SQL/schema/projection method bodies,
// against actual new-course HTTP writes in disposable SQLite/Miniflare D1.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE } from "./fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-course-rollback-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "tests/fixtures/legacy-1-0-course-reader.ts")],
  outfile: path.join(temp, "legacy.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
const legacy = await import(pathToFileURL(path.join(temp, "legacy.mjs")));
const secrets = [
  "Shared confidential course topic",
  "ALICESECRET",
  "Shared confidential course topic",
  "BOBSECRET",
];

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: 1.0 global readers see only compatible placeholders after two private-course writes`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const created = [];
    for (const [owner, name, code] of [
      [ALICE, secrets[0], secrets[1]],
      [BOB, secrets[2], secrets[3]],
    ]) {
      const response = await f.call(owner, "/courses", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          name,
          code,
          academicYear: "2026-2027",
          term: "semester_1",
        },
      });
      assert.equal(response.status, 200, await response.clone().text());
      const { course } = await response.json();
      assert.equal(course.name, name);
      assert.equal(course.code, code);
      const own = (await (await f.call(owner, "/courses")).json()).courses;
      assert.deepEqual(
        own.find((item) => item.courseId === course.courseId),
        course,
      );
      const other = (
        await (await f.call(owner === ALICE ? BOB : ALICE, "/courses")).json()
      ).courses;
      assert.ok(!other.some((item) => item.courseId === course.courseId));
      const marker = JSON.parse(
        (
          await f.DB.prepare(
            "SELECT payload FROM workbench_snapshot WHERE id=?",
          )
            .bind("private-course:" + course.courseId)
            .first()
        ).payload,
      );
      assert.deepEqual(marker.course, course);
      assert.equal(marker.ownerId, owner);
      created.push({ owner, course });
    }
    assert.notEqual(created[0].course.courseId, created[1].course.courseId);
    assert.equal(created[0].course.name, created[1].course.name);
    for (const { owner, course } of created) {
      const own = (await (await f.call(owner, "/courses")).json()).courses;
      assert.deepEqual(
        own.find((item) => item.courseId === course.courseId),
        course,
      );
      assert.ok(
        !own.some((item) =>
          created.some(
            (other) =>
              other.owner !== owner && other.course.courseId === item.courseId,
          ),
        ),
      );
    }
    const repository = new legacy.LegacyIntakeRepository(f.DB);
    const global = await repository.courses();
    const raw = (
      await f.DB.prepare(
        "SELECT payload FROM course_catalog ORDER BY course_id",
      ).all()
    ).results;
    for (const secret of secrets) {
      assert.ok(!JSON.stringify(raw).includes(secret));
      assert.ok(!JSON.stringify(global).includes(secret));
    }
    assert.deepEqual(
      global.find((course) => course.courseId === COURSE.courseId),
      COURSE,
      "legacy DTO is unchanged",
    );
    const service = new legacy.LegacyMaterialService(repository);
    for (const accountId of [ALICE, BOB]) {
      const actor = {
        kind: "account",
        accountId,
        dataOwner: accountId,
        username: "fixture",
        role: "user",
        capabilities: [],
        grantRevision: "fixture",
      };
      const response = Response.json({
        contractVersion: "unnc-stage2-v1",
        courses: await service.listCourses(actor),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      for (const secret of secrets) assert.ok(!body.includes(secret));
      const projected = JSON.parse(body).courses;
      assert.deepEqual(
        projected.find((course) => course.courseId === COURSE.courseId),
        COURSE,
      );
      for (const { course } of created) {
        const placeholder = projected.find(
          (item) => item.courseId === course.courseId,
        );
        assert.ok(placeholder);
        assert.equal(placeholder.name, "Private course");
        assert.equal(placeholder.code, "PRIVATE");
      }
    }
    // Deleting or corrupting the private row cannot turn the placeholder into a
    // readable legacy course, nor allow confirmation using a remembered ID.
    const { owner, course } = created[0],
      key = "private-course:" + course.courseId;
    await f.run("DELETE FROM workbench_snapshot WHERE id=?", key);
    assert.ok(
      !(await (await f.call(owner, "/courses")).json()).courses.some(
        (item) => item.courseId === course.courseId,
      ),
    );
    const status = await f.upload(owner),
      input = f.confirmation(status);
    input.classification = {
      ...input.classification,
      courseId: course.courseId,
      academicYear: course.academicYear,
      term: course.term,
    };
    assert.equal(
      (await f.call(owner, "/intake/confirm", { method: "POST", input }))
        .status,
      422,
    );
  });
