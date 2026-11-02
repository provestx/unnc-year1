import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-preparation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export {preparePdfUploadOrOriginal} from "./lib/intake/pdf-upload.ts"; export {IntakeClientError} from "./lib/intake/client.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "pdf.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: [
    "pdfjs-dist/legacy/build/pdf.mjs",
    "pdfjs-dist/legacy/build/pdf.worker.mjs",
  ],
});
const { preparePdfUploadOrOriginal, IntakeClientError } = await import(
  pathToFileURL(path.join(temp, "pdf.mjs"))
);

test("unavailable browser PDF preparation falls back to the original and keeps that mode on retry", async () => {
  const file = new File(["synthetic"], "source.pdf");
  let calls = 0;
  const unavailable = async () => {
    calls++;
    throw new IntakeClientError("UNAVAILABLE", true, null, "pdf_preparation");
  };
  assert.deepEqual(await preparePdfUploadOrOriginal(file, false, unavailable), {
    images: [],
    originalOnly: true,
  });
  assert.deepEqual(await preparePdfUploadOrOriginal(file, true, unavailable), {
    images: [],
    originalOnly: true,
  });
  assert.equal(calls, 1);
  const malformed = new IntakeClientError(
    "INVALID_INPUT",
    false,
    null,
    "pdf_read",
  );
  await assert.rejects(
    preparePdfUploadOrOriginal(file, false, async () => {
      throw malformed;
    }),
    (error) => error === malformed,
  );
});
