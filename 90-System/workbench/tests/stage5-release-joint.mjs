// Actual loopback HTTP/D1 and independently restored D1 backup bytes. Synthetic
// credentials/accounts/transports only; no production data or external model.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage5Fixture,
  prepareVerifiedRollback,
  ALICE,
  BOB,
} from "./fixtures/stage5-runtime-fixture.mjs";

const contractVersion = "unnc-stage2-v1";
const uuid = () => crypto.randomUUID();
const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
async function json(response, expected = 200) {
  const body = await response.text();
  assert.equal(response.status, expected, body);
  return JSON.parse(body);
}
function privateHeaders(response) {
  assert.match(response.headers.get("Cache-Control"), /private/);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.match(response.headers.get("Vary"), /Cookie/i);
}
async function rejects(promise, code, status) {
  await assert.rejects(
    promise,
    (error) => error.code === code && error.status === status,
  );
}
async function count(f, table, where = "", values = []) {
  return (
    await f.DB.prepare("SELECT COUNT(*) n FROM " + quote(table) + " " + where)
      .bind(...values)
      .first()
  ).n;
}
async function databaseDigest(f, names) {
  const schema = (
    await f.DB.prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA','_cf_KV') ORDER BY type,name",
    ).all()
  ).results;
  const tables =
    names ??
    schema.filter((row) => row.type === "table").map((row) => row.name);
  const payload = [];
  for (const name of tables) {
    const rows = (await f.DB.prepare("SELECT * FROM " + quote(name)).all())
      .results;
    payload.push({ name, rows: rows.map((row) => JSON.stringify(row)).sort() });
  }
  // Raw credentials, private rows and backup bytes never enter assertion text.
  return f.api.requestHash({ schema, payload });
}
async function effects(f) {
  return {
    database: await databaseDigest(f),
    jobs: await f.api.requestHash(f.jobs),
    objects: await f.api.requestHash(
      await Promise.all(
        [...f.objects]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(async ([key, bytes]) => [key, await f.api.bytesHash(bytes)]),
      ),
    ),
    sends: f.sendCount,
  };
}
async function setupRollback(t, options) {
  const f = await stage5Fixture(t, { runtime: "D1", ...options });
  await prepareVerifiedRollback(f, t);
  return f;
}
async function ownerIsRevoked(f) {
  await rejects(
    f.identity.revalidateLegacyOwner(f.ownerPrincipal),
    "FORBIDDEN",
    403,
  );
  const current = await f.identity.resolve(
    await f.request(f.ownerCookie, "/me"),
  );
  assert.equal(current.kind, "legacy_admin");
  assert.equal(current.role, "legacy_admin");
  assert.equal(current.capabilities.includes("platform:admins:assign"), false);
  assert.equal(await count(f, "legacy_owner_sessions"), 0);
}
async function phase2NotCommitted(f) {
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal(await count(f, "platform_legacy_owner"), 1);
  assert.equal(await count(f, "legacy_owner_sessions"), 0);
  assert.equal(
    await count(f, "legacy_owner_operations", "WHERE route='owner_rollback'"),
    0,
  );
  assert.equal((await f.executor.inspect(f.manifest)).restored, null);
}

