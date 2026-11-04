import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  migrateTaskSchema,
  migrateAccountSchema,
} from "../scripts/migrate-cloud.mjs";
import { ORDERED_REVIEW_MIGRATIONS } from "../scripts/stage6-production-package.mjs";
import { reviewedPersonalTransform } from "../scripts/personal-materials-transform.mjs";
import { reviewTaskSuccessorPlans } from "../scripts/task-material-schema-plan.mjs";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";
import { invitationVerificationSchemaPlan } from "../scripts/invitation-verification-schema-plan.mjs";
import { tutorialCompletionSchemaPlan } from "../scripts/tutorial-completion-schema-plan.mjs";
import { registrationEmailSchemaPlan } from "../scripts/registration-email-schema-plan.mjs";
import { scopedSharedEmailSchemaPlan } from "../scripts/scoped-shared-email-schema-plan.mjs";
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE cloud_sessions(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE cloud_reviews(id TEXT PRIMARY KEY,result TEXT);INSERT INTO cloud_sessions VALUES('synthetic','retained original');INSERT INTO cloud_reviews VALUES('synthetic','retained imported review');",
  );
  const query = async (sql) =>
    /^SELECT|^PRAGMA/.test(sql)
      ? { results: db.prepare(sql).all() }
      : (db.exec(sql), { results: [] });
  return { db, query };
}
test("approved migration is additive and replay preserves sessions, reviews, queues and trash", async () => {
  const { db, query } = fixture();
  let assertions = 0;
  const assertLease = async () => {
    assertions++;
  };
  try {
    const result = await migrateTaskSchema({ query, assertLease });
    assert.equal(result.createdTables.length, 6);
    assert.equal(result.createdIndexes.length, 3);
    assert.equal(result.countsBefore.cloud_sessions, 1);
    assert.equal(
      db.prepare("SELECT payload FROM cloud_sessions").get().payload,
      "retained original",
    );
    db.exec(
      "INSERT INTO practice_archives VALUES('synthetic','retained archive',NULL,'v1','op1');INSERT INTO task_operations(op_id,entity_id,kind,base,patch,request_hash,status,created_at,updated_at) VALUES('synthetic','page','update','{}','{}','hash','pending','time','time');",
    );
    const second = await migrateTaskSchema({ query, assertLease });
    assert.deepEqual(second.createdTables, []);
    assert.deepEqual(second.createdIndexes, []);
    assert.equal(second.countsAfter.practice_archives, 1);
    assert.equal(second.countsAfter.task_operations, 1);
    assert.equal(
      db.prepare("SELECT result FROM cloud_reviews").get().result,
      "retained imported review",
    );
    assert.ok(assertions >= 20);
  } finally {
    db.close();
  }
});
test("changed migration is rejected before any query; lease loss stops before DDL", async () => {
  let calls = 0;
  await assert.rejects(
    migrateTaskSchema({
      sql: "DROP TABLE cloud_sessions;",
      query: async () => {
        calls++;
      },
      assertLease: async () => {
        calls++;
      },
    }),
    /评审/,
  );
  assert.equal(calls, 0);
  const { db, query } = fixture();
  let assertions = 0;
  try {
    await assert.rejects(
      migrateTaskSchema({
        query,
        assertLease: async () => {
          if (++assertions > 1) throw new Error("synthetic lease lost");
        },
      }),
      /lease lost/,
    );
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM sqlite_master WHERE name='task_cache'")
        .get().n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM cloud_sessions").get().n,
      1,
    );
  } finally {
    db.close();
  }
});
test("publishing schema has no destructive statements and migration stays the reviewed file", () => {
  const schema = fs.readFileSync(
    new URL("../cloud/schema.sql", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(schema, /\b(?:DROP|DELETE|TRUNCATE|ALTER)\b/i);
  const publish = fs.readFileSync(
    new URL("../scripts/publish-cloud.mjs", import.meta.url),
    "utf8",
  );
  const branches = publish
    .slice(publish.indexOf("\nif (codeOnly) {"))
    .split("\n} else {");
  assert.equal(branches.length, 2, "check both code-only and full publication");
  for (const branch of branches)
    assert.match(
      branch,
      /await migrateBeforeDeploy\(\{\s*reviewedStage2: await reviewedStage2ForPublish\(\),\s*\}\);\s*wrangler\('deploy', '--config', 'dist\/server\/wrangler\.json'\);/,
      "each deployment must immediately follow migration with reviewed ports",
    );
  assert.equal(
    [...publish.matchAll(/\bawait migrateBeforeDeploy\(/g)].length,
    2,
    "no additional migration call may omit the reviewed ports",
  );
});
test("incompatible existing trash is preserved and stops deployment instead of modifying it", async () => {
  const { db, query } = fixture();
  try {
    db.exec(
      "CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY);INSERT INTO practice_archives VALUES('retained');",
    );
    await assert.rejects(
      migrateTaskSchema({ query, assertLease: async () => {} }),
      /不兼容/,
    );
    assert.equal(
      db.prepare("SELECT session_id FROM practice_archives").get().session_id,
      "retained",
    );
  } finally {
    db.close();
  }
});

const accountSql = () =>
  Object.fromEntries(
    [
      "0002-isolated-account-preview",
      "0003-owner-task-content",
      "0004-student-email",
    ].map((name) => [
      name.slice(0, 4),
      fs.readFileSync(
        new URL("../cloud/migrations/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    ]),
  );
function accountFixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(
    fs.readFileSync(new URL("../cloud/schema.sql", import.meta.url), "utf8"),
  );
  db.exec(`
  INSERT INTO workbench_snapshot VALUES('personal','{"marker":"synthetic private admin snapshot"}');
  INSERT INTO cloud_sessions VALUES('synthetic-session','personal','created','updated','draft','{"answer":"retained synthetic original answer"}');
  INSERT INTO cloud_reviews VALUES('synthetic-session','graded','started','graded','imported','synthetic-model','{"basis":"retained synthetic review"}',NULL);
  INSERT INTO login_attempts VALUES('synthetic-login',1,2);
  INSERT INTO cloud_sync VALUES('synthetic-sync','fired','synthetic-private-session-url','finished');
  INSERT INTO task_checks VALUES('synthetic-page','synthetic-task','retained synthetic task','synthetic-notion-url','checked','synced');
  INSERT INTO recall_followups VALUES('synthetic-basis','synthetic-question','ready','started','retained synthetic followup');
  INSERT INTO task_cache VALUES('synthetic-page','v1','observed','synthetic-hash','{"body":"retained synthetic cache"}');
  INSERT INTO task_versions VALUES('synthetic-page','v1','{"title":"retained synthetic version"}');
  INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at) VALUES('synthetic-op','synthetic-page','update','v1','{}','{"title":"retained synthetic pending patch"}','synthetic-request','pending','created','updated');
  INSERT INTO task_sync_state VALUES('synthetic-state','{"cursor":"retained synthetic cursor"}');
  INSERT INTO practice_archives VALUES('synthetic-session','archived',NULL,'v1','synthetic-archive-op');
  INSERT INTO study_writer_lease VALUES('synthetic-lease','synthetic-holder',12345);
 `);
  const query = async (sql) =>
    /^SELECT|^PRAGMA/.test(sql)
      ? { results: db.prepare(sql).all() }
      : (db.exec(sql), { results: [] });
  return { db, query };
}
function contentHashes(db, projections = {}) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      createHash("sha256")
        .update(
          JSON.stringify(
            db
              .prepare("SELECT " + (projections[name] || "*") + " FROM " + name)
              .all()
              .map((row) => JSON.stringify(row))
              .sort(),
          ),
        )
        .digest("hex"),
    ]),
  );
}
function seedAccountRows(db) {
  db.exec(`
 INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES('synthetic-user','synthetic_user','synthetic-password-hash','user',1);
 INSERT INTO auth_sessions VALUES('synthetic-user-token','synthetic-user','user',1,2,3);
 INSERT INTO auth_sessions VALUES('synthetic-admin-token',NULL,'admin',1,2,3);
 INSERT INTO auth_sessions VALUES('synthetic-preview-token',NULL,'preview',1,2,3);
 INSERT INTO auth_rate_limits VALUES('synthetic-budget',1,2);
 INSERT INTO auth_form_tokens VALUES('synthetic-csrf',12345);
 INSERT INTO auth_revoked_legacy VALUES('synthetic-revoked',12345);
 INSERT INTO user_workbench_snapshots VALUES('synthetic-user','{"courses":[],"marker":"synthetic user snapshot"}');
 INSERT INTO user_files VALUES('synthetic-user','same.md','c3ludGhldGlj','text/plain;charset=utf-8');
 INSERT INTO account_task_content VALUES('legacy:admin','same-task','read',NULL,'{"marker":"synthetic admin body"}');
 INSERT INTO account_task_content VALUES('synthetic-user','same-task','read',NULL,'{"marker":"synthetic user body"}');
 `);
}

test("account migrations create 8 tables and 1 index; first execution and populated replay preserve every existing table content hash", async () => {
  const { db, query } = accountFixture();
  let assertions = 0;
  const assertLease = async () => {
    assertions++;
  };
  try {
    const before = contentHashes(db),
      result = await migrateAccountSchema({ query, assertLease });
    assert.equal(result.createdTables.length, 8);
    assert.deepEqual(result.createdIndexes, ["auth_sessions_user"]);
    assert.deepEqual(
      result.migrations.map((m) => m.id),
      ["0002", "0003", "0004"],
    );
    for (const [name, hash] of Object.entries(before)) {
      assert.equal(
        contentHashes(db)[name],
        hash,
        name + " must retain its exact original rows",
      );
      assert.equal(result.countsBefore[name], 1);
      assert.equal(result.countsAfter[name], 1);
    }
    for (const name of result.createdTables)
      assert.equal(
        db.prepare("SELECT count(*) n FROM " + name).get().n,
        0,
        name + " must not copy admin records",
      );
    seedAccountRows(db);
    const populated = contentHashes(db),
      replayed = await migrateAccountSchema({ query, assertLease });
    assert.deepEqual(replayed.createdTables, []);
    assert.deepEqual(replayed.createdIndexes, []);
    assert.deepEqual(contentHashes(db), populated);
    assert.deepEqual(replayed.countsBefore, replayed.countsAfter);
    assert.equal(replayed.countsAfter.auth_sessions, 3);
    assert.equal(replayed.countsAfter.account_task_content, 2);
    assert.ok(assertions > 30);
  } finally {
    db.close();
  }
});

test("old account rows upgrade with NULL email and unchanged original columns; populated email replay has no writes or schema changes", async () => {
  const { db, query } = accountFixture(),
    sql = accountSql(),
    originalColumns = "id,username,password_hash,role,created_at",
    statements = [];
  try {
    db.exec(sql["0002"]);
    db.exec(sql["0003"]);
    seedAccountRows(db);
    const before = contentHashes(db),
      usersBefore = db
        .prepare("SELECT " + originalColumns + " FROM auth_users")
        .all();
    const upgraded = await migrateAccountSchema({
      assertLease: async () => {},
      query: async (statement) => {
        statements.push(statement);
        return query(statement);
      },
    });
    assert.deepEqual(upgraded.createdTables, []);
    assert.deepEqual(upgraded.createdIndexes, []);
    assert.deepEqual(upgraded.addedColumns, ["auth_users.student_email"]);
    assert.equal(
      statements.filter((sql) => sql.startsWith("ALTER ")).length,
      1,
    );
    assert.deepEqual(
      db.prepare("SELECT " + originalColumns + " FROM auth_users").all(),
      usersBefore,
    );
    assert.deepEqual(
      contentHashes(db, { auth_users: originalColumns }),
      before,
    );
    assert.deepEqual(
      db
        .prepare("SELECT student_email FROM auth_users")
        .all()
        .map((row) => row.student_email),
      [null],
    );
    assert.deepEqual(upgraded.countsBefore, upgraded.countsAfter);
    db.exec(`
 INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES('synthetic-new-student','synthetic_new_student','synthetic-new-hash','user',2,'student@example.invalid');
 INSERT INTO user_workbench_snapshots VALUES('synthetic-new-student','{"courses":[],"marker":"new synthetic student"}');
 INSERT INTO auth_sessions VALUES('synthetic-new-student-token','synthetic-new-student','user',2,2,3);
 `);
    const populated = contentHashes(db),
      changes = db.prepare("SELECT total_changes() n").get().n,
      version = db.prepare("PRAGMA schema_version").get().schema_version;
    statements.length = 0;
    const replay = await migrateAccountSchema({
      assertLease: async () => {},
      query: async (statement) => {
        statements.push(statement);
        return query(statement);
      },
    });
    assert.deepEqual(replay.addedColumns, []);
    assert.equal(
      statements.some((sql) => sql.startsWith("ALTER ")),
      false,
    );
    assert.deepEqual(contentHashes(db), populated);
    assert.equal(db.prepare("SELECT total_changes() n").get().n, changes);
    assert.equal(
      db.prepare("PRAGMA schema_version").get().schema_version,
      version,
    );
    assert.equal(
      db
        .prepare(
          "SELECT student_email FROM auth_users WHERE id='synthetic-user'",
        )
        .get().student_email,
      null,
    );
    assert.equal(
      db
        .prepare(
          "SELECT student_email FROM auth_users WHERE id='synthetic-new-student'",
        )
        .get().student_email,
      "student@example.invalid",
    );
    assert.deepEqual(replay.countsBefore, replay.countsAfter);
  } finally {
    db.close();
  }
});

test("malformed email columns or weakened original account constraints stop before any CREATE or ALTER and preserve all rows", async () => {
  const original = accountSql()["0002"],
    append = (column) =>
      original.replace(
        "created_at INTEGER NOT NULL\n);",
        "created_at INTEGER NOT NULL,\n " + column + "\n);",
      ),
    variants = [
      append("student_email INTEGER"),
      append("student_email TEXT NOT NULL"),
      append("student_email TEXT DEFAULT NULL"),
      append("student_email TEXT DEFAULT ''"),
      append("student_email TEXT, unexpected_column TEXT"),
      original.replace(
        " username TEXT",
        " student_email TEXT,\n username TEXT",
      ),
      append("student_email TEXT").replace(" CHECK(role='user')", ""),
      append("student_email TEXT").replace(" UNIQUE COLLATE NOCASE", " UNIQUE"),
    ];
  for (const variant of variants) {
    const { db, query } = accountFixture();
    let ddl = 0;
    try {
      db.exec(variant);
      db.exec(accountSql()["0003"]);
      db.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,?,?,?)",
      ).run(
        "synthetic-retained-email",
        "synthetic_retained_email",
        "synthetic-password-hash",
        "user",
        1,
        "retained@example.invalid",
      );
      const before = contentHashes(db);
      await assert.rejects(
        migrateAccountSchema({
          assertLease: async () => {},
          query: async (sql) => {
            if (/^(CREATE|ALTER)\b/.test(sql)) ddl++;
            return query(sql);
          },
        }),
        /不兼容/,
      );
      assert.equal(ddl, 0);
      assert.deepEqual(contentHashes(db), before);
    } finally {
      db.close();
    }
  }
});

