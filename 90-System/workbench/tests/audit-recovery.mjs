import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

test("isolated closed-database recovery retains evidence, task intent and archive versions", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-recovery-")),
    live = path.join(temp, "synthetic.sqlite"),
    backup = path.join(temp, "recovery.sqlite");
  let db;
  const tables = [
    "cloud_sessions",
    "cloud_reviews",
    "task_operations",
    "task_cache",
    "practice_archives",
  ];
  const rows = () =>
    Object.fromEntries(
      tables.map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()]),
    );
  try {
    db = new DatabaseSync(live);
    db.exec(
      fs.readFileSync(new URL("../cloud/schema.sql", import.meta.url), "utf8"),
    );
    db.exec(
      "INSERT INTO cloud_sessions VALUES('test-round','admin','t1','t2','awaiting-review','original synthetic answer');INSERT INTO cloud_reviews VALUES('test-round','graded','t1','t2','t3','synthetic-model','formal synthetic evidence',NULL);INSERT INTO task_cache VALUES('test-page','v1','t1','hash','cached synthetic task');INSERT INTO task_operations(op_id,entity_id,kind,base,patch,request_hash,status,created_at,updated_at) VALUES('test-op','test-page','update','{}','{\"completed\":true}','hash','pending','t1','t1');INSERT INTO practice_archives VALUES('test-round','t4',NULL,'archive-v2','archive-op');",
    );
    const expected = rows();
    db.close();
    db = null;
    fs.copyFileSync(live, backup);
    db = new DatabaseSync(live);
    db.exec(
      "UPDATE cloud_sessions SET payload='synthetic damaged copy';UPDATE practice_archives SET restored_at='t5',version='archive-v3';UPDATE task_operations SET status='failed';",
    );
    assert.notDeepEqual(rows(), expected);
    db.close();
    db = null;
    fs.copyFileSync(backup, live);
    db = new DatabaseSync(live);
    assert.deepEqual(rows(), expected);
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
  } finally {
    db?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