test("D1: closed HTTP forms and legacy body/write routes mint no nonce, session or private body; native identity remains readable without touch", async (t) => {
  const f = await stage5Fixture(t, { runtime: "D1" });
  const native = await f.login("PROVESTX", f.passwords.alice);
  assert.equal(native.response.status, 303);
  const nativeCookie = native.rawCookie;
  await f.close();
  const before = await effects(f);
  for (const route of ["/auth/login", "/auth/register", "/auth/reset"]) {
    const page = await f.api.cloudRequest(new Request(f.origin + route), f.env);
    assert.equal(page.status, 503);
    privateHeaders(page);
    assert.equal(page.headers.get("Set-Cookie"), null);
    assert.doesNotMatch(await page.text(), /csrfToken|<form|nonce=/i);
    const posted = await f.api.cloudRequest(
      new Request(f.origin + route, {
        method: "POST",
        headers: {
          Origin: f.origin,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          username: "provestx",
          password: f.passwords.alice,
          csrfToken: "blocked-synthetic-form",
        }),
      }),
      f.env,
    );
    assert.equal(posted.status, 503);
    assert.equal(posted.headers.get("Set-Cookie"), null);
  }
  for (const route of ["/api/local/data", "/api/local/tasks/data"]) {
    const response = await f.call(f.ownerCookie, route);
    assert.equal(response.status, 503);
    privateHeaders(response);
    const body = await response.text();
    assert.doesNotMatch(
      body,
      /SYNTHETIC_LEGACY_UNCHANGED|password_hash|tasks|courses/,
    );
  }
  for (const route of [
    "/api/local/tasks",
    "/intake/confirm",
    "/auth/password-reset",
    "/auth/logout",
  ]) {
    const response = await f.call(nativeCookie, route, {
      method: "POST",
      input: { contractVersion, operationId: uuid() },
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Set-Cookie"), null);
  }
  const authResponse = await f.call(nativeCookie, "/auth/me");
  privateHeaders(authResponse);
  assert.equal(authResponse.headers.get("Set-Cookie"), null);
  const auth = await json(authResponse);
  assert.equal(auth.account.id, ALICE);
  assert.equal(auth.account.usernameDisplay, "Provestx");
  const meResponse = await f.call(nativeCookie, "/me");
  privateHeaders(meResponse);
  const me = await json(meResponse);
  assert.equal(me.accountId, ALICE);
  assert.equal(me.username, "Provestx");
  assert.deepEqual(await effects(f), before);
});

test("D1: an already prepared HTTP confirmation crosses close/reopen and its original epoch aborts the actual final SQL batch", async (t) => {
  let f;
  let arm = false;
  let intercepted = false;
  let sqlFailure;
  f = await stage5Fixture(t, {
    runtime: "D1",
    beforeMaintenanceBind(instance) {
      const rawBatch = instance.DB.batch;
      instance.DB.batch = async (statements) => {
        const staleCommit = arm;
        if (staleCommit) {
          arm = false;
          intercepted = true;
          await f.close();
          await f.open();
        }
        try {
          return await rawBatch(statements);
        } catch (error) {
          if (staleCommit) sqlFailure = String(error);
          throw error;
        }
      };
    },
  });
  const first = await f.upload();
  await json(
    await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(first),
    }),
  );
  const pending = await f.upload();
  assert.equal(pending.state, "awaiting_confirmation");
  const input = f.confirmation(pending);
  const protectedTables = [
    "material_intakes",
    "material_upload_receipts",
    "material_intake_artifacts",
    "material_intake_operations",
    "account_task_content",
    "material_task_links",
    "account_access_operations",
    "material_versions",
    "material_initial_questions",
    "material_question_proofs",
    "material_contributors",
    "workbench_snapshot",
    "user_workbench_snapshots",
  ];
  const before = await databaseDigest(f, protectedTables);
  const initialEpoch = await f.api.maintenanceSnapshot(f.DB);
  const preparedBatch = f.DB.batch;
  f.DB.batch = (statements) => {
    f.DB.batch = preparedBatch;
    arm = true;
    return preparedBatch(statements);
  };
  const failure = await json(
    await f.call(ALICE, "/intake/confirm", { method: "POST", input }),
    503,
  );
  assert.equal(failure.error.code, "UNAVAILABLE");
  assert.equal(intercepted, true);
  assert.match(
    sqlFailure,
    /malformed JSON|release-maintenance-checkpoint-rejected/i,
  );
  const finalEpoch = await f.api.maintenanceSnapshot(f.DB);
  assert.equal(finalEpoch.state, "open");
  assert.notEqual(finalEpoch.revision, initialEpoch.revision);
  assert.equal(await databaseDigest(f, protectedTables), before);
  const intake = await f.DB.prepare(
    "SELECT state,revision FROM material_intakes WHERE intake_id=?",
  )
    .bind(pending.intakeId)
    .first();
  assert.equal(intake.state, "awaiting_confirmation");
  assert.equal(intake.revision, pending.revision);
  assert.equal(
    await count(
      f,
      "material_intake_operations",
      "WHERE actor_id=? AND operation_id=?",
      [ALICE, input.operationId],
    ),
    0,
  );
  assert.equal(
    await count(
      f,
      "material_upload_receipts",
      "WHERE receipt_id=? AND version_id IS NOT NULL",
      [pending.receipt.receiptId],
    ),
    0,
  );
  assert.equal((await json(await f.call(ALICE, "/me"))).accountId, ALICE);
});