test("lease loss immediately before the email ALTER prevents that SQL and preserves the old five-column account", async () => {
  const { db, query } = accountFixture();
  let permit = false,
    lost = false,
    contentChecks = 0,
    alters = 0;
  try {
    db.exec(accountSql()["0002"]);
    db.exec(accountSql()["0003"]);
    seedAccountRows(db);
    const before = contentHashes(db);
    await assert.rejects(
      migrateAccountSchema({
        assertLease: async () => {
          if (lost) throw new Error("synthetic lease lost before email ALTER");
          permit = true;
        },
        query: async (sql) => {
          assert.equal(
            permit,
            true,
            "every SQL requires a fresh lease assertion",
          );
          permit = false;
          if (sql.startsWith("ALTER ")) alters++;
          const result = await query(sql);
          if (
            sql === "PRAGMA table_info(account_task_content)" &&
            ++contentChecks === 2
          )
            lost = true;
          return result;
        },
      }),
      /lease lost before email ALTER/,
    );
    assert.equal(alters, 0);
    assert.equal(db.prepare("PRAGMA table_info(auth_users)").all().length, 5);
    assert.deepEqual(contentHashes(db), before);
  } finally {
    db.close();
  }
});

test("email ALTER errors stop deployment; applied ALTER acknowledgment or lease loss can recover without a duplicate ALTER", async () => {
  for (const fault of [
    "throw",
    "unsuccessful",
    "noop",
    "lost-ack",
    "lease-after",
  ]) {
    const { db, query } = accountFixture(),
      originalColumns = "id,username,password_hash,role,created_at";
    let applied = false,
      attempts = 0;
    try {
      db.exec(accountSql()["0002"]);
      db.exec(accountSql()["0003"]);
      seedAccountRows(db);
      const before = contentHashes(db);
      await assert.rejects(
        migrateAccountSchema({
          assertLease: async () => {
            if (applied && fault === "lease-after")
              throw new Error("synthetic lease lost after email ALTER");
          },
          query: async (sql) => {
            if (sql.startsWith("ALTER ")) {
              attempts++;
              if (fault === "throw") throw new Error("synthetic ALTER failed");
              if (fault === "unsuccessful")
                return { success: false, results: [] };
              if (fault === "noop") return { results: [] };
              const result = await query(sql);
              applied = true;
              if (fault === "lost-ack")
                throw new Error("synthetic ALTER acknowledgement lost");
              return result;
            }
            return query(sql);
          },
        }),
        fault === "throw" || fault === "lost-ack" || fault === "lease-after"
          ? /synthetic/
          : fault === "noop"
            ? /不兼容/
            : /回读失败/,
      );
      assert.equal(attempts, 1);
      assert.deepEqual(
        contentHashes(db, { auth_users: originalColumns }),
        before,
      );
      let retryAlters = 0;
      const retry = await migrateAccountSchema({
        assertLease: async () => {},
        query: async (sql) => {
          if (sql.startsWith("ALTER ")) retryAlters++;
          return query(sql);
        },
      });
      assert.equal(retryAlters, applied ? 0 : 1, fault);
      assert.deepEqual(
        retry.addedColumns,
        applied ? [] : ["auth_users.student_email"],
      );
      assert.deepEqual(
        contentHashes(db, { auth_users: originalColumns }),
        before,
      );
      assert.equal(
        db.prepare("SELECT student_email FROM auth_users").get().student_email,
        null,
      );
    } finally {
      db.close();
    }
  }
});

