import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { principal } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-router-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/stage2-router.ts")],
  outfile: path.join(temp, "router.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { stage2Request } = await import(
  pathToFileURL(path.join(temp, "router.mjs"))
);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const origin = "https://synthetic.invalid";
test("OCR routes enforce mutation origin and parse bounded, single-page multipart", async () => {
  const actor = principal();
  let starts = 0,
    pages = 0;
  const progress = {
    revisionId: id(2),
    operationId: id(3),
    materialVersionId: id(1),
    state: "preparing",
    pageCount: 1,
    stagedPages: 0,
    resumable: false,
  };
  const adapters = {
    identity: { resolve: async () => actor, authorize: async () => {} },
    mutationGuard: async () => {},
    intake: {
      archivedOcrStatus: async (_actor, version) => {
        assert.equal(version, id(1));
        return progress;
      },
      archivedOcrStart: async (_actor, version, operation) => {
        starts++;
        assert.equal(version, id(1));
        assert.equal(operation, id(3));
        return progress;
      },
      archivedOcrPage: async (_actor, revision, page, bytes) => {
        pages++;
        assert.equal(revision, id(2));
        assert.equal(page, 1);
        assert.equal(bytes.length, 1);
        return progress;
      },
    },
  };
  const data = JSON.stringify({
    contractVersion: "unnc-stage2-v1",
    materialVersionId: id(1),
    operationId: id(3),
  });
  let response = await stage2Request(
    new Request(origin + "/api/local/v2/materials/archived-ocr", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://wrong.invalid",
      },
      body: data,
    }),
    adapters,
  );
  assert.equal(response.status, 403);
  assert.equal(starts, 0);
  response = await stage2Request(
    new Request(origin + "/api/local/v2/materials/archived-ocr", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: data,
    }),
    adapters,
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).progress, progress);
  assert.equal(starts, 1);
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("revisionId", id(2));
  form.set("page", "1");
  form.set("image", new Blob(["x"], { type: "image/png" }));
  response = await stage2Request(
    new Request(origin + "/api/local/v2/materials/archived-ocr-page", {
      method: "POST",
      headers: { origin },
      body: form,
    }),
    adapters,
  );
  assert.equal(response.status, 200);
  assert.equal(pages, 1);
  form.append("page", "2");
  response = await stage2Request(
    new Request(origin + "/api/local/v2/materials/archived-ocr-page", {
      method: "POST",
      headers: { origin },
      body: form,
    }),
    adapters,
  );
  assert.equal(response.status, 422);
  assert.equal(pages, 1);
  response = await stage2Request(
    new Request(
      origin +
        "/api/local/v2/materials/archived-ocr?materialVersionId=" +
        id(1),
    ),
    adapters,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});
