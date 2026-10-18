// Deterministic display/date helpers only. No network, models or user data.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-course-deadline-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/materials/display.ts"; export * from "./lib/intake/deadline-input.ts";',
    resolveDir: app,
  },
  outfile: path.join(temp, "helpers.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const h = await import(pathToFileURL(path.join(temp, "helpers.mjs")));
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const course = (courseId, aliases = []) => ({
  courseId,
  name: "Shared name",
  code: "SAME",
  aliases,
  academicYear: "2026-2027",
  term: "semester_1",
});
test("course filter uses immutable course relationships and explicit unambiguous legacy aliases", () => {
  const courses = [course(A, [{ source: "legacy", value: "ECON" }]), course(B)];
  const materials = [
    { filename: "B.pdf", courseId: A },
    { filename: "A.pdf", courseId: B },
    { filename: "ECON.pdf" },
  ];
  assert.equal(h.resolveMaterialCourseId("ECON", courses), A);
  assert.equal(h.resolveMaterialCourseId("Shared name", courses), null);
  assert.equal(h.resolveMaterialCourseId(A, courses), A);
  assert.deepEqual(h.materialsForCourse(materials, A), [materials[0]]);
  assert.deepEqual(h.materialsForCourse(materials, null), []);
  courses[1].aliases = [{ source: "legacy", value: "ECON" }];
  assert.equal(h.resolveMaterialCourseId("ECON", courses), null);
});
test("deadline controls preserve source offset/seconds and serialize independently of host timezone", () => {
  for (const value of [
    "2026-10-20T18:00:00+08:00",
    "2026-12-31T23:59:59.123-03:30",
    "2028-02-29T12:30:00+05:45",
  ])
    assert.equal(h.deadlineValue(h.deadlineFields(value)), value);
  assert.equal(
    h.deadlineValue(h.deadlineFields("2026-10-20T10:00:00Z")),
    "2026-10-20T10:00:00+00:00",
  );
  for (const offset of ["+00:00", "+01:00", "+08:00", "-05:00"])
    assert.equal(
      h.deadlineValue({ date: "2026-10-25", time: "01:30", offset }),
      `2026-10-25T01:30:00${offset}`,
    );
  assert.equal(
    Date.parse(
      h.deadlineValue({ date: "2026-10-20", time: "01:00", offset: "+08:00" }),
    ),
    Date.parse("2026-10-19T17:00:00Z"),
  );
});
test("incomplete/invalid dates are not silently normalized into valid deadline values", () => {
  for (const fields of [
    { date: "2026-02-29", time: "12:00", offset: "+08:00" },
    { date: "2026-04-31", time: "12:00", offset: "+08:00" },
    { date: "2026-10-20", time: "", offset: "+08:00" },
    { date: "", time: "12:00", offset: "+08:00" },
    { date: "2026-10-20", time: "24:00", offset: "+08:00" },
  ])
    assert.equal(h.deadlineValue(fields), null);
  assert.ok(h.deadlineOffsets.includes("+05:45"));
  assert.ok(h.deadlineOffsets.includes("+14:00"));
  assert.ok(h.deadlineOffsets.includes("-12:00"));
});

test("partial date edits remain in the private draft fingerprint and restore without a browser timezone", () => {
  const first = { date: "2026-12-30", time: "", offset: "+08:00" };
  const second = { ...first, date: "2026-12-31" };
  assert.notEqual(h.deadlineEditValue(first), h.deadlineEditValue(second));
  assert.deepEqual(h.deadlineFields(h.deadlineEditValue(second)), second);
  assert.equal(h.deadlineValue(second), null);
});