test("post-ALTER email metadata must confirm type, nullability and default before deployment can continue", async () => {
  for (const field of ["type", "notnull", "dflt_value"]) {
    const { db, query } = accountFixture(),
      originalColumns = "id,username,password_hash,role,created_at";
    let applied = false;
    try {
      db.exec(accountSql()["0002"]);
      db.exec(accountSql()["0003"]);
      seedAccountRows(db);
      const before = contentHashes(db);
      await assert.rejects(
        migrateAccountSchema({
          assertLease: async () => {},
          query: async (sql) => {
            const result = await query(sql);
            if (sql.startsWith("ALTER ")) applied = true;
            if (applied && sql === "PRAGMA table_info(auth_users)")
              return {
                results: result.results.map((column) =>
                  column.name === "student_email"
                    ? {
                        ...column,
                        [field]:
                          field === "type"
                            ? "INTEGER"
                            : field === "notnull"
                              ? 1
                              : "'synthetic-default'",
                      }
                    : column,
                ),
              };
            return result;
          },
        }),
        /不兼容/,
      );
      assert.equal(applied, true, "failure must happen after the actual ALTER");
      assert.deepEqual(
        contentHashes(db, { auth_users: originalColumns }),
        before,
      );
      assert.equal(
        db.prepare("SELECT student_email FROM auth_users").get().student_email,
        null,
      );
      const recovered = await migrateAccountSchema({
        query,
        assertLease: async () => {},
      });
      assert.deepEqual(recovered.addedColumns, []);
      assert.deepEqual(
        contentHashes(db, { auth_users: originalColumns }),
        before,
      );
    } finally {
      db.close();
    }
  }
});

