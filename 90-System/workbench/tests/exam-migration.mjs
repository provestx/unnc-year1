// Offline only. Use deploy:quick's real directory and the installed Wrangler,
// with disposable local D1 and no inherited provider or Cloudflare credentials.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { deployQuick } from "../scripts/deploy-quick.mjs";
import { createTestSchema } from "./fixtures/test-schema.mjs";

const app = path.resolve(import.meta.dirname, "..");
const migration = "0026-exams.sql";
const ocrMigration = "0027-exam-ocr-pages.sql";
const releaseSql = (name) =>
  fs.readFileSync(path.join(app, "drizzle/migrations", name), "utf8");
const existing = [
  "auth_users",
  "course_catalog",
  "material_versions",
  "workbench_snapshot",
  "ai_daily_usage",
];
const added = ["exam_attempts", "exam_batches", "exam_steps"];
const accounts = `
INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES
  ('a','alice','synthetic','user',1),('b','bob','synthetic','user',2);
INSERT INTO course_catalog VALUES('course','{"courseId":"course","academicYear":"2026-2027"}');
INSERT INTO material_versions VALUES('version','series','course','${"a".repeat(64)}','rev','{"version":{"materialVersionId":"version","materialId":"series","courseId":"course","serverSha256":"${"a".repeat(64)}","revision":"rev"}}');
INSERT INTO workbench_snapshot VALUES('historic','{"review":"retained"}');
INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES('historic','2026-12-01','a','practice','${"b".repeat(64)}',2,0,'unknown');
`;
function addBatch(db) {
  db.exec(`
 INSERT INTO exam_batches VALUES('a','batch','course',1,'r','{"state":"complete"}');
 INSERT INTO exam_steps VALUES('a','batch',1,1,'{"questions":[]}');
 INSERT INTO exam_attempts VALUES('a','batch','attempt','op','{}','{"usage":123}');
 `);
}
const rows = (db, tables) =>
  tables.map((name) =>
    db.prepare("SELECT * FROM " + name + " ORDER BY 1").all(),
  );
const catalog = (db) =>
  db
    .prepare(
      "SELECT type,name,sql FROM sqlite_schema WHERE name GLOB 'exam_*' ORDER BY name",
    )
    .all();
function check(db) {
  assert.deepEqual(
    catalog(db).map(({ name }) => name),
    [
      "exam_attempts",
      "exam_batches",
      "exam_course",
      "exam_ocr_pages",
      "exam_steps",
    ],
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
}

test("native account setup includes the release SQL once, preserves historical profiles and enforces exam ownership", () => {
  const plan = createTestSchema({ profile: "native" });
  assert.equal(plan.version, "0029");
  assert.equal(createTestSchema().version, "0015");
  assert.deepEqual(
    plan.files
      .filter((f) => f.startsWith("drizzle/migrations/"))
      .map((f) => path.basename(f)),
    fs
      .readdirSync(path.join(app, "drizzle/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .sort(),
  );
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(plan.sql);
    db.exec(accounts);
    addBatch(db);
    check(db);
    assert.throws(
      () => db.exec("INSERT INTO exam_steps VALUES('b','batch',2,1,'{}')"),
      /FOREIGN KEY/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO exam_attempts VALUES('a','batch','other','op','{}',NULL)",
        ),
      /UNIQUE/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO exam_batches VALUES('a','other','course',2,'r','invalid')",
        ),
      /CHECK/,
    );
    const before = rows(db, [...existing, ...added]);
    db.exec(releaseSql(migration));
    db.exec(releaseSql(ocrMigration));
    assert.deepEqual(rows(db, [...existing, ...added]), before);
  } finally {
    db.close();
  }
});

test("upgrade from 0026 preserves exams and scopes OCR claims and results to an owner and source", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(createTestSchema().sql);
    db.exec(accounts);
    db.exec(releaseSql(migration));
    addBatch(db);
    const before = rows(db, [...existing, ...added]);
    db.exec(releaseSql(ocrMigration));
    assert.deepEqual(rows(db, [...existing, ...added]), before);
    const insert = db.prepare(
      "INSERT INTO exam_ocr_pages VALUES(?,?,?,?,?,?,?)",
    );
    const claim = ["a", "version", "original", 1, "operation", 100, null];
    insert.run(...claim);
    assert.throws(() => insert.run(...claim), /UNIQUE/);
    assert.throws(
      () => insert.run("unknown", ...claim.slice(1)),
      /FOREIGN KEY/,
    );
    assert.throws(
      () => insert.run("a", "unknown", ...claim.slice(2)),
      /FOREIGN KEY/,
    );
    for (const page of [0, 1.5, 2001])
      assert.throws(
        () => insert.run("a", "version", "original", page, null, null, ""),
        /CHECK/,
      );
    for (const invalid of [
      [null, null, null],
      ["lease", null, null],
      [null, 100, null],
      ["lease", 100, "text"],
      [null, 100, ""],
      ["lease", null, ""],
    ])
      assert.throws(
        () => insert.run("a", "version", "original", 2, ...invalid),
        /CHECK/,
      );
    insert.run("b", "version", "original", 1, null, null, "Bob");
    insert.run("a", "version", "other", 1, null, null, "Other original");
    insert.run("a", "version", "original", 2000, null, null, "");
    const finish = db.prepare(
      "UPDATE exam_ocr_pages SET lease=NULL, expires=NULL, content=? WHERE owner_id=? AND version_id='version' AND source_key='original' AND page=1 AND lease=?",
    );
    assert.equal(finish.run("wrong", "b", "operation").changes, 0);
    assert.equal(finish.run("wrong", "a", "stale").changes, 0);
    assert.equal(finish.run("Alice", "a", "operation").changes, 1);
    assert.equal(finish.run("wrong", "a", "operation").changes, 0);
    db.exec(releaseSql(ocrMigration));
    assert.deepEqual(
      db
        .prepare(
          "SELECT content FROM exam_ocr_pages ORDER BY owner_id,source_key,page",
        )
        .all()
        .map((row) => row.content),
      ["Alice", "", "Other original", "Bob"],
    );
    assert.deepEqual(rows(db, [...existing, ...added]), before);
    check(db);
  } finally {
    db.close();
  }
});

