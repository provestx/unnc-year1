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
    ["exam_attempts", "exam_batches", "exam_course", "exam_steps"],
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
}

test("native account setup includes the release SQL once, preserves historical profiles and enforces exam ownership", () => {
  const plan = createTestSchema({ profile: "native" });
  assert.equal(plan.version, "0026");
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
    db.exec(
      fs.readFileSync(path.join(app, "drizzle/migrations", migration), "utf8"),
    );
    assert.deepEqual(rows(db, [...existing, ...added]), before);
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
  let published = false;
  await deployQuick({
    sha: "a".repeat(40),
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
      configure(migrations_dir);
      local(["migrations", "apply"]);
    },
    active: async () => ({ id: "synthetic" }),
    upload: async () => {
      inspect((db) => {
        check(db);
        assert.deepEqual(rows(db, existing), before);
        addBatch(db);
      });
      published = true;
      return "local-only";
    },
    select: async () => {},
    request: async () => ({ status: 200 }),
  });
  assert.ok(published);
  const readback = (db) => {
    check(db);
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name=?")
        .get(migration).n,
      1,
    );
    return rows(db, [...existing, ...added, "d1_migrations"]);
  };
  const first = inspect(readback);
  local(["migrations", "apply"]);
  assert.deepEqual(inspect(readback), first);
});