test("any account migration hash change is rejected before any lease or database call", async () => {
  for (const id of ["0002", "0003", "0004"]) {
    const sql = accountSql();
    sql[id] += "\n-- synthetic unreviewed change";
    let calls = 0;
    await assert.rejects(
      migrateAccountSchema({
        sql,
        query: async () => {
          calls++;
        },
        assertLease: async () => {
          calls++;
        },
      }),
      /评审/,
    );
    assert.equal(calls, 0);
  }
});

test("account migration validates role checks, session ownership, case-insensitive uniqueness, JSON constraints and foreign keys in real SQLite", async () => {
  const { db, query } = accountFixture();
  try {
    await migrateAccountSchema({ query, assertLease: async () => {} });
    seedAccountRows(db);
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES('admin-user','another','hash','admin',1)",
        ),
      /CHECK/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES('duplicate','SYNTHETIC_USER','hash','user',1)",
        ),
      /UNIQUE/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_sessions VALUES('bad-user',NULL,'user',1,2,3)",
        ),
      /CHECK/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_sessions VALUES('bad-admin','synthetic-user','admin',1,2,3)",
        ),
      /CHECK/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_sessions VALUES('missing-owner','missing-user','user',1,2,3)",
        ),
      /FOREIGN KEY/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO user_workbench_snapshots VALUES('missing-user','{}')",
        ),
      /FOREIGN KEY/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO user_files VALUES('missing-user','file.md','','text/plain')",
        ),
      /FOREIGN KEY/,
    );
    assert.throws(
      () => db.exec("UPDATE user_workbench_snapshots SET payload='not-json'"),
      /CHECK/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO account_task_content VALUES('legacy:admin','invalid','read',NULL,'not-json')",
        ),
      /CHECK/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO account_task_content VALUES('legacy:admin','same-task','read',NULL,'{}')",
        ),
      /UNIQUE/,
    );
    assert.equal(db.prepare("SELECT count(*) n FROM auth_sessions").get().n, 3);
  } finally {
    db.close();
  }
});