test("D1: closed process and write reconciliation cannot send, enqueue or change storage; dry reconciliation is exactly read only", async (t) => {
  const f = await stage5Fixture(t, { runtime: "D1" });
  await f.stage();
  assert.equal(f.jobs.length, 1);
  const queued = { ...f.jobs[0] };
  await f.close();
  const before = await effects(f);
  await rejects(f.instance.process(queued), "MAINTENANCE_CLOSED", 503);
  await rejects(f.instance.reconcile(false), "MAINTENANCE_CLOSED", 503);
  await f.instance.reconcile(true);
  assert.deepEqual(await effects(f), before);
  assert.equal(f.jobs.length, 1);
  assert.equal(f.sendCount, 0);
  assert.equal(await count(f, "material_versions"), 0);
  assert.equal(
    await count(f, "material_intake_artifacts", "WHERE state='formal'"),
    0,
  );
});

test("D1: full real backup proof supports a mutation-free rollback dry run and exact closed/digest prechecks reject drift", async (t) => {
  const f = await setupRollback(t);
  const artifact = JSON.parse(new TextDecoder().decode(f.backupBytes));
  assert.equal(artifact.format, "unnc-synthetic-db-backup-v1");
  assert.equal(artifact.scope, "synthetic_full");
  assert.equal(
    await f.api.bytesHash(f.backupBytes),
    f.manifest.verifiedBackupDigest,
  );
  const tableNames = artifact.schema
    .filter((row) => row.type === "table")
    .map((row) => row.name)
    .sort();
  assert.deepEqual(artifact.tables.map((row) => row.name).sort(), tableNames);
  assert.ok(tableNames.includes("auth_sessions"));
  assert.ok(tableNames.includes("user_workbench_snapshots"));
  for (const key of [
    "schemaHash",
    "metadataHash",
    "coverageHash",
    "rehearsalHash",
  ])
    assert.match(f.backupSummary[key], /^[a-f0-9]{64}$/);
  const before = await effects(f);
  const dry = await f.executor.dryRun(f.manifest);
  assert.equal(dry.mode, "dry_run");
  assert.equal(dry.ready, true);
  assert.equal(dry.nextPhase, "revoke");
  await rejects(
    f.backupPreflight.checks({
      manifestHash: f.manifest.maintenance.manifestHash,
      backupDigest: "0".repeat(64),
    }),
    "FORBIDDEN",
    403,
  );
  await rejects(
    f.backupPreflight.checks({
      manifestHash: "0".repeat(64),
      backupDigest: f.manifest.verifiedBackupDigest,
    }),
    "FORBIDDEN",
    403,
  );
  assert.deepEqual(await effects(f), before);
  await f.open();
  const openBefore = await effects(f);
  await rejects(f.executor.dryRun(f.manifest), "MAINTENANCE_CLOSED", 503);
  assert.deepEqual(await effects(f), openBefore);
});

test("D1: committed first phase removes real owner authority, retired enrollment is SQL-blocked and immutable proof cannot be rewritten or spoofed", async (t) => {
  const f = await setupRollback(t);
  const nativeSessions = await databaseDigest(f, [
    "auth_sessions",
    "auth_users",
    "workbench_snapshot",
    "user_workbench_snapshots",
    "account_capability_grants",
    "account_grant_state",
  ]);
  const enrollment = await f.DB.prepare(
    "SELECT * FROM legacy_owner_sessions",
  ).first();
  assert.ok(f.ownerPrincipal.capabilities.includes("platform:admins:assign"));
  const receipt = await f.executor.revoke(f.manifest);
  assert.equal(receipt.ownerAuthorized, false);
  assert.equal(receipt.remainingEnrollments, 0);
  assert.equal(receipt.namesRestored, false);
  await ownerIsRevoked(f);
  assert.equal(
    await databaseDigest(f, [
      "auth_sessions",
      "auth_users",
      "workbench_snapshot",
      "user_workbench_snapshots",
      "account_capability_grants",
      "account_grant_state",
    ]),
    nativeSessions,
  );
  const phaseBefore = await effects(f);
  await assert.rejects(
    f.offlineBatch([
      f.DB.prepare("INSERT INTO legacy_owner_sessions VALUES(?,?,?)").bind(
        enrollment.token_hash,
        enrollment.binding_revision,
        enrollment.created_at,
      ),
    ]),
    /legacy-owner-binding-is-retired/,
  );
  await assert.rejects(
    f.offlineBatch([
      f.DB.prepare(
        "DELETE FROM legacy_owner_operations WHERE route='owner_rollback_revoke'",
      ),
    ]),
    /legacy-owner-history-is-immutable/,
  );
  await assert.rejects(
    f.offlineBatch([f.DB.prepare("DELETE FROM release_backup_evidence")]),
    /release-evidence-is-immutable/,
  );
  assert.throws(
    () => f.api.createOwnerRollbackExecutor(f.DB, { ...f.Bauthority }),
    (error) => error.code === "FORBIDDEN" && error.status === 403,
  );
  const foreign = await stage5Fixture(t, { runtime: "D1" });
  assert.throws(
    () => f.api.createOwnerRollbackExecutor(foreign.DB, f.Bauthority),
    (error) => error.code === "FORBIDDEN" && error.status === 403,
  );
  assert.throws(
    () =>
      f.api.bindOwnerRollbackAuthority(f.DB, {
        mode: "isolated-development",
        syntheticAccountIds: [ALICE, BOB],
        maintenanceAuthority: f.Aauthority,
        preflight: { checks: async () => [{ sql: "SELECT 1", bindings: [] }] },
      }),
    (error) => error.code === "FORBIDDEN" && error.status === 403,
  );
  assert.deepEqual(await effects(f), phaseBefore);
});

