// Synthetic read-only storage and trusted proof fixtures; no live data.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  app,
  fixture,
  ids,
  principal,
  loadMaterialModules,
  requireFromApp,
} from "./stage2-materials-helper.mjs";

const m = await loadMaterialModules();
after(m.cleanup);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-display-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const { build } = createRequire(
  requireFromApp.resolve("wrangler/package.json"),
)("esbuild");
const outfile = path.join(temp, "display.mjs");
await build({
  entryPoints: [path.join(app, "lib/materials/display.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { selectMaterialPreview } = await import(pathToFileURL(outfile));
const code = (value) => (error) => error.code === value;

async function setup() {
  const f = await fixture(m.primitives);
  return {
    ...f,
    service: new m.service.MaterialService(f.repository, f.storage),
  };
}

test("personal original is preferred independently of legacy manifest page availability", async () => {
  for (const state of ["pending", "failed", "partial", "ready"]) {
    const f = await setup();
    if (state === "ready") {
      f.version.pageCount = 1;
      f.manifest.pages = f.manifest.pages.slice(0, 1);
    } else if (state !== "partial") {
      f.manifest.pages = [1, 2].map((page) => ({
        page,
        state: state === "pending" ? "pending" : "blocked",
        cleanRef: null,
        reason: "LEGACY_UNAVAILABLE",
      }));
    }
    f.manifest.state = state;
    const descriptor = await f.service.personalOriginal(
      principal(),
      ids.version,
    );
    const display = selectMaterialPreview(ids.version, descriptor);
    assert.equal(display.preferred, "private_original");
    assert.equal(display.originalId, ids.original);
    assert.equal(display.initialReady, false);
    assert.deepEqual(f.calls.storageReads, []);
    assert.equal(
      selectMaterialPreview(ids.version, {
        ...descriptor,
        initialQuestions: "ready",
      }).initialReady,
      true,
    );
  }
});

test("unowned and administrator preview reads disclose no original descriptor", async () => {
  for (const actor of [
    principal(ids.stranger),
    principal(ids.stranger, {
      role: "administrator",
      capabilities: ["business:body:read"],
    }),
  ]) {
    const f = await setup();
    assert.equal(await f.service.personalOriginal(actor, ids.version), null);
    await assert.rejects(
      f.service.original(actor, ids.original),
      code("NOT_FOUND"),
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("mismatched and malformed descriptors fail closed without storage paths", async () => {
  const f = await setup();
  const descriptor = await f.service.personalOriginal(principal(), ids.version);
  for (const candidate of [
    { ...descriptor, materialVersionId: ids.otherVersion },
    { ...descriptor, originalId: "https://synthetic.invalid/private" },
    { ...descriptor, privateStorageKey: "private/secret" },
  ])
    assert.equal(
      selectMaterialPreview(ids.version, candidate).originalId,
      null,
    );
  assert.equal(
    selectMaterialPreview(ids.otherVersion, descriptor).originalId,
    null,
  );
  assert.equal(selectMaterialPreview(ids.version, null).originalId, null);
  f.receipt.revokedAt = "2026-10-12T01:02:00Z";
  assert.equal(
    await f.service.personalOriginal(principal(), ids.version),
    null,
  );
});

test("private original responses keep no-store and never redirect", async () => {
  const f = await setup();
  const response = await f.service.original(principal(), ids.original);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(response.headers.get("Location"), null);
  assert.equal(response.headers.get("Content-Location"), null);
});

test("original metadata hook reuses exact receipt and owner validation", async () => {
  for (const change of [
    (f) => {
      f.receipt.revokedAt = "2026-10-12T01:02:00Z";
    },
    (f) => {
      f.receipt.committedAt = null;
    },
    (f) => {
      f.receipt.materialVersionId = ids.otherVersion;
    },
    (f) => {
      f.receipt.serverSha256 = "0".repeat(64);
    },
    (f) => {
      f.receipt.byteLength++;
    },
    (f) => {
      f.receipt.accountId = ids.stranger;
    },
    (f) => {
      f.original.original.ownerId = ids.stranger;
    },
    (f) => {
      f.original.intakeId = ids.otherVersion;
    },
    (f) => {
      f.repository.original = async () => null;
    },
  ]) {
    const f = await setup();
    change(f);
    assert.equal(
      await f.service.personalOriginal(principal(), ids.version),
      null,
    );
    assert.deepEqual(f.calls.storageReads, []);
  }
});

test("existing audited body reader remains separate from personal preview selection", async () => {
  const f = await setup();
  const descriptor = await f.service.personalOriginal(
    principal(ids.stranger, { role: "administrator" }),
    ids.version,
  );
  assert.equal(descriptor, null);
  const target = await f.service.bodyReader.describe(
    "material_original",
    ids.original,
    null,
  );
  assert.equal(target.ownerId, ids.owner);
  const response = await f.service.bodyReader.read(target);
  assert.equal(
    await response.text(),
    new TextDecoder().decode(f.originalBytes),
  );
  f.original.revision = "changed-after-audit";
  await assert.rejects(
    f.service.bodyReader.read(target),
    code("REVISION_CONFLICT"),
  );
});
