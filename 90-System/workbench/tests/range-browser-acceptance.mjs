import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  runRangeBrowserAcceptance,
  validateRangeProbeResults,
} from "../scripts/range-browser-acceptance.mjs";
import { accountId } from "../scripts/release-backup.mjs";

const values = {
  pdf: {
    ok: true,
    format: "scanned_pdf",
    page: 1,
    pageCount: 1,
    mediaType: "image/jpeg",
    previewBytes: 42,
  },
  image: {
    ok: true,
    format: "png",
    sourceType: "image/png",
    previewType: "image/jpeg",
    previewBytes: 42,
  },
  docx: { ok: true, format: "docx", units: 1, containsSyntheticText: true },
  pptx: { ok: true, format: "pptx", units: 1, containsSyntheticText: true },
};
test("remote synthetic receipt requires all four real-shaped results", () => {
  validateRangeProbeResults(values);
  for (const name of Object.keys(values)) {
    const bad = structuredClone(values);
    bad[name].ok = false;
    assert.throws(() => validateRangeProbeResults(bad));
  }
});

test("reader requires remote-only probe config and consumes every response", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "range-reader-test-"),
  );
  fs.writeFileSync(path.join(directory, "worker.mjs"), "synthetic bundle");
  fs.writeFileSync(
    path.join(directory, "wrangler.json"),
    JSON.stringify({
      browser: { binding: "SYNTHETIC_BROWSER", remote: true },
      account_id: accountId,
      vars: { PROBE_NONCE: "d".repeat(64) },
      workers_dev: false,
      preview_urls: false,
    }),
  );
  const child = new EventEmitter();
  child.kill = () => {
    child.killed = true;
  };
  const seen = [];
  const receipt = await runRangeBrowserAcceptance({
    sourceSha: "a".repeat(40),
    activeVersionId: "11111111-1111-4111-8111-111111111111",
    prepare: async () => ({ directory }),
    port: async () => 12345,
    start: () => child,
    request: async (url) => {
      let key = new URL(url).pathname.slice(1);
      if (key.startsWith("__ready/")) key = "__ready";
      seen.push(key);
      return key === "__ready"
        ? { status: 200, text: async () => "d".repeat(64) }
        : { ok: true, json: async () => values[key] };
    },
  });
  assert.deepEqual(seen, ["__ready", "pdf", "docx", "pptx", "image"]);
  assert.equal(receipt.remote, true);
  assert.match(receipt.bundleSha256, /^[a-f0-9]{64}$/);
  assert.equal(child.killed, true);
  assert.equal(fs.existsSync(directory), false);
});