test("incompatible account columns or omitted CHECK, UNIQUE, FK and JSON constraints stop before account DDL and retain existing rows", async () => {
  const variants = [
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',created_at INTEGER NOT NULL)",
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user' CHECK(role='user'),created_at INTEGER NOT NULL)",
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user' CHECK(role='user'),created_at INTEGER NOT NULL)",
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user' CHECK(role='user'),created_at TEXT NOT NULL)",
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE COLLATE NOCASE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user' CHECK(role='IF NOT EXISTS user'),created_at INTEGER NOT NULL)",
    "CREATE TABLE auth_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES auth_users(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('user','admin','preview')),created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)",
    "CREATE TABLE user_files(user_id TEXT NOT NULL,path TEXT NOT NULL,content_base64 TEXT NOT NULL,content_type TEXT NOT NULL,PRIMARY KEY(user_id,path))",
    "CREATE TABLE account_task_content(owner_id TEXT NOT NULL,task_key TEXT NOT NULL,read_at TEXT NOT NULL,edited_at TEXT,payload TEXT NOT NULL,PRIMARY KEY(owner_id,task_key))",
    "CREATE TABLE account_task_content(owner_id TEXT NOT NULL,task_key TEXT NOT NULL,read_at TEXT NOT NULL,edited_at TEXT,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(owner_id))",
  ];
  for (const ddl of variants) {
    const { db, query } = accountFixture();
    let accountDdl = 0;
    try {
      db.exec(ddl);
      if (ddl.startsWith("CREATE TABLE auth_users("))
        db.prepare("INSERT INTO auth_users VALUES(?,?,?,?,?)").run(
          "synthetic-retained",
          "synthetic_retained",
          "synthetic-hash",
          ddl.includes("IF NOT EXISTS user") ? "IF NOT EXISTS user" : "user",
          1,
        );
      const before = contentHashes(db);
      await assert.rejects(
        migrateAccountSchema({
          query: async (sql) => {
            if (/^(CREATE|ALTER)\b/.test(sql)) accountDdl++;
            return query(sql);
          },
          assertLease: async () => {},
        }),
        /不兼容/,
      );
      assert.equal(accountDdl, 0);
      assert.deepEqual(contentHashes(db), before);
    } finally {
      db.close();
    }
  }
});

