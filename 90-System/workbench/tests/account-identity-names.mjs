// Synthetic identities only. Real local SQLite constraints, no production I/O.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-identity-names-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./lib/access/identity-names.ts"; export * from "./lib/access/username.ts"; export {readAccountAuthority} from "./cloud/access/grants.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "names.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "names.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const FORMER = "11111111-1111-4111-8111-111111111111";
const DESTINY = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const bindings = { formerProvestAccountId: FORMER, destinyAccountId: DESTINY };
const policy = a.createIdentityNamePolicy(bindings);
const row = (accountId, usernameNormalized, usernameDisplay = null) => ({
  accountId,
  usernameNormalized,
  usernameDisplay,
});
function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const migration of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    "stage2-drafts/0006-stage2-identity-audit.sql",
  ])
    sql.exec(
      fs.readFileSync(path.join(app, "cloud/migrations", migration), "utf8"),
    );
  for (const [id, login, display] of [
    [FORMER, "provest", "ProVest"],
    [DESTINY, "destinyrr", "DestinyRR"],
  ]) {
    sql
      .prepare(
        "INSERT INTO auth_users VALUES(?,?,'synthetic-hash','user',123,NULL)",
      )
      .run(id, login);
    sql.prepare("INSERT INTO account_profiles VALUES(?,?)").run(id, display);
    sql
      .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
      .run(id, JSON.stringify({ marker: id }));
    sql
      .prepare(
        "INSERT INTO user_files VALUES(?,'synthetic.md','eA==','text/plain')",
      )
      .run(id);
    sql
      .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',123,123,456)")
      .run("synthetic-session-" + id, id);
  }
  const snapshot = () =>
    sql
      .prepare(
        "SELECT u.id accountId,u.username usernameNormalized,p.display_username usernameDisplay FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id ORDER BY u.id",
      )
      .all()
      .map((record) => ({ ...record }));
  const preserved = () => ({
    users: sql
      .prepare(
        "SELECT id,password_hash,role,created_at,student_email FROM auth_users ORDER BY id",
      )
      .all(),
    sessions: sql
      .prepare("SELECT * FROM auth_sessions ORDER BY token_hash")
      .all(),
    snapshots: sql
      .prepare("SELECT * FROM user_workbench_snapshots ORDER BY user_id")
      .all(),
    files: sql.prepare("SELECT * FROM user_files ORDER BY user_id,path").all(),
  });
  return { sql, snapshot, preserved };
}

