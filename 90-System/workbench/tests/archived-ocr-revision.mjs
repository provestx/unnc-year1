import { test, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-revision-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/learning/ocr-revision.ts")],
  outfile: path.join(temp, "store.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { D1OcrRevisionStore } = await import(
  pathToFileURL(path.join(temp, "store.mjs"))
);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE auth_users(id TEXT PRIMARY KEY);
    CREATE TABLE course_catalog(course_id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE material_lifecycle(owner_id TEXT,version_id TEXT,state TEXT,revision TEXT);
    CREATE TABLE material_versions(version_id TEXT PRIMARY KEY,server_hash TEXT,payload TEXT,course_id TEXT);
    CREATE TABLE material_originals(original_id TEXT,owner_id TEXT,intake_id TEXT,payload TEXT,UNIQUE(original_id,owner_id,intake_id));
    CREATE TABLE material_upload_receipts(receipt_id TEXT,owner_id TEXT,version_id TEXT,intake_id TEXT,original_id TEXT,committed_at TEXT,revoked_at TEXT,payload TEXT,UNIQUE(receipt_id,owner_id,version_id));
    CREATE TABLE material_intakes(intake_id TEXT,owner_id TEXT,state TEXT,payload TEXT);`);
  sqlite.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/0022-archived-ocr-revisions.sql"),
      "utf8",
    ),
  );
  const db = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args) {
          return {
            async run() {
              const result = stmt.run(...args);
              return {
                success: true,
                meta: { changes: Number(result.changes) },
              };
            },
            async first() {
              return stmt.get(...args) ?? null;
            },
          };
        },
      };
    },
  };
  const hash = "a".repeat(64),
    pages = [{ page: 1, text: "" }];
  const versionPayload = JSON.stringify({
    version: { serverSha256: hash, pageCount: 1 },
  });
  const originalPayload = JSON.stringify({ original: { serverSha256: hash } });
  const receiptPayload = JSON.stringify({
    serverSha256: hash,
    byteLength: 1000,
  });
  const intakePayload = JSON.stringify({ pages });
  sqlite.prepare("INSERT INTO auth_users VALUES(?)").run(id(1));
  sqlite.prepare("INSERT INTO course_catalog VALUES(?,?)").run(id(15), "{}");
  sqlite
    .prepare("INSERT INTO material_versions VALUES(?,?,?,?)")
    .run(id(2), hash, versionPayload, id(15));
  sqlite
    .prepare("INSERT INTO material_originals VALUES(?,?,?,?)")
    .run(id(4), id(1), id(5), originalPayload);
  sqlite
    .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
    .run(id(3), id(1), id(2), id(5), id(4), "2026-01-01", null, receiptPayload);
  sqlite
    .prepare("INSERT INTO material_intakes VALUES(?,?,?,?)")
    .run(id(5), id(1), "committed", intakePayload);
  const source = {
    ownerId: id(1),
    version: {
      materialVersionId: id(2),
      mediaType: "application/pdf",
      pageCount: 1,
    },
    receipt: { receiptId: id(3), byteLength: 1000 },
    original: { original: { originalId: id(4), serverSha256: hash } },
    pages,
    lifecycleRevision: null,
    row: {
      intakeId: id(5),
      courseId: id(15),
      coursePayload: "{}",
      scopePayload: null,
      versionPayload,
      originalPayload,
      receiptPayload,
      intakePayload,
    },
  };
  return { sqlite, store: new D1OcrRevisionStore(db), source };
}

test("revision stays separate, owner scoped and fenced against altered source", async () => {
  const { sqlite, store, source } = fixture();
  const created = await store.create(
    source,
    id(6),
    id(7),
    "2026-01-01T00:00:00Z",
  );
  assert.equal(created.state, "preparing");
  assert.deepEqual(await store.byOperation(id(1), id(6)), created);
  assert.equal(await store.read(id(9), id(7)), null);
  assert.equal(
    sqlite.prepare("SELECT payload FROM material_intakes").get().payload,
    source.row.intakePayload,
  );
  sqlite
    .prepare("UPDATE material_upload_receipts SET revoked_at='2026-01-02'")
    .run();
  assert.equal(
    await store.create(source, id(8), id(10), "2026-01-01T00:00:00Z"),
    null,
  );
  sqlite.close();
});

test("concurrent checkpoints conflict and unknown cannot become a fresh failure", async () => {
  const { sqlite, store, source } = fixture();
  const original = await store.create(
    source,
    id(6),
    id(7),
    "2026-01-01T00:00:00Z",
  );
  const queued = { ...original, rowRevision: id(8), state: "queued" };
  assert.equal(await store.checkpoint(original, queued), true);
  assert.equal(
    await store.checkpoint(original, { ...queued, rowRevision: id(9) }),
    false,
  );
  const running = { ...queued, rowRevision: id(10), state: "running" };
  assert.equal(await store.checkpoint(queued, running), true);
  const unknown = { ...running, rowRevision: id(11), state: "unknown" };
  assert.equal(await store.checkpoint(running, unknown), true);
  await assert.rejects(
    store.checkpoint(unknown, {
      ...unknown,
      rowRevision: id(12),
      state: "failed",
    }),
  );
  await assert.rejects(
    store.checkpoint(unknown, {
      ...unknown,
      rowRevision: id(12),
      originalSha256: "b".repeat(64),
      state: "running",
    }),
  );
  await assert.rejects(
    store.create(source, id(13), id(14), "2026-01-01T00:00:00Z"),
  );
  sqlite.close();
});

test("lifecycle changes reject creation and finished work cannot be started again", async () => {
  const first = fixture();
  first.sqlite
    .prepare("INSERT INTO material_lifecycle VALUES(?,?,?,?)")
    .run(id(1), id(2), "withdrawn", id(16));
  assert.equal(
    await first.store.create(
      first.source,
      id(6),
      id(7),
      "2026-01-01T00:00:00Z",
    ),
    null,
  );
  first.sqlite.close();
  const second = fixture();
  const start = await second.store.create(
    second.source,
    id(6),
    id(7),
    "2026-01-01T00:00:00Z",
  );
  const failed = { ...start, state: "failed", rowRevision: id(8) };
  assert.equal(await second.store.checkpoint(start, failed), true);
  await assert.rejects(
    second.store.create(second.source, id(9), id(10), "2026-01-01T00:00:00Z"),
  );
  second.sqlite.close();
});