test("incompatible named index and table-name view collisions stop without changing stored account or legacy rows", async () => {
  for (const collision of ["index", "view"]) {
    const { db, query } = accountFixture();
    let accountDdl = 0;
    try {
      if (collision === "index") {
        db.exec(accountSql()["0002"]);
        db.exec(
          "DROP INDEX auth_sessions_user;CREATE INDEX auth_sessions_user ON auth_sessions(expires_at,user_id)",
        );
      } else db.exec("CREATE VIEW auth_users AS SELECT 'synthetic' id");
      const before = contentHashes(db);
      await assert.rejects(
        migrateAccountSchema({
          query: async (sql) => {
            if (/^(CREATE|ALTER)\b/.test(sql)) accountDdl++;
            return query(sql);
          },
          assertLease: async () => {},
        }),
        /不兼容/,
      );
      assert.equal(accountDdl, 0);
      assert.deepEqual(contentHashes(db), before);
    } finally {
      db.close();
    }
  }
});

test("account migration asserts the shared lease before every SQL and stops a partial migration without touching original rows", async () => {
  const { db, query } = accountFixture();
  let permit = false,
    ddls = 0;
  try {
    const before = contentHashes(db);
    await assert.rejects(
      migrateAccountSchema({
        assertLease: async () => {
          if (ddls === 1) throw new Error("synthetic lease lost");
          permit = true;
        },
        query: async (sql) => {
          assert.equal(permit, true, "each SQL needs a fresh lease assertion");
          permit = false;
          const result = await query(sql);
          if (/^(CREATE|ALTER)\b/.test(sql)) ddls++;
          return result;
        },
      }),
      /lease lost/,
    );
    assert.equal(ddls, 1);
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM sqlite_master WHERE name='auth_users'")
        .get().n,
      1,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM sqlite_master WHERE name='auth_sessions'",
        )
        .get().n,
      0,
    );
    const after = contentHashes(db);
    for (const [name, hash] of Object.entries(before))
      assert.equal(after[name], hash, name);
    await migrateAccountSchema({ query, assertLease: async () => {} });
    const recovered = contentHashes(db);
    for (const [name, hash] of Object.entries(before))
      assert.equal(recovered[name], hash, name);
  } finally {
    db.close();
  }
});

