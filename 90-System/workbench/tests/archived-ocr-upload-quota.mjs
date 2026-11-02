import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  sqliteD1,
  aliceId,
  bobId,
} from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-quota-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/intake/repository.ts")],
  outfile: path.join(temp, "repo.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { IntakeRepository } = await import(
  pathToFileURL(path.join(temp, "repo.mjs"))
);
test("normal uploads include same-day OCR artifacts in their existing byte allowance", async () => {
  const d1 = sqliteD1();
  d1.db.exec(fixtureSchema);
  d1.db
    .prepare("INSERT INTO material_ocr_artifacts VALUES(?,?,?)")
    .run(aliceId, 1234, "2026-10-12T10:00:00.000Z");
  d1.db
    .prepare("INSERT INTO material_ocr_artifacts VALUES(?,?,?)")
    .run(aliceId, 555, "2026-10-11T10:00:00.000Z");
  d1.db
    .prepare("INSERT INTO material_ocr_artifacts VALUES(?,?,?)")
    .run(bobId, 999, "2026-10-12T10:00:00.000Z");
  const usage = await new IntakeRepository(d1).usage(
    aliceId,
    "2026-10-12",
    "2026-10-12T12:00:00.000Z",
  );
  assert.equal(usage.bytes, 1234);
  d1.db.close();
});
