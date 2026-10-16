// Local regression tests; production diagnostics remain a separate requirement.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runtimeFixture,
  ALICE,
  BOB,
  OWNER,
} from "./fixtures/stage2-runtime-fixture.mjs";

const input = (name = "Private mathematics") => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  name,
  academicYear: "2026-2027",
  term: "other",
});
for (const runtime of ["SQLite", "Miniflare"]) {
  test(`${runtime}: courses are private, optional codes work, and retries are idempotent`, async (t) => {
    const f = await runtimeFixture(t, { runtime, ownerPreview: true });
    const request = input();
    const response = await f.call(ALICE, "/courses", {
      method: "POST",
      input: request,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const { course } = await response.json();
    assert.equal(course.name, request.name);
    assert.equal(course.code, "");
    assert.match(course.courseId, /^[a-f0-9-]{36}$/);
    const again = await f.call(ALICE, "/courses", {
      method: "POST",
      input: request,
    });
    assert.deepEqual((await again.json()).course, course);
    const mismatch = await f.call(ALICE, "/courses", {
      method: "POST",
      input: { ...request, name: "Different name" },
    });
    assert.equal(mismatch.status, 409);
    const own = await (await f.call(ALICE, "/courses")).json();
    const other = await (await f.call(BOB, "/courses")).json();
    assert(own.courses.some((c) => c.courseId === course.courseId));
    assert(!other.courses.some((c) => c.courseId === course.courseId));
    const owner = await f.call(OWNER, "/courses", {
      method: "POST",
      input: input("Owner mathematics"),
    });
    assert.equal(owner.status, 200);
    const old = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='personal'",
    ).first();
    assert.deepEqual(JSON.parse(old.payload), {
      marker: "SYNTHETIC_LEGACY_UNCHANGED",
    });
    const marker = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind("private-course:" + course.courseId)
      .first();
    assert.equal(JSON.parse(marker.payload).ownerId, ALICE);
  });
  test(`${runtime}: foreign course IDs and malformed ownership cannot enter intake confirmation`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const created = await (
      await f.call(ALICE, "/courses", { method: "POST", input: input() })
    ).json();
    const status = await f.upload(BOB);
    const selection = f.confirmation(status);
    selection.classification = {
      ...selection.classification,
      courseId: created.course.courseId,
      academicYear: created.course.academicYear,
      term: created.course.term,
    };
    assert.equal(
      (
        await f.call(BOB, "/intake/confirm", {
          method: "POST",
          input: selection,
        })
      ).status,
      422,
    );
    const aliceStatus = await f.upload(ALICE);
    const ownSelection = f.confirmation(aliceStatus);
    ownSelection.classification = {
      ...ownSelection.classification,
      courseId: created.course.courseId,
      academicYear: created.course.academicYear,
      term: created.course.term,
    };
    assert.equal(
      (
        await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input: ownSelection,
        })
      ).status,
      200,
    );
    await f.run(
      "UPDATE workbench_snapshot SET payload=? WHERE id=?",
      JSON.stringify({ courseId: created.course.courseId }),
      "private-course:" + created.course.courseId,
    );
    const hidden = await (await f.call(ALICE, "/courses")).json();
    assert(!hidden.courses.some((c) => c.courseId === created.course.courseId));
    const fresh = await f.upload(ALICE);
    const denied = f.confirmation(fresh);
    denied.classification = ownSelection.classification;
    assert.equal(
      (
        await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input: denied,
        })
      ).status,
      422,
    );
  });
  test(`${runtime}: creating a course requires real identity, CSRF, and no client owner authority`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    for (const [actor, body, headers, expected] of [
      [null, input(), {}, 401],
      [ALICE, { ...input(), ownerId: BOB }, {}, 422],
      [ALICE, input(), { "X-Workbench-CSRF": "wrong" }, 403],
    ])
      assert.equal(
        (
          await f.call(actor, "/courses", {
            method: "POST",
            input: body,
            headers,
          })
        ).status,
        expected,
      );
  });
}