test("missing readback metadata and reduced original row counts both stop account deployment", async () => {
  for (const fault of ["columns", "catalog", "counts"]) {
    const { db, query } = accountFixture();
    let migrated = false;
    try {
      await assert.rejects(
        migrateAccountSchema({
          assertLease: async () => {},
          query: async (sql) => {
            const result = await query(sql);
            if (
              sql.startsWith("CREATE TABLE IF NOT EXISTS account_task_content")
            )
              migrated = true;
            if (
              migrated &&
              fault === "columns" &&
              sql === "PRAGMA table_info(auth_users)"
            )
              return { results: result.results.slice(1) };
            if (
              migrated &&
              fault === "catalog" &&
              sql.startsWith("SELECT name,type,sql,tbl_name")
            )
              return {
                results: result.results.filter(
                  (row) => row.name !== "account_task_content",
                ),
              };
            if (
              migrated &&
              fault === "counts" &&
              sql === "SELECT count(*) n FROM workbench_snapshot"
            )
              return {
                results: [{ n: 0 }],
              };
            return result;
          },
        }),
        fault === "columns"
          ? /不兼容/
          : fault === "catalog"
            ? /缺少/
            : /数量减少：workbench_snapshot，停止部署并核对/,
      );
      assert.equal(
        db.prepare("SELECT count(*) n FROM workbench_snapshot").get().n,
        1,
      );
    } finally {
      db.close();
    }
  }
});

test("single-table account counts preserve every row on first execution and replay when a provider rejects compound SQL", async () => {
  const { db, query } = accountFixture();
  const before = contentHashes(db),
    counted = [],
    providerQuery = async (sql) => {
      if (/\bUNION\b/i.test(sql))
        throw new Error("Synthetic D1 HTTP 400: compound count unsupported");
      const count = sql.match(/^SELECT count\(\*\) n FROM ([a-z_]+)$/);
      if (count) counted.push(count[1]);
      return query(sql);
    };
  let assertions = 0,
    queries = 0;
  const migrate = () =>
    migrateAccountSchema({
      assertLease: async () => {
        assertions++;
      },
      query: async (sql) => {
        queries++;
        assert.equal(
          assertions,
          queries,
          "each SQL must have its own lease assertion",
        );
        return providerQuery(sql);
      },
    });
  try {
    const first = await migrate();
    assert.equal(first.createdTables.length, 8);
    assert.deepEqual(first.countsBefore, first.countsAfter);
    for (const name of Object.keys(before)) {
      assert.equal(first.countsBefore[name], 1, name);
      assert.equal(counted.filter((table) => table === name).length, 2, name);
    }
    seedAccountRows(db);
    const populated = contentHashes(db),
      replay = await migrate();
    assert.deepEqual(replay.createdTables, []);
    assert.deepEqual(replay.countsBefore, replay.countsAfter);
    assert.deepEqual(contentHashes(db), populated);
    for (const [name, hash] of Object.entries(before))
      assert.equal(contentHashes(db)[name], hash, name);
  } finally {
    db.close();
  }
});

test("lease loss during protected-table counts stops before the next read or account DDL", async () => {
  const { db, query } = accountFixture();
  const before = contentHashes(db),
    reads = [];
  let lost = false;
  try {
    await assert.rejects(
      migrateAccountSchema({
        assertLease: async () => {
          if (lost) throw new Error("synthetic lease lost between counts");
        },
        query: async (sql) => {
          reads.push(sql);
          const result = await query(sql);
          if (sql === "SELECT count(*) n FROM workbench_snapshot") lost = true;
          return result;
        },
      }),
      (error) => {
        assert.match(error.message, /cloud_sessions.*停止部署/);
        assert.match(error.cause?.message || "", /lease lost between counts/);
        return true;
      },
    );
    assert.equal(
      reads.includes("SELECT count(*) n FROM cloud_sessions"),
      false,
    );
    assert.equal(
      reads.some((sql) => /^(CREATE|ALTER)\b/.test(sql)),
      false,
    );
    assert.deepEqual(contentHashes(db), before);
  } finally {
    db.close();
  }
});

test("failed or invalid single-table counts stop account DDL and name the protected table without altering data", async () => {
  for (const fault of [
    "http",
    "unsuccessful",
    "missing",
    "duplicate",
    "string",
    "negative",
    "unsafe",
  ]) {
    const { db, query } = accountFixture();
    const before = contentHashes(db);
    let ddl = 0;
    try {
      await assert.rejects(
        migrateAccountSchema({
          assertLease: async () => {},
          query: async (sql) => {
            if (/^(CREATE|ALTER)\b/.test(sql)) ddl++;
            if (sql === "SELECT count(*) n FROM recall_followups") {
              if (fault === "http")
                throw new Error("Synthetic Cloudflare D1 HTTP 400");
              if (fault === "unsuccessful")
                return { success: false, results: [{ n: 1 }] };
              return {
                results:
                  fault === "missing"
                    ? []
                    : fault === "duplicate"
                      ? [{ n: 1 }, { n: 1 }]
                      : [
                          {
                            n:
                              fault === "string"
                                ? "1"
                                : fault === "negative"
                                  ? -1
                                  : Number.MAX_SAFE_INTEGER + 1,
                          },
                        ],
              };
            }
            return query(sql);
          },
        }),
        (error) => {
          assert.match(error.message, /recall_followups.*停止部署/);
          if (fault === "http")
            assert.match(error.cause?.message || "", /HTTP 400/);
          return true;
        },
      );
      assert.equal(ddl, 0, fault);
      assert.deepEqual(contentHashes(db), before, fault);
    } finally {
      db.close();
    }
  }
});