// Test-only transaction prototype for the documented CAS protocol, not a
// production executor or proof of the separate durable-receipt integration.
function applyPrototype(sql, plan, afterLogin = () => {}) {
  sql.exec("BEGIN IMMEDIATE");
  try {
    for (const change of plan.changes) {
      const changed = sql
        .prepare(
          "UPDATE auth_users SET username=? WHERE id=? AND username=? COLLATE BINARY",
        )
        .run(
          change.after.usernameNormalized,
          change.accountId,
          change.before.usernameNormalized,
        );
      assert.equal(
        Number(changed.changes),
        1,
        "login CAS must affect exactly one row",
      );
      afterLogin();
      const profile = sql
        .prepare(
          "SELECT display_username FROM account_profiles WHERE user_id=?",
        )
        .get(change.accountId);
      assert.equal(
        profile?.display_username ?? null,
        change.before.usernameDisplay,
      );
      sql
        .prepare(
          "INSERT INTO account_profiles VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET display_username=excluded.display_username",
        )
        .run(change.accountId, change.after.usernameDisplay);
      assert.equal(
        sql
          .prepare(
            "SELECT display_username FROM account_profiles WHERE user_id=?",
          )
          .get(change.accountId).display_username,
        change.after.usernameDisplay,
      );
    }
    for (const change of plan.changes) {
      const final = sql
        .prepare(
          "SELECT u.username,p.display_username FROM auth_users u JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
        )
        .get(change.accountId);
      assert.equal(final?.username, change.after.usernameNormalized);
      assert.equal(final?.display_username, change.after.usernameDisplay);
    }
    assert.equal(
      sql.prepare("SELECT id FROM auth_users WHERE username='provest'").get(),
      undefined,
    );
    sql.exec("COMMIT");
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}

test("ASCII login case folding preserves unsupported Unicode instead of making aliases", () => {
  for (const [input, expected] of [
    ["ProVest", "provest"],
    ["\t DESTINYrr \r\n", "destinyrr"],
    ["ADMIN", "admin"],
    ["Mixed_12", "mixed_12"],
  ]) {
    assert.equal(a.normalizeUsername(input), expected);
    assert.equal(a.canonicalLoginUsername(input), expected);
  }
  for (const input of [
    "⁺destinyRR₊",
    "destinyRR₊",
    "⁺destinyRR",
    "ＰＲＯＶＥＳＴ",
    "Keeper",
    "\u00a0provest\u00a0",
    "provest\u200b",
    "İser",
    "p\u0301rovest",
    "pro-vest",
    "pro vest",
    "",
    "a".repeat(33),
  ])
    assert.equal(a.canonicalLoginUsername(input), null, input);
  assert.equal(a.normalizeUsername("Keeper"), "Keeper");
  assert.notEqual(a.normalizeUsername("Keeper"), "keeper");
});

test("ordinary registration remains exactly 5–15 ASCII letters, digits and underscores", () => {
  for (const value of ["12345", "_MiXeD", "a".repeat(15)])
    assert.deepEqual(
      policy.registrationNames(value),
      a.registrationUsername(value),
    );
  for (const value of [
    "four",
    "a".repeat(16),
    "⁺destinyRR₊",
    "汉字abc",
    "pro-vest",
    " DestinyRR",
    "admin",
    "ROOT",
    "preview",
  ])
    assert.throws(() => policy.registrationNames(value), /INVALID_USERNAME/);
  for (const value of ["provest", "ProVest", "PROVEST"])
    assert.throws(
      () => policy.registrationNames(value),
      /RESERVED_IDENTITY_LOGIN/,
    );
  assert.equal(
    policy.registrationNames("DestinyRR").usernameNormalized,
    "destinyrr",
  );
});

test("display exception requires the supplied exact stable ID and unchanged ASCII login", () => {
  for (const display of [null, "destinyrr", "DestinyRR", "DESTINYRR"])
    assert.equal(
      policy.resolve(row(DESTINY, "destinyrr", display)).usernameDisplay,
      "⁺destinyRR₊",
    );
  assert.equal(
    policy.resolve(row(OTHER, "destinyrr", "DestinyRR")).usernameDisplay,
    "DestinyRR",
  );
  assert.equal(
    policy.resolve(row(DESTINY, "different", "Different")).usernameDisplay,
    "Different",
  );
  for (const id of [DESTINY, OTHER])
    for (const display of [
      "⁺destinyRR₊",
      "⁺DESTINYRR₊",
      "destinyRR₊",
      "⁺destinyRR",
      "𝒹estinyrr",
    ])
      assert.throws(
        () => policy.resolve(row(id, "destinyrr", display)),
        /INVALID_USERNAME_PROFILE/,
      );
  assert.throws(
    () => policy.resolve(row(DESTINY, "DESTINYRR", "DestinyRR")),
    /INVALID_USERNAME_PROFILE/,
  );
});

test("bindings reject guessed/non-UUID IDs, duplicates, and caller mutation", () => {
  for (const input of [
    { ...bindings, destinyAccountId: "destinyrr" },
    { ...bindings, formerProvestAccountId: "legacy:admin" },
    { ...bindings, destinyAccountId: FORMER },
    { ...bindings, destinyAccountId: "" },
  ])
    assert.throws(
      () => a.createIdentityNamePolicy(input),
      /INVALID_IDENTITY_BINDING/,
    );
  const mutable = { ...bindings };
  const isolated = a.createIdentityNamePolicy(mutable);
  mutable.destinyAccountId = OTHER;
  assert.equal(
    isolated.resolve(row(DESTINY, "destinyrr")).usernameDisplay,
    "⁺destinyRR₊",
  );
  assert.equal(
    isolated.resolve(row(OTHER, "destinyrr")).usernameDisplay,
    "destinyrr",
  );
  assert.ok(Object.isFrozen(isolated));
});

test("plan frees provest by renaming the verified ordinary ID; destiny stays stored as ASCII", (t) => {
  const f = fixture(t),
    before = f.preserved(),
    original = f.snapshot();
  const plan = policy.plan(original);
  assert.equal(plan.status, "changes-required");
  assert.equal(plan.changes.length, 1);
  assert.deepEqual(plan.changes[0].after, row(FORMER, "provestx", "Provestx"));
  assert.deepEqual(plan.legacyAdmin, {
    accountId: "legacy:admin",
    usernameNormalized: "provest",
    usernameDisplay: "Provest",
  });
  assert.deepEqual(plan.destiny, row(DESTINY, "destinyrr", "⁺destinyRR₊"));
  assert.deepEqual(plan.reservedLoginNames, ["provest"]);
  applyPrototype(f.sql, plan);
  assert.equal(policy.plan(f.snapshot()).status, "already-applied");
  assert.equal(policy.plan(f.snapshot()).changes.length, 0);
  assert.deepEqual(f.preserved(), before);
  assert.equal(f.snapshot()[1].usernameDisplay, "DestinyRR");
  assert.deepEqual(original, [
    row(FORMER, "provest", "ProVest"),
    row(DESTINY, "destinyrr", "DestinyRR"),
  ]);
});

test("missing profiles retain the old fallback until the planned ordinary profile is saved", (t) => {
  const f = fixture(t);
  f.sql.prepare("DELETE FROM account_profiles").run();
  const plan = policy.plan(f.snapshot());
  assert.equal(plan.changes[0].before.usernameDisplay, null);
  applyPrototype(f.sql, plan);
  assert.equal(policy.resolve(f.snapshot()[0]).usernameDisplay, "Provestx");
  assert.equal(policy.resolve(f.snapshot()[1]).usernameDisplay, "⁺destinyRR₊");
});

test("unknown provest/provestx occupants and duplicate snapshots conflict without guessing IDs", () => {
  const base = [row(FORMER, "provest"), row(DESTINY, "destinyrr")];
  for (const rows of [
    [...base, row(OTHER, "provestx")],
    [
      row(FORMER, "provestx", "Provestx"),
      row(DESTINY, "destinyrr"),
      row(OTHER, "provest"),
    ],
  ])
    assert.throws(() => policy.plan(rows), /IDENTITY_LOGIN_CONFLICT/);
  for (const rows of [
    [...base, row(OTHER, "provest")],
    [...base, row(FORMER, "other_name")],
  ])
    assert.throws(() => policy.plan(rows), /IDENTITY_SNAPSHOT_CONFLICT/);
  assert.throws(() => policy.plan([base[1]]), /IDENTITY_NOT_FOUND/);
  assert.throws(
    () => policy.plan([row(FORMER, "renamed"), base[1]]),
    /IDENTITY_BINDING_CONFLICT/,
  );
  assert.throws(
    () => policy.plan([base[0], row(DESTINY, "renamed")]),
    /IDENTITY_BINDING_CONFLICT/,
  );
});

test("stale CAS and a later profile failure roll the synthetic rename back completely", (t) => {
  const f = fixture(t),
    plan = policy.plan(f.snapshot());
  f.sql
    .prepare("UPDATE auth_users SET username='different' WHERE id=?")
    .run(FORMER);
  const staleBefore = f.snapshot();
  assert.throws(() => applyPrototype(f.sql, plan), /login CAS/);
  assert.deepEqual(f.snapshot(), staleBefore);
  f.sql
    .prepare("UPDATE auth_users SET username='provest' WHERE id=?")
    .run(FORMER);
  const before = f.snapshot(),
    preserved = f.preserved();
  assert.throws(
    () =>
      applyPrototype(f.sql, plan, () => {
        throw new Error("synthetic failure after login CAS");
      }),
    /synthetic failure/,
  );
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.preserved(), preserved);
  f.sql.exec(
    "CREATE TRIGGER ignore_profile BEFORE UPDATE ON account_profiles BEGIN SELECT RAISE(IGNORE); END",
  );
  assert.throws(() => applyPrototype(f.sql, plan));
  assert.deepEqual(f.snapshot(), before);
});

