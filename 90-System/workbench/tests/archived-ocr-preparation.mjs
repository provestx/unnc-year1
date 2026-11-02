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
  principal,
  course,
  aliceId,
  bobId,
} from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-preparation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/learning/ocr-preparation.ts")],
  outfile: path.join(temp, "service.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { ArchivedOcrPreparation } = await import(
  pathToFileURL(path.join(temp, "service.mjs"))
);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  ),
);
async function fixture(checks = []) {
  const db = sqliteD1();
  db.db.exec(fixtureSchema);
  db.db.exec("DROP TABLE material_ocr_artifacts");
  db.db.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT,revision TEXT); CREATE TABLE material_display_names(owner_id TEXT,version_id TEXT,display_name TEXT);",
  );
  db.db.exec(
    "CREATE UNIQUE INDEX source_original_key ON material_originals(original_id,owner_id,intake_id); CREATE UNIQUE INDEX source_receipt_key ON material_upload_receipts(receipt_id,owner_id,version_id);",
  );
  db.db.prepare("INSERT INTO auth_users VALUES(?)").run(aliceId);
  db.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0022-archived-ocr-revisions.sql"),
      "utf8",
    ),
  );
  const originalBytes = new TextEncoder().encode("synthetic PDF");
  const hash = Buffer.from(
    await crypto.subtle.digest("SHA-256", originalBytes),
  ).toString("hex");
  const stamp = "2026-10-12T12:00:00.000Z",
    versionId = id(1),
    originalId = id(2),
    intakeId = id(3),
    receiptId = id(4),
    revision = id(5);
  const original = {
    original: {
      originalId,
      ownerId: aliceId,
      serverSha256: hash,
      privateStorageKey: `original/${aliceId}/${originalId}`,
    },
    intakeId,
    mediaType: "application/pdf",
    revision,
  };
  const receipt = {
    receiptId,
    intakeId,
    accountId: aliceId,
    serverSha256: hash,
    byteLength: originalBytes.length,
    originalId,
    verifiedAt: stamp,
    materialVersionId: versionId,
    committedAt: stamp,
    revokedAt: null,
  };
  const version = {
    materialId: id(6),
    materialVersionId: versionId,
    courseId: course.courseId,
    serverSha256: hash,
    canonicalSha256: null,
    byteLength: originalBytes.length,
    mediaType: "application/pdf",
    sourceUnit: "page",
    pageCount: 2,
    revision,
  };
  const statusReceipt = { ...receipt };
  delete statusReceipt.revokedAt;
  const status = {
    contractVersion: "unnc-stage2-v1",
    intakeId,
    revision,
    state: "committed",
    attempt: 0,
    receipt: statusReceipt,
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 2,
    },
    draft: null,
    failure: null,
    retentionUntil: "2027-01-01T00:00:00.000Z",
  };
  const record = {
    ownerId: aliceId,
    original: original.original,
    filename: "scan.pdf",
    byteLength: originalBytes.length,
    pages: [
      { page: 1, text: "" },
      { page: 2, text: "" },
    ],
    parsedRevision: revision,
    status,
    draft: null,
    workDeadline: null,
  };
  db.db
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(course.courseId, JSON.stringify(course));
  db.db
    .prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)")
    .run(
      versionId,
      version.materialId,
      course.courseId,
      hash,
      revision,
      JSON.stringify({ version }),
    );
  db.db
    .prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)")
    .run(originalId, aliceId, intakeId, revision, JSON.stringify(original));
  db.db
    .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
    .run(
      receiptId,
      aliceId,
      intakeId,
      originalId,
      versionId,
      stamp,
      null,
      JSON.stringify(receipt),
    );
  db.db
    .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,?)")
    .run(
      intakeId,
      aliceId,
      "committed",
      revision,
      0,
      status.retentionUntil,
      JSON.stringify(record),
      null,
    );
  const objects = new Map([
    [original.original.privateStorageKey, originalBytes],
  ]);
  let fail = false,
    afterPut = null;
  const storage = {
    async get(key) {
      return objects.get(key) ?? null;
    },
    async put(key, value) {
      if (fail) {
        fail = false;
        throw Error("lost write");
      }
      objects.set(key, Uint8Array.from(value));
      afterPut?.();
    },
    async remove() {
      throw Error("unexpected remove");
    },
  };
  const service = new ArchivedOcrPreparation({
    db,
    storage,
    identityChecks: async () => checks,
    now: () => new Date(stamp),
  });
  return {
    db,
    objects,
    service,
    versionId,
    intakeId,
    failNext: () => {
      fail = true;
    },
    afterPut: (callback) => {
      afterPut = callback;
    },
  };
}

test("prepares archived screenshots durably and retries the same page after a lost write", async () => {
  const f = await fixture();
  const start = await f.service.start(principal(), f.versionId, id(10));
  await assert.rejects(
    f.service.stagePage(
      { ...principal(), grantRevision: "grant-v2" },
      start.revisionId,
      1,
      png,
    ),
  );
  assert.equal(
    (await f.service.start(principal(), f.versionId, id(10))).revisionId,
    start.revisionId,
  );
  f.failNext();
  await assert.rejects(
    f.service.stagePage(principal(), start.revisionId, 1, png),
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_artifacts").get().state,
    "pending",
  );
  const first = await f.service.stagePage(
    principal(),
    start.revisionId,
    1,
    png,
  );
  assert.equal(first.state, "preparing");
  assert.deepEqual(
    await f.service.stagePage(principal(), start.revisionId, 1, png),
    first,
  );
  await assert.rejects(
    f.service.stagePage(principal(bobId), start.revisionId, 2, png),
  );
  const complete = await f.service.stagePage(
    principal(),
    start.revisionId,
    2,
    png,
  );
  assert.equal(complete.state, "queued");
  assert.deepEqual(
    complete.checkpoint.plan.batches.map((x) => x.images.length),
    [2],
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT count(*) n FROM material_ocr_artifacts WHERE state='staged'",
      )
      .get().n,
    2,
  );
  assert.equal(
    f.db.db
      .prepare(
        "SELECT json_extract(payload,'$.pages[0].text') text FROM material_intakes WHERE intake_id=?",
      )
      .get(f.intakeId).text,
    "",
  );
  f.db.db.close();
});

test("authorization failure prevents revision creation", async () => {
  const f = await fixture([{ sql: "SELECT 0", bindings: [] }]);
  await assert.rejects(f.service.start(principal(), f.versionId, id(10)));
  assert.equal(
    f.db.db.prepare("SELECT count(*) n FROM material_ocr_revisions").get().n,
    0,
  );
  f.db.db.close();
});

test("revocation during object write leaves a tracked intent without advancing the revision", async () => {
  const f = await fixture();
  const start = await f.service.start(principal(), f.versionId, id(10));
  f.afterPut(() =>
    f.db.db
      .prepare(
        "UPDATE material_upload_receipts SET revoked_at='2026-10-12T12:01:00.000Z'",
      )
      .run(),
  );
  await assert.rejects(
    f.service.stagePage(principal(), start.revisionId, 1, png),
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_artifacts").get().state,
    "pending",
  );
  assert.equal(
    f.db.db.prepare("SELECT state FROM material_ocr_revisions").get().state,
    "preparing",
  );
  f.db.db.close();
});