test("every migration has one migrator; the read-only account preview loads only 0001-0005", () => {
  const dir = new URL("../cloud/migrations/", import.meta.url),
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-.+\.sql$/.test(f)),
    read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8"),
    migrator = read("../scripts/migrate-cloud.mjs"),
    preview = read("../scripts/account-preview.mjs"),
    schema = read("../cloud/schema.sql");
  assert.ok(files.length >= 5);
  const reviewed = ORDERED_REVIEW_MIGRATIONS.map((m) =>
    m.path.split("/").at(-1),
  );
  const personal = reviewedPersonalTransform();
  const personalRunner = read("../scripts/personal-migration-ledger.mjs");
  const successorRunners = [
    ...reviewTaskSuccessorPlans().map((plan) => ({
      plan,
      script: "../scripts/review-task-migration-ledger.mjs",
      invocation: "reviewTaskSuccessorPlans()",
    })),
    {
      plan: emailVerificationSchemaPlan(),
      script: "../scripts/email-forward-migration.mjs",
      invocation: "emailVerificationSchemaPlan()",
    },
    {
      plan: invitationVerificationSchemaPlan(),
      script: "../scripts/invitation-forward-migration.mjs",
      invocation: "invitationVerificationSchemaPlan()",
    },
    {
      plan: tutorialCompletionSchemaPlan(),
      script: "../scripts/tutorial-completion-forward-migration.mjs",
      invocation: "tutorialCompletionSchemaPlan()",
    },
    {
      plan: registrationEmailSchemaPlan(),
      script: "../scripts/registration-email-forward-migration.mjs",
      invocation: "registrationEmailSchemaPlan()",
    },
    {
      plan: scopedSharedEmailSchemaPlan(),
      script: "../scripts/scoped-shared-email-forward-migration.mjs",
      invocation: "scopedSharedEmailSchemaPlan()",
    },
  ];
  for (const { plan, script, invocation } of successorRunners) {
    assert.ok(
      read(script).includes(invocation),
      `${script} must use its pinned plan`,
    );
    assert.equal(
      createHash("sha256")
        .update(read("../" + plan.path))
        .digest("hex"),
      plan.sha256,
    );
  }

  assert.ok(migrator.includes("reviewedMigrationSteps()"));
  assert.ok(
    personalRunner.includes("reviewedPersonalTransform(readReviewedSql)"),
  );
  assert.ok(
    !reviewed.includes(personal.path.split("/").at(-1)),
    "The exact non-additive successor has a separate runner",
  );
  for (const file of files) {
    if (Number(file.slice(0, 4)) >= 6) {
      // Additive migrations use the reviewed ledger; the exact 0013 successor
      // uses its own hash-pinned runner. Neither belongs to account preview.
      const owners =
        Number(reviewed.includes(file)) +
        Number(personal.path.split("/").at(-1) === file) +
        successorRunners.filter(
          ({ plan }) => plan.path.split("/").at(-1) === file,
        ).length;
      assert.equal(owners, 1, `${file} must have exactly one reviewed runner`);
      assert.ok(
        !preview.includes(file),
        `account-preview.mjs must not load ${file}`,
      );
      continue;
    }
    assert.ok(migrator.includes(file), `migrate-cloud.mjs must apply ${file}`);
    if (file.startsWith("0001-")) {
      // 0001 tables ship in schema.sql, which the preview loads first.
      for (const [, table] of read("../cloud/migrations/" + file).matchAll(
        /CREATE TABLE IF NOT EXISTS (\w+)/g,
      ))
        assert.ok(
          schema.includes("CREATE TABLE IF NOT EXISTS " + table + " "),
          `schema.sql must contain ${table} from ${file}`,
        );
    } else
      assert.ok(
        preview.includes(file),
        `account-preview.mjs must load ${file}`,
      );
  }
});