test("racing target occupation trips the real NOCASE UNIQUE constraint and preserves both identities", (t) => {
  const f = fixture(t),
    plan = policy.plan(f.snapshot());
  f.sql
    .prepare(
      "INSERT INTO auth_users VALUES(?,'PROVESTX','synthetic-other-hash','user',123,NULL)",
    )
    .run(OTHER);
  const before = f.snapshot();
  assert.throws(
    () => applyPrototype(f.sql, plan),
    /UNIQUE constraint failed: auth_users.username/,
  );
  assert.deepEqual(f.snapshot(), before);
});

test("stale profiles and silent final-login alterations abort the whole prototype transaction", (t) => {
  const f = fixture(t),
    plan = policy.plan(f.snapshot());
  f.sql
    .prepare(
      "UPDATE account_profiles SET display_username='PROVEST' WHERE user_id=?",
    )
    .run(FORMER);
  const stale = f.snapshot();
  assert.throws(() => applyPrototype(f.sql, plan));
  assert.deepEqual(f.snapshot(), stale);
  f.sql
    .prepare(
      "UPDATE account_profiles SET display_username='ProVest' WHERE user_id=?",
    )
    .run(FORMER);
  const before = f.snapshot(),
    preserved = f.preserved();
  f.sql.exec(
    "CREATE TRIGGER alter_final_login AFTER UPDATE OF username ON auth_users WHEN NEW.username='provestx' BEGIN UPDATE auth_users SET username='different' WHERE id=NEW.id; END",
  );
  assert.throws(() => applyPrototype(f.sql, plan));
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.preserved(), preserved);
});

