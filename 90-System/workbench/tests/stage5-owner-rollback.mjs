// New offline executor group only. Every DB, credential, backup and account is
// synthetic; actual local D1/SQLite and an independent restore rehearsal.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stage5Fixture,
  prepareVerifiedRollback,
} from "./fixtures/stage5-runtime-fixture.mjs";

async function setup(t, options = {}) {
  const f = await stage5Fixture(t, options);
  await prepareVerifiedRollback(f, t);
  return f;
}
async function code(promise, expected) {
  await assert.rejects(promise, (error) => error.code === expected);
}
async function fullDigest(f) {
  const inventory = (
    await f.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all()
  ).results;
  const tables = inventory.filter(({ name }) => !name.startsWith("_cf_"));
  const verifiedTables = JSON.parse(new TextDecoder().decode(f.backupBytes))
    .tables.map(({ name }) => name)
    .sort();
  // Cloudflare's protected _cf_* tables are backend internals, not application
  // backup data. Keep exact coverage of every verified application table.
  assert.deepEqual(tables.map(({ name }) => name).sort(), verifiedTables);
  const data = [];
  for (const { name } of tables) {
    const quoted = '"' + name.replaceAll('"', '""') + '"';
    const rows = (await f.DB.prepare("SELECT * FROM " + quoted).all()).results;
    data.push({ name, rows: rows.map((r) => JSON.stringify(r)).sort() });
  }
  // Only the digest is asserted or printed, never artifact/private values.
  return f.api.requestHash(data);
}
async function securityDigest(f) {
  const values = [];
  for (const query of [
    "SELECT id,password_hash,role,created_at,student_email FROM auth_users ORDER BY id",
    "SELECT token_hash,user_id,role,created_at,expires_at FROM auth_sessions ORDER BY token_hash",
    "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
    "SELECT id,payload FROM workbench_snapshot ORDER BY id",
    "SELECT user_id,capability,revision,revoked_at FROM account_capability_grants ORDER BY user_id,capability",
    "SELECT user_id,revision FROM account_grant_state ORDER BY user_id",
  ])
    values.push((await f.DB.prepare(query).all()).results);
  return f.api.requestHash(values);
}
async function names(f) {
  const b = f.manifest.binding;
  return {
    former: await f.DB.prepare(
      "SELECT u.id,u.username,u.role,p.display_username,(SELECT COUNT(*) FROM account_profiles WHERE user_id=u.id) profile_count FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
    )
      .bind(b.formerProvestAccountId)
      .first(),
    destiny: await f.DB.prepare(
      "SELECT u.id,u.username,u.role,p.display_username,(SELECT COUNT(*) FROM account_profiles WHERE user_id=u.id) profile_count FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
    )
      .bind(b.destinyAccountId)
      .first(),
  };
}
async function maintenance(f) {
  return f.DB.prepare(
    "SELECT state,revision,manifest_hash,deployment_revision FROM release_maintenance WHERE singleton=1",
  ).first();
}
async function enrollments(f) {
  return (
    await f.DB.prepare(
      "SELECT COUNT(*) n FROM legacy_owner_sessions WHERE binding_revision=?",
    )
      .bind(f.manifest.binding.bindingRevision)
      .first()
  ).n;
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: genuine backup proof, zero-mutation dry run and two separately committed phases preserve native/private data`, async (t) => {
    const f = await setup(t, { runtime });
    assert.equal(
      await f.api.bytesHash(f.backupBytes),
      f.manifest.verifiedBackupDigest,
    );
    const beforeDry = await fullDigest(f);
    const dry = await f.executor.dryRun(f.manifest);
    assert.equal(dry.mode, "dry_run");
    assert.equal(dry.ready, true);
    assert.equal(dry.nextPhase, "revoke");
    assert.equal(await fullDigest(f), beforeDry);
    const protectedBefore = await securityDigest(f);
    const phase1 = await f.executor.revoke(f.manifest);
    assert.equal(phase1.phase, "revoke");
    assert.equal(phase1.namesRestored, false);
    assert.equal(phase1.ownerAuthorized, false);
    assert.equal(await enrollments(f), 0);
    assert.equal((await names(f)).former.username, "provestx");
    assert.equal((await maintenance(f)).state, "closed");
    assert.equal((await f.executor.inspect(f.manifest)).nextPhase, "restore");
    await assert.rejects(
      f.identity.revalidateLegacyOwner(f.ownerPrincipal),
      (error) => error.code === "FORBIDDEN" && error.status === 403,
    );
    // Revalidation observes enrollment0; fresh read has the original legacy
    // role. Closed-response status alone is not used as proof of revocation.
    const fresh = await f.identity.resolve(
      await f.request(f.ownerCookie, "/me"),
    );
    assert.equal(fresh.kind, "legacy_admin");
    assert.equal(fresh.role, "legacy_admin");
    assert.equal(fresh.capabilities.includes("platform:admins:assign"), false);
    assert.equal(await securityDigest(f), protectedBefore);
    const phase2 = await f.executor.restore(f.manifest);
    assert.equal(phase2.phase, "restore");
    assert.equal(phase2.namesRestored, true);
    const final = await names(f);
    assert.equal(final.former.username, f.manifest.before.formerLogin);
    assert.equal(
      final.former.display_username,
      f.manifest.before.formerDisplay,
    );
    assert.equal(
      final.former.profile_count,
      Number(f.manifest.before.formerProfileExists),
    );
    assert.equal(
      final.destiny.display_username,
      f.manifest.before.destinyDisplay,
    );
    assert.equal(
      final.destiny.profile_count,
      Number(f.manifest.before.destinyProfileExists),
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM platform_legacy_owner",
        ).first()
      ).n,
      0,
    );
    assert.equal(await enrollments(f), 0);
    assert.equal(await securityDigest(f), protectedBefore);
    assert.equal((await maintenance(f)).state, "closed");
    assert.equal((await f.executor.inspect(f.manifest)).nextPhase, "complete");
    assert.deepEqual(await f.executor.revoke(f.manifest), phase1);
    assert.deepEqual(await f.executor.restore(f.manifest), phase2);
  });
}

test("absent original F/D profiles are restored as physical absence using the verified activation before-state", async (t) => {
  const f = await setup(t, {
    runtime: "SQLite",
    formerProfileExists: false,
    destinyProfileExists: false,
  });
  assert.equal(f.manifest.before.formerProfileExists, false);
  assert.equal(f.manifest.before.destinyProfileExists, false);
  assert.equal((await names(f)).former.profile_count, 1);
  await f.executor.revoke(f.manifest);
  await f.executor.restore(f.manifest);
  const final = await names(f);
  assert.equal(final.former.profile_count, 0);
  assert.equal(final.former.display_username, null);
  assert.equal(final.destiny.profile_count, 0);
  assert.equal(final.destiny.display_username, null);
});

test("ignored phase2 profile write forced-ABORT rolls back names/binding, preserving already committed revocation and closed maintenance", async (t) => {
  const f = await stage5Fixture(t, { runtime: "SQLite" });
  // The real trigger is included in the verified schema and restore rehearsal,
  // so this exercises the final write assertion rather than a schema mismatch.
  await f.run(
    "CREATE TRIGGER synthetic_ignore_rollback_profile BEFORE UPDATE ON account_profiles BEGIN SELECT RAISE(IGNORE); END",
  );
  await prepareVerifiedRollback(f, t);
  const phase1 = await f.executor.revoke(f.manifest);
  await code(f.executor.restore(f.manifest), "UNAVAILABLE");
  assert.equal((await names(f)).former.username, "provestx");
  assert.equal((await names(f)).former.display_username, "Provestx");
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM platform_legacy_owner").first())
      .n,
    1,
  );
  assert.equal(await enrollments(f), 0);
  assert.equal((await maintenance(f)).state, "closed");
  const evidence = await f.executor.inspect(f.manifest);
  assert.deepEqual(evidence.revoked, phase1);
  assert.equal(evidence.restored, null);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_operations WHERE route='owner_rollback'",
      ).first()
    ).n,
    0,
  );
});

test("lost phase1 commit response recovers only exact evidence and does not repeat immutable INSERT", async (t) => {
  let arm = false;
  let losses = 0;
  const f = await setup(t, {
    runtime: "SQLite",
    async beforeMaintenanceBind(instance) {
      const batch = instance.DB.batch.bind(instance.DB);
      instance.DB.batch = async (statements) => {
        const result = await batch(statements);
        if (arm) {
          arm = false;
          losses++;
          throw Error("SYNTHETIC_RESPONSE_LOST_AFTER_COMMIT");
        }
        return result;
      };
    },
  });
  arm = true;
  const receipt = await f.executor.revoke(f.manifest);
  assert.equal(losses, 1);
  assert.equal(await enrollments(f), 0);
  assert.deepEqual(await f.executor.revoke(f.manifest), receipt);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_operations WHERE route='owner_rollback_revoke'",
      ).first()
    ).n,
    1,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_audit WHERE reason='OWNER_ROLLBACK_REVOKED'",
      ).first()
    ).n,
    1,
  );
});

test("competing rollback operations have one winner and a copied or cross-DB offline object grants no authority", async (t) => {
  const f = await setup(t, { runtime: "SQLite" });
  assert.throws(
    () =>
      f.api.bindOwnerRollbackAuthority(f.DB, {
        mode: "isolated-development",
        syntheticAccountIds: [
          f.manifest.binding.formerProvestAccountId,
          f.manifest.binding.destinyAccountId,
        ],
        maintenanceAuthority: f.Aauthority,
        preflight: { checks: async () => [{ sql: "SELECT 1", bindings: [] }] },
      }),
    (error) => error.code === "FORBIDDEN",
  );
  assert.throws(
    () => f.api.createOwnerRollbackExecutor(f.DB, { ...f.Bauthority }),
    (e) => e.code === "FORBIDDEN",
  );
  assert.throws(
    () => f.api.createOwnerRollbackExecutor({ ...f.DB }, f.Bauthority),
    (e) => e.code === "FORBIDDEN",
  );
  const competing = { ...f.manifest, operationId: crypto.randomUUID() };
  assert.equal(
    await f.api.ownerRollbackManifestHash(competing),
    f.manifest.maintenance.manifestHash,
  );
  const result = await Promise.allSettled([
    f.executor.revoke(f.manifest),
    f.executor.revoke(competing),
  ]);
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    result.find((r) => r.status === "rejected").reason.code,
    "REVISION_CONFLICT",
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) n FROM legacy_owner_operations WHERE route='owner_rollback_revoke'",
      ).first()
    ).n,
    1,
  );
  assert.equal(await enrollments(f), 0);
});

test("phase2 cannot precede phase1; same operation with changed coordinates/hash rejects and retired R cannot enroll again", async (t) => {
  const f = await setup(t, { runtime: "SQLite" });
  await code(f.executor.restore(f.manifest), "REVISION_CONFLICT");
  const phase1 = await f.executor.revoke(f.manifest);
  const changed = {
    ...f.manifest,
    maintenance: { ...f.manifest.maintenance, revision: crypto.randomUUID() },
  };
  await code(f.executor.revoke(changed), "IDEMPOTENCY_CONFLICT");
  await assert.rejects(
    f.api.executeMaintenanceBatch(f.DB, f.Aauthority, [
      f.DB.prepare(
        "INSERT INTO legacy_owner_sessions(token_hash,binding_revision,created_at) SELECT token_hash,?,created_at FROM auth_sessions WHERE user_id IS NULL AND role='admin' LIMIT 1",
      ).bind(f.manifest.binding.bindingRevision),
    ]),
  );
  await assert.rejects(
    f.api.executeMaintenanceBatch(f.DB, f.Aauthority, [
      f.DB.prepare(
        "UPDATE legacy_owner_operations SET receipt='{}' WHERE route='owner_rollback_revoke' AND operation_id=?",
      ).bind(f.manifest.operationId),
    ]),
  );
  assert.equal(await enrollments(f), 0);
  assert.deepEqual((await f.executor.inspect(f.manifest)).revoked, phase1);
  assert.equal((await maintenance(f)).state, "closed");
});