test("publish migrates an existing local account database before upload and skips a completed migration", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-migration-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, "wrangler.json"),
    persist = path.join(dir, "state");
  const database = {
    binding: "DB",
    database_name: "local-only",
    database_id: randomUUID(),
  };
  const configure = (migrations_dir) =>
    fs.writeFileSync(
      config,
      JSON.stringify({
        name: "exam-local",
        compatibility_date: "2026-05-15",
        d1_databases: [{ ...database, migrations_dir }],
      }),
    );
  // Local arguments are constructed from scratch. The real release config
  // and the arguments containing --remote are never passed to a subprocess.
  const local = (command, extra = []) =>
    execFileSync(
      process.execPath,
      [
        path.join(app, "node_modules/wrangler/bin/wrangler.js"),
        "d1",
        ...command,
        "DB",
        "--local",
        "--config",
        config,
        "--persist-to",
        persist,
        ...extra,
      ],
      {
        cwd: dir,
        timeout: 60000,
        env: {
          HOME: dir,
          PATH: process.env.PATH,
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_WRITE_LOGS: "false",
          CLOUDFLARE_CF_FETCH_ENABLED: "false",
          XDG_CONFIG_HOME: dir,
          WRANGLER_REGISTRY_PATH: path.join(dir, "registry"),
        },
      },
    );

  // Start with the frozen account catalog and existing rows. The deploy
  // directory contains only forward SQL, never the historical bootstrap.
  configure();
  const seed = path.join(dir, "old.sql");
  fs.writeFileSync(seed, createTestSchema().sql + "\n" + accounts);
  local(["execute"], ["--file", seed]);
  const files = fs
    .readdirSync(persist, { recursive: true })
    .filter((f) => f.endsWith(".sqlite"))
    .filter((f) => {
      const db = new DatabaseSync(path.join(persist, f), { readOnly: true });
      try {
        return db
          .prepare("SELECT 1 FROM sqlite_schema WHERE name='auth_users'")
          .get();
      } finally {
        db.close();
      }
    });
  assert.equal(files.length, 1);
  function inspect(fn) {
    const db = new DatabaseSync(path.join(persist, files[0]));
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }
  const before = inspect((db) => {
    assert.deepEqual(catalog(db), []);
    return rows(db, existing);
  });
  const commit = "a".repeat(40);
  let published = false;
  await deployQuick({
    sha: commit,
    assertReleaseReady: async () => {},
    lock: async () => ({ held: true }),
    migrate: async (args) => {
      assert.deepEqual(args.slice(0, -1), [
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
        "--config",
      ]);
      const { d1_databases } = JSON.parse(fs.readFileSync(args.at(-1), "utf8"));
      const { migrations_dir } = d1_databases.find((d) => d.binding === "DB");
      assert.equal(migrations_dir, path.join(app, "drizzle/migrations"));
      assert.ok(fs.existsSync(path.join(migrations_dir, migration)));
      assert.ok(fs.existsSync(path.join(migrations_dir, ocrMigration)));
      configure(migrations_dir);
      local(["migrations", "apply"]);
    },
    active: async () => ({ id: "synthetic" }),
    upload: async () => {
      inspect((db) => {
        check(db);
        assert.deepEqual(rows(db, existing), before);
        addBatch(db);
        db.exec(
          "INSERT INTO exam_ocr_pages VALUES ('a','version','original',1,NULL,NULL,'retained')",
        );
      });
      published = true;
      return "local-only";
    },
    select: async () => {},
    request: async () =>
      Response.json({ commit }, { headers: { "x-workbench-commit": commit } }),
  });
  assert.ok(published);
  const readback = (db) => {
    check(db);
    assert.deepEqual(
      db
        .prepare("SELECT name FROM d1_migrations ORDER BY id")
        .all()
        .map((row) => row.name),
      [
        migration,
        ocrMigration,
        "0028-account-erasure.sql",
        "0029-erasure-execution-prefix.sql",
      ],
    );
    return rows(db, [...existing, ...added, "exam_ocr_pages", "d1_migrations"]);
  };
  const first = inspect(readback);
  local(["migrations", "apply"]);
  assert.deepEqual(inspect(readback), first);
});
