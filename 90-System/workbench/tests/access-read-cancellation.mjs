// Real bundled identity code and local SQLite; no network or production data.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-access-abort-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/access/identity.ts"; export * from "./cloud/accounts.ts"; export * from "./cloud/access/account-lifecycle.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "access.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "access.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const USER = "11111111-1111-4111-8111-111111111111";

async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0002-isolated-account-preview.sql",
    "0006-stage2-identity-audit.sql",
  ])
    sql.exec(fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"));
  sql.exec(
    fs
      .readFileSync(
        path.join(app, "cloud/migrations/0010-owner-material-lifecycle.sql"),
        "utf8",
      )
      .match(/CREATE TABLE account_lifecycle \([\s\S]*?\);/)[0],
  );
  const now = Date.now();
  const token = "v2." + "1".repeat(64);
  sql
    .prepare("INSERT INTO auth_users VALUES(?,?,'synthetic','user',?)")
    .run(USER, "student_a", now);
  sql
    .prepare("INSERT INTO account_profiles VALUES(?,?)")
    .run(USER, "Student_A");
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(await api.tokenHash(token), USER, now, now, now + 600000);
  const reads = [];
  let writes = 0;
  let gate;
  const DB = {
    prepare(query) {
      const statement = sql.prepare(query);
      let values = [];
      const prepared = {
        bind(...input) {
          values = input;
          return prepared;
        },
        async first() {
          reads.push(query);
          if (gate && reads.length === gate.index) {
            gate.enter();
            await gate.pending;
          }
          return statement.get(...values) ?? null;
        },
        async run() {
          writes++;
          return {
            success: true,
            meta: { changes: Number(statement.run(...values).changes) },
          };
        },
      };
      return prepared;
    },
  };
  api.bindAccountLifecycle(DB, []);
  api.configureNativeAccountPolicy(DB);
  const port = api.createIdentityPort({
    DB,
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
  });
  const principal = await port.resolve(
    new Request("https://synthetic.invalid/api/local/v2/me", {
      headers: { Cookie: "__Host-workbench=" + token },
    }),
  );
  assert.equal(principal.accountId, USER);
  reads.length = 0;
  return {
    sql,
    port,
    principal,
    reads,
    writes: () => writes,
    pause(index) {
      let enter, release;
      const entered = new Promise((resolve) => (enter = resolve));
      const pending = new Promise((resolve) => (release = resolve));
      gate = { index, enter, pending };
      return { entered, release };
    },
  };
}
const unavailable = (error) =>
  error.code === "UNAVAILABLE" && error.status === 503;
// The session, both lifecycle checks, profile and grants now share one SQL
// operation. Abort it in flight and prove no follow-up query is issued.
test("aborting the joined session, lifecycle, profile and authority lookup stops identity I/O", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const gate = f.pause(1);
  const pending = f.port.revalidate(
    f.principal,
    "own:learning:grade",
    controller.signal,
  );
  await Promise.race([
    gate.entered,
    pending.then(() => assert.fail("missing identity read")),
  ]);
  controller.abort();
  gate.release();
  await assert.rejects(pending, unavailable);
  assert.equal(f.reads.length, 1);
  for (const source of [
    "auth_sessions",
    "account_lifecycle",
    "account_profiles",
    "account_capability_grants",
  ])
    assert.ok(f.reads[0].includes(source), source);
  assert.equal(f.writes(), 0);
});
test("transaction guard propagates abort through its final lifecycle read", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const gate = f.pause(2);
  const pending = f.port.transactionChecks(f.principal, controller.signal);
  await Promise.race([
    gate.entered,
    pending.then(() =>
      assert.fail(
        "Transaction checks finished before the expected lifecycle gate",
      ),
    ),
  ]);
  controller.abort();
  gate.release();
  await assert.rejects(pending, unavailable);
  assert.equal(f.reads.length, 2);
  assert.match(f.reads[1], /account_lifecycle/);
  assert.equal(f.writes(), 0);
});
test("already aborted reads execute no DB I/O", async (t) => {
  const f = await fixture(t);
  const signal = AbortSignal.abort();
  await assert.rejects(
    f.port.revalidate(f.principal, undefined, signal),
    unavailable,
  );
  await assert.rejects(
    f.port.transactionChecks(f.principal, signal),
    unavailable,
  );
  assert.equal(f.reads.length, 0);
  assert.equal(f.writes(), 0);
});
test("default and live-signal identities retain the same authority with zero writes", async (t) => {
  const f = await fixture(t);
  const current = await f.port.revalidate(f.principal, "own:learning:grade");
  const withSignal = await f.port.revalidate(
    f.principal,
    "own:learning:grade",
    new AbortController().signal,
  );
  assert.deepEqual(withSignal, current);
  assert.equal(f.reads.length, 2);
  assert.equal(
    f.reads.filter((sql) => sql.includes("LEFT JOIN account_profiles")).length,
    2,
  );
  assert.ok(f.reads.every((sql) => !sql.startsWith("SELECT display_username")));
  assert.equal(f.writes(), 0);
});
test("live cancellation support still rejects revoked sessions and deactivated accounts", async (t) => {
  const f = await fixture(t);
  const signal = new AbortController().signal;
  f.sql
    .prepare("INSERT INTO account_lifecycle VALUES(?,'deactivated',?,?)")
    .run(
      USER,
      "22222222-2222-4222-8222-222222222222",
      new Date().toISOString(),
    );
  await assert.rejects(
    f.port.revalidate(f.principal, "own:learning:grade", signal),
    (error) => error.code === "AUTH_REQUIRED" && error.status === 401,
  );
  f.sql.prepare("DELETE FROM account_lifecycle").run();
  f.sql.prepare("DELETE FROM auth_sessions").run();
  await assert.rejects(
    f.port.revalidate(f.principal, "own:learning:grade", signal),
    (error) => error.code === "AUTH_REQUIRED" && error.status === 401,
  );
  assert.equal(f.writes(), 0);
});
