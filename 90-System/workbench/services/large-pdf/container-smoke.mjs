import { createLargePdfServer } from "./server.mjs";
import { syntheticPdf } from "/tests/synthetic-large-pdf.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "unnc-smoke-"));
const file = path.join(dir, "synthetic.pdf"), size = 100_000_000, sha = syntheticPdf(file, size);
const server = createLargePdfServer(); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/parse`, { method: "POST", headers: { "Content-Type": "application/pdf", "Content-Length": String(size), "X-Source-Sha256": sha }, body: fs.createReadStream(file), duplex: "half" });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.sha256, sha); assert.equal(result.pages.length, 1);
  assert.match(result.pages[0].text, /Large synthetic sample/);
  process.stdout.write("100 MB synthetic PDF parsed inside isolated container\n");
} finally { await new Promise((resolve) => server.close(resolve)); await fsp.rm(dir, { recursive: true, force: true }); }