test("actual draft DDL rejects stored Unicode and Secret-to-UUID owner assignment", (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      f.sql
        .prepare(
          "UPDATE account_profiles SET display_username=? WHERE user_id=?",
        )
        .run("⁺destinyRR₊", DESTINY),
    /CHECK constraint failed/,
  );
  assert.throws(
    () =>
      f.sql
        .prepare(
          "INSERT INTO platform_owner VALUES(1,'legacy:admin','revision-1')",
        )
        .run(),
    /FOREIGN KEY constraint failed/,
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) n FROM platform_owner").get().n,
    0,
  );
  assert.equal(policy.resolve(f.snapshot()[1]).usernameDisplay, "⁺destinyRR₊");
});

test("names confer no owner authority; trusted singleton alone still selects the one UUID owner", async (t) => {
  const f = fixture(t),
    plan = policy.plan(f.snapshot());
  applyPrototype(f.sql, plan);
  const DB = {
    prepare(query) {
      const statement = f.sql.prepare(query);
      return {
        bind: (...values) => ({
          first: async () => statement.get(...values) ?? null,
        }),
      };
    },
  };
  for (const id of [FORMER, DESTINY]) {
    const authority = await a.readAccountAuthority(DB, id);
    assert.equal(authority.principal.role, "user");
    assert.equal(
      authority.principal.capabilities.includes("platform:admins:assign"),
      false,
    );
  }
  assert.equal(await a.readAccountAuthority(DB, "legacy:admin"), null);
  assert.equal(Object.hasOwn(plan.legacyAdmin, "role"), false);
  assert.equal(Object.hasOwn(plan.legacyAdmin, "capabilities"), false);
  // Synthetic demonstration of the existing native-UUID singleton only.
  f.sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,'synthetic-owner')")
    .run(DESTINY);
  assert.equal(
    (await a.readAccountAuthority(DB, DESTINY)).principal.role,
    "platform_owner",
  );
  assert.equal(
    (await a.readAccountAuthority(DB, FORMER)).principal.role,
    "user",
  );
  assert.throws(
    () =>
      f.sql
        .prepare("INSERT INTO platform_owner VALUES(1,?,'another-owner')")
        .run(FORMER),
    /UNIQUE constraint failed/,
  );
});

test("SQLite login lookup uses ASCII NOCASE and never strips or folds Unicode spellings", (t) => {
  const f = fixture(t);
  f.sql
    .prepare(
      "INSERT INTO auth_users VALUES(?,'keeper','synthetic-hash','user',123,NULL)",
    )
    .run(OTHER);
  const lookup = (input) =>
    f.sql
      .prepare("SELECT id FROM auth_users WHERE username=?")
      .get(a.normalizeUsername(input));
  assert.equal(lookup("PrOvEsT").id, FORMER);
  assert.equal(lookup("DESTINYRR").id, DESTINY);
  assert.equal(lookup("KEEPER").id, OTHER);
  for (const input of [
    "Keeper",
    "⁺destinyRR₊",
    "Ｐｒｏｖｅｓｔ",
    "\u00a0provest\u00a0",
  ])
    assert.equal(lookup(input), undefined, input);
});
