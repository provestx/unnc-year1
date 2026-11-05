// Isolated experiment: synthetic receipts only. This is not an installed runtime.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

async function fixture(t, kind) {
  let db;
  if (kind === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    t.after(() => sql.close());
    db = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "slot-prototype" },
      d1Persist: false,
      outboundService: () => {
        throw Error("OUTBOUND_DISABLED");
      },
    });
    t.after(() => mf.dispose());
    db = await mf.getD1Database("DB");
  }
  await db
    .prepare(
      "CREATE TABLE slots(id INTEGER PRIMARY KEY, state TEXT NOT NULL, operation TEXT UNIQUE, token TEXT)",
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE captures(operation TEXT PRIMARY KEY, proof TEXT NOT NULL)",
    )
    .run();
  await db
    .prepare(
      "CREATE TABLE completions(operation TEXT PRIMARY KEY, token TEXT NOT NULL)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO slots VALUES(0,'free',NULL,NULL),(1,'free',NULL,NULL)",
    )
    .run();
  const claim = async (id, operation, token) => {
    const result = await db
      .prepare(
        "UPDATE slots SET state='reserved',operation=?,token=? WHERE id=? AND state='free' AND NOT EXISTS(SELECT 1 FROM slots WHERE operation=?)",
      )
      .bind(operation, token, id, operation)
      .run();
    return result.meta.changes === 1;
  };
  const unknown = async (id, operation, token) => {
    const result = await db
      .prepare(
        "UPDATE slots SET state='unknown' WHERE id=? AND operation=? AND token=? AND state='reserved'",
      )
      .bind(id, operation, token)
      .run();
    return result.meta.changes === 1;
  };
  const release = async (id, operation, token, proof) => {
    const result = await db
      .prepare(
        "UPDATE slots SET state='free',operation=NULL,token=NULL WHERE id=? AND operation=? AND token=? AND state IN ('reserved','unknown') AND EXISTS(SELECT 1 FROM captures WHERE operation=? AND proof=?) AND EXISTS(SELECT 1 FROM completions WHERE operation=? AND token=?)",
      )
      .bind(id, operation, token, operation, proof, operation, token)
      .run();
    return result.meta.changes === 1;
  };
  return { db, claim, unknown, release };
}

for (const kind of ["SQLite", "D1"]) {
  test(`${kind}: the same operation cannot claim both slots`, async (t) => {
    const f = await fixture(t, kind);
    const result = await Promise.all([
      f.claim(0, "same-operation", "first-token"),
      f.claim(1, "same-operation", "second-token"),
    ]);
    assert.deepEqual(result.slice().sort(), [false, true]);
  });
  test(`${kind}: unknown occupies one durable slot while another remains usable`, async (t) => {
    const f = await fixture(t, kind);
    const [first, competing] = await Promise.all([
      f.claim(0, "synthetic-a", "token-a"),
      f.claim(0, "synthetic-b", "token-b"),
    ]);
    assert.notEqual(first, competing, "one atomic claimant wins");
    const operation = first ? "synthetic-a" : "synthetic-b";
    const token = first ? "token-a" : "token-b";
    assert.equal(await f.unknown(0, operation, token), true);
    assert.equal(await f.claim(0, "synthetic-c", "token-c"), false);
    assert.equal(await f.claim(1, "synthetic-d", "token-d"), true);
    assert.equal(await f.release(0, operation, token, "missing"), false);
    await f.db
      .prepare("INSERT INTO captures VALUES(?,?)")
      .bind("synthetic-d", "proof-d")
      .run();
    assert.equal(
      await f.release(1, "synthetic-d", "wrong-token", "proof-d"),
      false,
    );
    assert.equal(
      await f.release(1, "synthetic-d", "token-d", "proof-d"),
      false,
      "a captured result alone does not prove its worker is finished",
    );
    await f.db
      .prepare("INSERT INTO completions VALUES(?,?)")
      .bind("synthetic-d", "token-d")
      .run();
    assert.equal(await f.release(1, "synthetic-d", "token-d", "proof-d"), true);
    assert.equal(await f.claim(1, "synthetic-e", "token-e"), true);
    assert.equal(await f.claim(0, "synthetic-f", "token-f"), false);
    const rows = await f.db
      .prepare("SELECT id,state,operation FROM slots ORDER BY id")
      .all();
    assert.deepEqual(
      rows.results.map((x) => [x.id, x.state, x.operation]),
      [
        [0, "unknown", operation],
        [1, "reserved", "synthetic-e"],
      ],
    );
  });
}