test("D1: interrupted second phase keeps closed fence and native/private data, same manifest retry finishes and safely reopens without restoring enrollment", async (t) => {
  const f = await setupRollback(t);
  const phase1 = await f.executor.revoke(f.manifest);
  const phaseBefore = await effects(f);
  f.injectOfflineFailureOnce();
  await rejects(f.executor.restore(f.manifest), "UNAVAILABLE", 503);
  await phase2NotCommitted(f);
  await ownerIsRevoked(f);
  assert.deepEqual(await effects(f), phaseBefore);
  await rejects(f.open(), "FORBIDDEN", 403);
  assert.deepEqual(await effects(f), phaseBefore);
  const phase2 = await f.executor.restore(f.manifest);
  assert.equal(phase2.namesRestored, true);
  assert.equal(phase2.remainingEnrollments, 0);
  assert.deepEqual(await f.executor.revoke(f.manifest), phase1);
  assert.deepEqual(await f.executor.restore(f.manifest), phase2);
  assert.equal((await f.executor.inspect(f.manifest)).nextPhase, "complete");
  assert.equal(await count(f, "platform_legacy_owner"), 0);
  await ownerIsRevoked(f);
  const former = await f.DB.prepare(
    "SELECT u.username,p.display_username FROM auth_users u JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
  )
    .bind(ALICE)
    .first();
  assert.equal(former.username, f.manifest.before.formerLogin);
  assert.equal(former.display_username, f.manifest.before.formerDisplay);
  await f.open();
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "open");
  assert.equal((await json(await f.call(ALICE, "/auth/me"))).account.id, ALICE);
  assert.equal((await json(await f.call(BOB, "/me"))).accountId, BOB);
  const oldOwner = await f.call(
    f.ownerCookie,
    "/admins/target?username=destinyrr",
  );
  const failure = await json(oldOwner, 403);
  assert.equal(failure.error.code, "FORBIDDEN");
  assert.equal(await count(f, "legacy_owner_sessions"), 0);
  assert.equal(f.sendCount, 0);
});

test("D1: phase2 name collision fails atomically with no reenrollment, exact synthetic conflict removal permits the same closed manifest retry", async (t) => {
  const f = await setupRollback(t);
  await f.executor.revoke(f.manifest);
  await ownerIsRevoked(f);
  await f.offlineBatch([
    f.DB.prepare("UPDATE auth_users SET username=? WHERE id=?").bind(
      f.manifest.before.formerLogin,
      BOB,
    ),
  ]);
  const conflicted = await effects(f);
  await rejects(f.executor.restore(f.manifest), "UNAVAILABLE", 503);
  await phase2NotCommitted(f);
  // The deliberately inconsistent username/profile mapping must fail closed
  // before resolving an owner. It is a metadata failure, not a missing token.
  await rejects(
    f.identity.revalidateLegacyOwner(f.ownerPrincipal),
    "UNAVAILABLE",
    503,
  );
  await rejects(
    f.identity.resolve(await f.request(f.ownerCookie, "/me")),
    "UNAVAILABLE",
    503,
  );
  assert.equal(await count(f, "legacy_owner_sessions"), 0);
  assert.deepEqual(await effects(f), conflicted);
  await f.offlineBatch([
    f.DB.prepare("UPDATE auth_users SET username='destinyrr' WHERE id=?").bind(
      BOB,
    ),
  ]);
  await ownerIsRevoked(f);
  const receipt = await f.executor.restore(f.manifest);
  assert.equal(receipt.namesRestored, true);
  assert.equal(receipt.ownerAuthorized, false);
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal(await count(f, "legacy_owner_sessions"), 0);
  assert.equal(await count(f, "platform_legacy_owner"), 0);
  assert.deepEqual(await f.executor.restore(f.manifest), receipt);
});
