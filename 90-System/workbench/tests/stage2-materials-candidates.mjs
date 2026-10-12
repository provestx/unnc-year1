import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-version-candidates-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/materials/candidates.ts")],
  outfile: path.join(temp, "candidates.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { suggestVersionCandidates } = await import(
  pathToFileURL(path.join(temp, "candidates.mjs"))
);
const courseId = "11111111-1111-4111-8111-111111111111";
const subject = { courseId, serverSha256: "a".repeat(64), title: "Topic One" };
test("same-name and exact-byte suggestions never merge or grant access and keep separate version IDs", () => {
  const rows = [
    {
      ...subject,
      materialVersionId: "22222222-2222-4222-8222-222222222222",
      pageCount: 2,
      serverSha256: "b".repeat(64),
      title: " TOPIC one ",
    },
    {
      ...subject,
      materialVersionId: "33333333-3333-4333-8333-333333333333",
      pageCount: 2,
    },
  ];
  const result = suggestVersionCandidates(subject, rows);
  assert.deepEqual(
    result.map((x) => x.kind),
    ["exact_bytes", "compare_revision"],
  );
  assert.equal(result.length, 2);
  assert.ok(
    result.every(
      (x) =>
        x.grantsReadAccess === false && x.requiresServerVerification === true,
    ),
  );
  assert.deepEqual(rows[0].serverSha256, "b".repeat(64));
});
test("different courses, names and bytes do not become candidates; ambiguous duplicate IDs are refused", () => {
  const row = {
    ...subject,
    materialVersionId: "22222222-2222-4222-8222-222222222222",
    pageCount: 2,
  };
  assert.deepEqual(
    suggestVersionCandidates(subject, [
      { ...row, courseId: "33333333-3333-4333-8333-333333333333" },
      {
        ...row,
        materialVersionId: "44444444-4444-4444-8444-444444444444",
        title: "Unrelated",
        serverSha256: "b".repeat(64),
      },
    ]),
    [],
  );
  assert.throws(() => suggestVersionCandidates(subject, [row, row]), {
    code: "INVALID_INPUT",
  });
});
