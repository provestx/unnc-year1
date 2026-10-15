// Synthetic metadata only; no real owners, credentials, storage or model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-courses-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/materials/courses.ts")],
  outfile: path.join(temp, "courses.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const c = await import(pathToFileURL(path.join(temp, "courses.mjs")));

const courseA = {
  courseId: "11111111-1111-4111-8111-111111111111",
  academicYear: "2026-2027",
  term: "semester_1",
  name: "Introduction to Economics",
  code: "ECON101",
  aliases: [
    { source: "display", value: " Economics " },
    { source: "legacy", value: "ECON" },
  ],
};
const courseB = {
  ...courseA,
  courseId: "22222222-2222-4222-8222-222222222222",
  academicYear: "2027-2028",
};
const ownerA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const mappingA = {
  source: "synthetic:course",
  ownerId: ownerA,
  legacyId: "ECON",
  targetId: courseA.courseId,
  evidenceRef: "synthetic:explicit-reviewed-map",
};
const invalid = (call) =>
  assert.throws(
    call,
    (error) => error.name === "IntakeError" && error.code === "INVALID_INPUT",
  );

test("canonical metadata normalizes display fields while preserving original alias values", () => {
  const input = {
    ...courseA,
    courseId: "ABCDEFAB-1234-4123-8123-ABCDEFABCDEF",
    name: "  Cafe\u0301   Economics  ",
    code: "  econ101  ",
  };
  const result = c.validateCourseIdentity(input);
  assert.equal(result.courseId, "abcdefab-1234-4123-8123-abcdefabcdef");
  assert.equal(result.name, "Café Economics");
  assert.equal(result.code, "ECON101");
  assert.deepEqual(result.aliases, courseA.aliases);
  assert.equal(input.code, "  econ101  ");
});

test("academic year must have four-digit consecutive years", () => {
  assert.equal(c.validateAcademicYear("2026-2027"), "2026-2027");
  for (const year of [
    "2026-2026",
    "2026-2028",
    "2027-2026",
    "26-27",
    "2026/2027",
    " 2026-2027",
    "9999-10000",
    null,
  ]) {
    invalid(() => c.validateAcademicYear(year));
    invalid(() => c.validateCourseIdentity({ ...courseA, academicYear: year }));
  }
});

test("term aliases are explicit; arbitrary seasons, dates and filenames are rejected", () => {
  for (const [value, expected] of [
    ["semester_1", "semester_1"],
    [" Semester   1 ", "semester_1"],
    ["第一学期", "semester_1"],
    ["Semester 2", "semester_2"],
    ["第二学期", "semester_2"],
    ["暑期", "summer"],
    ["Other", "other"],
  ])
    assert.equal(c.canonicalTerm(value), expected);
  for (const value of [
    "Autumn",
    "Fall",
    "2026-10",
    "lecture-Semester-1.pdf",
    "semester 3",
    "",
    null,
  ])
    invalid(() => c.canonicalTerm(value));
  invalid(() => c.validateCourseIdentity({ ...courseA, term: "Semester 1" }));
});

test("UUID, code, text controls, excessive metadata and extra authority are rejected", () => {
  for (const change of [
    { courseId: "ECON" },
    { code: "ECON-101" },
    { code: "ＥＣＯＮ" },
    { code: "ß" },
    { code: "X".repeat(41) },
    { name: " \t " },
    { name: "name\u202eprivate" },
    { name: "x".repeat(201) },
    { aliases: [{ source: "model", value: "ECON" }] },
    { aliases: [{ source: "legacy", value: "ECON", ownerId: ownerA }] },
    { aliases: [{ source: "legacy", value: "\u200bECON" }] },
    { aliases: [{ source: "legacy", value: " " }] },
    {
      aliases: Array.from({ length: 101 }, (_, index) => ({
        source: "display",
        value: "alias" + index,
      })),
    },
    {
      aliases: [
        { source: "legacy", value: "ECON" },
        { source: "legacy", value: "ECON" },
      ],
    },
    { privateStorageKey: "private/synthetic-original" },
    { ownerId: ownerA },
  ])
    invalid(() => c.validateCourseIdentity({ ...courseA, ...change }));
});

test("alias lookup does not select the first match and can require exact year and term", () => {
  const ambiguous = c.resolveCourseAlias([courseB, courseA], {
    source: "display",
    value: "economics",
  });
  assert.equal(ambiguous.status, "ambiguous");
  assert.deepEqual(
    ambiguous.courses.map((course) => course.courseId),
    [courseA.courseId, courseB.courseId],
  );
  const result = c.resolveCourseAlias([courseB, courseA], {
    source: "display",
    value: "ＥＣＯＮＯＭＩＣＳ",
    academicYear: "2026-2027",
    term: "semester_1",
  });
  assert.equal(result.status, "matched");
  assert.equal(result.course.courseId, courseA.courseId);
  assert.equal(
    c.resolveCourseAlias([courseA], { source: "display", value: "ECON" })
      .status,
    "not_found",
  );
  assert.equal(
    c.resolveCourseAlias([courseA], {
      source: "legacy",
      value: "ECON",
      term: "semester_2",
    }).status,
    "not_found",
  );
  assert.equal(
    c.resolveCourseAlias([courseA], { source: "display", value: courseA.name })
      .status,
    "not_found",
  );
});

test("two courses sharing a scoped alias stay ambiguous and malformed queries fail", () => {
  assert.equal(
    c.resolveCourseAlias(
      [courseA, { ...courseB, academicYear: courseA.academicYear }],
      {
        source: "legacy",
        value: "ECON",
        academicYear: courseA.academicYear,
        term: courseA.term,
      },
    ).status,
    "ambiguous",
  );
  invalid(() =>
    c.resolveCourseAlias([courseA, courseA], {
      source: "legacy",
      value: "ECON",
    }),
  );
  invalid(() =>
    c.resolveCourseAlias([courseA], {
      source: "legacy",
      value: "ECON",
      academicYear: "2026-2028",
    }),
  );
  invalid(() =>
    c.resolveCourseAlias([courseA], {
      source: "legacy",
      value: "ECON",
      ownerId: ownerA,
    }),
  );
});

test("legacy mappings require exact source, owner and legacy ID without inferred fallback", () => {
  const key = { source: mappingA.source, ownerId: ownerA, legacyId: "ECON" };
  assert.deepEqual(c.resolveLegacyMapping([mappingA], key), mappingA);
  assert.equal(
    c.resolveLegacyMapping([mappingA], { ...key, ownerId: ownerB }),
    null,
  );
  assert.equal(
    c.resolveLegacyMapping([mappingA], {
      ...key,
      source: "synthetic:question",
    }),
    null,
  );
  assert.equal(
    c.resolveLegacyMapping([mappingA], { ...key, legacyId: "econ" }),
    null,
  );
  assert.equal(
    c.resolveLegacyMapping([mappingA], { ...key, legacyId: " ECON " }),
    null,
  );
  const legacy = { ...mappingA, ownerId: "legacy:admin" };
  assert.deepEqual(
    c.resolveLegacyMapping([legacy], { ...key, ownerId: "legacy:admin" }),
    legacy,
  );
  assert.equal(c.resolveLegacyMapping([legacy], key), null);
});

test("legacy key uniqueness is global; duplicate rows and conflicting targets both fail", () => {
  const key = { source: mappingA.source, ownerId: ownerA, legacyId: "ECON" };
  invalid(() => c.resolveLegacyMapping([mappingA, mappingA], key));
  invalid(() =>
    c.resolveLegacyMapping(
      [mappingA, { ...mappingA, targetId: courseB.courseId }],
      key,
    ),
  );
  const otherOwner = {
    ...mappingA,
    ownerId: ownerB,
    targetId: courseB.courseId,
  };
  assert.deepEqual(
    c.resolveLegacyMapping([mappingA, otherOwner], { ...key, ownerId: ownerB }),
    otherOwner,
  );
});

test("legacy mapping metadata is strict and never derives an owner from username", () => {
  for (const change of [
    { source: "" },
    { source: "\nsynthetic:course" },
    { legacyId: "" },
    { ownerId: "admin" },
    { ownerId: "personal" },
    { ownerId: "preview" },
    { ownerId: null },
    { ownerId: "legacy:other" },
    { targetId: "ECON101" },
    { evidenceRef: "" },
    { evidenceRef: "x".repeat(501) },
    { username: "synthetic_admin" },
  ])
    invalid(() => c.validateLegacyMapping({ ...mappingA, ...change }));
  invalid(() =>
    c.resolveLegacyMapping([mappingA], {
      source: mappingA.source,
      legacyId: mappingA.legacyId,
    }),
  );
});
