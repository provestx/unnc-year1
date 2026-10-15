// Bounded offline owner operation tests, not the blocked independent audit.
// Only synthetic identities and disposable actual Miniflare D1 are used.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function preservedData(f) {
  const values = [];
  for (const sql of [
    "SELECT id,password_hash,role,created_at,student_email FROM auth_users ORDER BY id",
    "SELECT token_hash,user_id,role,created_at,expires_at FROM auth_sessions ORDER BY token_hash",
    "SELECT user_id,payload FROM user_workbench_snapshots ORDER BY user_id",
    "SELECT id,payload FROM workbench_snapshot ORDER BY id",
    "SELECT user_id,capability,revision,revoked_at FROM account_capability_grants ORDER BY user_id,capability",
    "SELECT user_id,revision FROM account_grant_state ORDER BY user_id",
  ])
    values.push((await f.DB.prepare(sql).all()).results);
  // The assertion only uses a digest, never logs synthetic password or body data.
  return f.api.requestHash(values);
}

async function identityState(f) {
  const values = [];
  for (const sql of [
    "SELECT id,username FROM auth_users ORDER BY id",
    "SELECT user_id,display_username FROM account_profiles ORDER BY user_id",
    "SELECT * FROM platform_owner ORDER BY singleton",
    "SELECT * FROM platform_legacy_owner ORDER BY singleton",
    "SELECT * FROM legacy_owner_sessions ORDER BY token_hash",
    "SELECT * FROM legacy_owner_operations ORDER BY actor_subject,route,operation_id",
    "SELECT * FROM legacy_owner_audit ORDER BY event_id",
  ])
    values.push((await f.DB.prepare(sql).all()).results);
  return f.api.requestHash(values);
}

async function names(f) {
  return {
    former: await f.DB.prepare(
      "SELECT u.id,u.username,p.display_username,(SELECT COUNT(*) FROM account_profiles WHERE user_id=u.id) profile_count FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
    )
      .bind(ALICE)
      .first(),
    destiny: await f.DB.prepare(
      "SELECT u.id,u.username,p.display_username,(SELECT COUNT(*) FROM account_profiles WHERE user_id=u.id) profile_count FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id WHERE u.id=?",
    )
      .bind(BOB)
      .first(),
  };
}

async function rollbackFingerprint(f) {
  // This is input preparation from the existing metadata contract. All rows
  // belong to this disposable fixture; no production rows are queried.
  const row = await f.DB.prepare(
    `SELECT json_object(
    'grants',json((SELECT json_group_array(json_object('userId',user_id,'capability',capability,'revision',revision,'revokedAt',revoked_at))
      FROM (SELECT user_id,capability,revision,revoked_at FROM account_capability_grants ORDER BY user_id,capability))),
    'grantStates',json((SELECT json_group_array(json_object('userId',user_id,'revision',revision))
      FROM (SELECT user_id,revision FROM account_grant_state ORDER BY user_id))),
    'accountStates',json((SELECT json_group_array(json_object('userId',user_id,'state',state,'revision',revision,'updatedAt',updated_at))
      FROM (SELECT user_id,state,revision,updated_at FROM account_lifecycle WHERE user_id IN (?,?) ORDER BY user_id))),
    'nativeSessionCounts',json((SELECT json_group_array(json_object('userId',user_id,'role',role,'count',n))
      FROM (SELECT user_id,role,count(*) n FROM auth_sessions GROUP BY user_id,role ORDER BY COALESCE(user_id,''),role)))
  ) AS payload`,
  )
    .bind(ALICE, BOB)
    .first();
  return f.api.requestHash(JSON.parse(row.payload));
}

async function rollbackSetup(t, options) {
  const f = await setup(t, options);
  const activationRecord = await f.makeRecord();
  const activationAssemblyAuthority = f.assemblyAuthority();
  const activationAuthority = await f.load(activationRecord);
  const activation = await f.api
    .createProductionOwnerOperations(f.DB, activationAuthority)
    .activate();
  const sessionHash = "9".repeat(64);
  await f.native.batch([
    f.native
      .prepare("INSERT INTO auth_sessions VALUES(?,NULL,'admin',?,?,?)")
      .bind(sessionHash, 1, 1, 2000001000000),
    f.native
      .prepare("INSERT INTO legacy_owner_sessions VALUES(?,?,?)")
      .bind(sessionHash, f.binding.bindingRevision, 1),
  ]);
  const manifest = {
    schemaVersion: "unnc-owner-rollback-v1",
    operationId: crypto.randomUUID(),
    planRevision: crypto.randomUUID(),
    maintenance: {
      revision: crypto.randomUUID(),
      manifestHash: "0".repeat(64),
      deploymentRevision: f.review().deploymentRevision,
    },
    binding: f.binding,
    forward: {
      operationId: activation.operationId,
      requestHash: activation.requestHash,
    },
    before: {
      formerLogin: "provest",
      formerProfileExists: false,
      formerDisplay: null,
      destinyProfileExists: false,
      destinyDisplay: null,
    },
    // Artifact bytes and the independently loaded backup/restore evidence
    // have different digests. Neither represents a real production backup.
    verifiedBackupDigest: "e".repeat(64),
    authorityMetadataFingerprint: await rollbackFingerprint(f),
  };
  manifest.maintenance.manifestHash =
    await f.api.ownerRollbackManifestHash(manifest);
  const old = await f.api.maintenanceSnapshot(f.DB);
  await f.rebindReview({
    approvalId: "synthetic-owner-rollback-assembly",
    manifestHash: manifest.maintenance.manifestHash,
  });
  await f.transition("close", {
    operationId: crypto.randomUUID(),
    expectedRevision: old.revision,
    revision: manifest.maintenance.revision,
    manifestHash: manifest.maintenance.manifestHash,
  });
  const record = await f.makeRecord({ kind: "rollback", manifest });
  const authority = await f.load(record);
  const operations = f.api.createProductionOwnerOperations(f.DB, authority);
  return {
    ...f,
    activationRecord,
    activationAssemblyAuthority,
    manifest,
    record,
    authority,
    operations,
  };
}

async function setup(t, { trigger } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-authority.ts";export * from "./cloud/production-assembly.ts";export * from "./cloud/production-admission.ts";export * from "./cloud/production-owner-operations.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    enabled: false,
    origin: "https://synthetic-owner.invalid",
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements)
      await f.DB.prepare(sql).run();
  await f.run("DELETE FROM account_profiles");
  await f.run("UPDATE auth_users SET username='provest' WHERE id=?", ALICE);
  await f.run("UPDATE auth_users SET username='destinyrr' WHERE id=?", BOB);
  for (const id of [ALICE, BOB])
    await f.run(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      id,
      JSON.stringify({ synthetic: true, privateOwner: id }),
    );
  if (trigger) await f.run(trigger);
  // Retain the actual native methods solely for fixture-driven concurrent drift
  // or response-loss injection. Application calls use the maintenance wrapper.
  const native = {
    prepare: f.DB.prepare.bind(f.DB),
    batch: f.DB.batch.bind(f.DB),
  };
  let time = 2000000000000;
  const sourceRevision = "b".repeat(40);
  const binding = {
    bindingRevision: "phase15-synthetic-owner",
    formerProvestAccountId: ALICE,
    destinyAccountId: BOB,
    evidenceRef: "synthetic:phase15-fixed-identity-evidence",
    aliasEnabled: true,
  };
  const input = {
    operationId: crypto.randomUUID(),
    expectedFormerLogin: "provest",
    expectedFormerDisplay: null,
    expectedDestinyDisplay: null,
  };
  const kinds = [
    "schema",
    "nativeIdentity",
    "privateResources",
    "backgroundRecovery",
    "completeBackupRestore",
    "permissionAudit",
    "sourceValidation",
  ];
  const initialization = {
    operationId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    state: "closed",
    manifestHash: "a".repeat(64),
  };
  let review = {
    schemaVersion: "unnc-production-assembly-approval-v1",
    approvalId: "synthetic-owner-assembly",
    sourceRevision,
    deploymentRevision: "phase15-synthetic",
    resourceIds: {
      database: "synthetic-owner-db",
      originals: "synthetic-owner-originals",
      clean: "synthetic-owner-clean",
      background: "synthetic-owner-d1-outbox",
    },
    backgroundKind: "durable_outbox",
    initialClosedRevision: initialization.revision,
    manifestHash: initialization.manifestHash,
    schemaHash: await api.productionSchemaHash(f.DB),
    modelDispatch: "disabled",
    evidence: Object.fromEntries(
      kinds.map((kind, index) => [kind, String(index + 1).repeat(64)]),
    ),
    expiresAt: time + 1000000,
  };
  const reviewRoot = {
    async read(id) {
      return id === review.approvalId ? structuredClone(review) : null;
    },
    async readEvidence(kind, digest) {
      return {
        kind,
        digest,
        approvalId: review.approvalId,
        sourceRevision: review.sourceRevision,
        manifestHash: review.manifestHash,
        method:
          kind === "completeBackupRestore"
            ? "d1-export-restore"
            : kind === "permissionAudit"
              ? "review"
              : "verified",
        summary: "SYNTHETIC_ONLY: isolated owner assembly evidence",
      };
    },
  };
  const actions = new Map();
  const operationApprovals = new Map();
  const admissionRoot = {
    async read(id) {
      return actions.has(id) ? structuredClone(actions.get(id)) : null;
    },
    async readOperation(id) {
      return operationApprovals.has(id)
        ? structuredClone(actions.get(operationApprovals.get(id)))
        : null;
    },
  };
  async function authorizeAssembly() {
    return api.loadProductionAssemblyAuthority({
      database: f.DB,
      approvalId: review.approvalId,
      sourceRevision,
      resourceIds: review.resourceIds,
      root: reviewRoot,
      now: () => time,
    });
  }
  let assemblyAuthority = await authorizeAssembly();
  api.bindProductionReleaseMaintenance(f.DB, assemblyAuthority);
  async function transition(action, value) {
    const approvalId = "synthetic-owner-" + action + ":" + value.operationId;
    actions.set(approvalId, {
      schemaVersion: "unnc-production-admission-action-v1",
      approvalId,
      resourceId: review.resourceIds.database,
      sourceRevision,
      assemblyDigest: api.productionAssemblyDigest(assemblyAuthority, f.DB),
      action,
      inputDigest: await api.releaseDigest(
        api.releaseCanonicalJson({ action, input: value }),
      ),
      expiresAt: time + 500000,
      checks: [{ sql: "SELECT 1", bindings: [] }],
    });
    operationApprovals.set(value.operationId, approvalId);
    const controller = api.createReviewedProductionAdmissionController({
      database: f.DB,
      authority: assemblyAuthority,
      root: admissionRoot,
      now: () => time,
    });
    return controller[action](approvalId, value);
  }
  await transition("initialize", initialization);
  let maintenance = api.createProductionOwnerMaintenancePort(
    f.DB,
    assemblyAuthority,
  );
  const records = new Map();
  const root = {
    async read(id) {
      return records.has(id) ? structuredClone(records.get(id)) : null;
    },
  };
  async function makeRecord(action = null) {
    action ??= {
      kind: "activate",
      input,
      requestHash: await api.requestHash({ input, binding }),
    };
    const snapshot = await api.maintenanceSnapshot(f.DB);
    return {
      format: "unnc-production-owner-operation-v1",
      approvalId: "synthetic-owner-operation:" + crypto.randomUUID(),
      assemblyApprovalId: review.approvalId,
      assemblyDigest: api.productionAssemblyDigest(assemblyAuthority, f.DB),
      sourceRevision,
      databaseResourceId: review.resourceIds.database,
      permissionAuditDigest: review.evidence.permissionAudit,
      nativeIdentityDigest: review.evidence.nativeIdentity,
      completeBackupRestoreDigest: review.evidence.completeBackupRestore,
      verifiedBackupDigest: "e".repeat(64),
      binding,
      maintenance: {
        revision: snapshot.revision,
        manifestHash: snapshot.manifestHash,
        deploymentRevision: snapshot.deploymentRevision,
      },
      expiresAt: time + 500000,
      action,
    };
  }
  async function load(record, overrides = {}) {
    records.set(record.approvalId, structuredClone(record));
    return api.loadProductionOwnerOperationAuthority({
      database: f.DB,
      assemblyAuthority,
      approvalId: record.approvalId,
      root,
      maintenance,
      now: () => time,
      ...overrides,
    });
  }
  return {
    ...f,
    native,
    input,
    binding,
    initialization,
    records,
    root,
    review: () => review,
    assemblyAuthority: () => assemblyAuthority,
    maintenance: () => maintenance,
    makeRecord,
    load,
    transition,
    expire: () => {
      time += 500000;
    },
    async rebindReview(patch) {
      review = { ...review, ...patch };
      assemblyAuthority = await authorizeAssembly();
      api.bindProductionReleaseMaintenance(f.DB, assemblyAuthority);
      maintenance = api.createProductionOwnerMaintenancePort(
        f.DB,
        assemblyAuthority,
      );
    },
  };
}

test("actual D1: approved fixed activation preserves native/private data and replays one immutable receipt", async (t) => {
  const f = await setup(t);
  const before = await preservedData(f);
  const authority = await f.load(await f.makeRecord());
  assert.equal(Object.keys(authority).length, 0);
  const operations = f.api.createProductionOwnerOperations(f.DB, authority);
  const receipt = await operations.activate();
  assert.deepEqual(await operations.activate(), receipt);
  assert.equal(receipt.subject, "legacy:admin");
  assert.equal(receipt.formerAccountId, ALICE);
  assert.equal(receipt.destinyAccountId, BOB);
  const result = await names(f);
  assert.equal(result.former.username, "provestx");
  assert.equal(result.former.display_username, "Provestx");
  assert.equal(result.destiny.username, "destinyrr");
  assert.equal(result.destiny.profile_count, 0);
  assert.equal(await preservedData(f), before);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM platform_owner").first()).n,
    0,
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM platform_legacy_owner").first())
      .n,
    1,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM legacy_owner_operations WHERE route='owner_activation'",
      ).first()
    ).n,
    1,
  );
});

test("actual D1: copied/cross-database authority and counterfeit maintenance port confer no authority", async (t) => {
  const f = await setup(t);
  const record = await f.makeRecord();
  const authority = await f.load(record);
  const before = await identityState(f);
  for (const fake of [{}, { ...authority }, structuredClone(authority)])
    assert.throws(() => f.api.createProductionOwnerOperations(f.DB, fake));
  const other = await runtimeFixture(t, {
    api: f.api,
    runtime: "D1",
    enabled: false,
  });
  assert.throws(() =>
    f.api.createProductionOwnerOperations(other.DB, authority),
  );
  await assert.rejects(f.load(record, { assemblyAuthority: {} }));
  await assert.rejects(f.load(record, { maintenance: { ...f.maintenance() } }));
  assert.equal(await identityState(f), before);
});

test("actual D1: exact action/root digests and expiry are required before any identity write", async (t) => {
  const f = await setup(t);
  const record = await f.makeRecord();
  const before = await identityState(f);
  for (const patch of [
    { assemblyDigest: "f".repeat(64) },
    { databaseResourceId: "synthetic-other-db" },
    { permissionAuditDigest: "f".repeat(64) },
    { nativeIdentityDigest: "f".repeat(64) },
    { completeBackupRestoreDigest: "f".repeat(64) },
    { sourceRevision: "f".repeat(40) },
    { action: { ...record.action, requestHash: "f".repeat(64) } },
  ]) {
    await assert.rejects(f.load({ ...record, ...patch }));
    assert.equal(await identityState(f), before);
  }
  const authority = await f.load(record);
  const operations = f.api.createProductionOwnerOperations(f.DB, authority);
  f.records.set(record.approvalId, {
    ...record,
    binding: { ...record.binding, evidenceRef: "synthetic:changed-record" },
  });
  await assert.rejects(operations.activate());
  assert.equal(await identityState(f), before);
  const rollback = await rollbackSetup(t);
  assert.notEqual(
    rollback.record.verifiedBackupDigest,
    rollback.record.completeBackupRestoreDigest,
  );
  const beforeWrongArtifact = await identityState(rollback);
  await assert.rejects(
    rollback.load({
      ...rollback.record,
      approvalId: "synthetic-owner-wrong-artifact",
      verifiedBackupDigest: "f".repeat(64),
    }),
  );
  assert.equal(await identityState(rollback), beforeWrongArtifact);
});

test("actual D1: cold binding reads a verified committed owner after the action deadline and rejects new activation input", async (t) => {
  const f = await setup(t);
  const record = await f.makeRecord();
  const authority = await f.load(record);
  const receipt = await f.api
    .createProductionOwnerOperations(f.DB, authority)
    .activate();
  const beforeColdStart = await identityState(f);
  f.api.unbindLegacyOwnerBridge(f.DB);
  assert.equal(await f.api.readLegacyOwnerBinding(f.DB), null);
  f.expire();
  const coldAuthority = await f.load(record);
  f.api.bindProductionLegacyOwnerBridge(f.DB, coldAuthority);
  assert.deepEqual(await f.api.readLegacyOwnerBinding(f.DB), f.binding);
  assert.equal(await f.api.resolveLegacyOwnerLogin(f.DB, "PrOvEsT"), "admin");
  assert.deepEqual(
    await f.api.createProductionOwnerOperations(f.DB, coldAuthority).activate(),
    receipt,
  );
  await assert.rejects(
    f.api.activateLegacyOwnerBridge(f.DB, {
      ...f.input,
      operationId: crypto.randomUUID(),
    }),
  );
  assert.throws(() =>
    f.api.bindLegacyOwnerBridge(f.DB, {
      mode: "isolated-development",
      bindingRevision: f.binding.bindingRevision,
      formerProvestAccountId: ALICE,
      destinyAccountId: BOB,
      evidenceRef: f.binding.evidenceRef,
    }),
  );
  assert.equal(await identityState(f), beforeColdStart);
});

test("actual D1: exact approved rollback revokes enrollment first, restores physical profile absence second, and preserves snapshots", async (t) => {
  const f = await rollbackSetup(t);
  const beforeDryRun = await identityState(f);
  const protectedBefore = await preservedData(f);
  assert.equal(
    (await f.operations.rollback.metadata()).fingerprint,
    f.manifest.authorityMetadataFingerprint,
  );
  const dryRun = await f.operations.rollback.dryRun();
  assert.equal(dryRun.ready, true);
  assert.equal(dryRun.nextPhase, "revoke");
  assert.equal(await identityState(f), beforeDryRun);
  const first = await f.operations.rollback.revoke();
  assert.equal(first.namesRestored, false);
  assert.equal(first.ownerAuthorized, false);
  assert.equal((await names(f)).former.username, "provestx");
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM legacy_owner_sessions").first())
      .n,
    0,
  );
  assert.equal((await f.operations.rollback.inspect()).nextPhase, "restore");
  assert.equal(await preservedData(f), protectedBefore);
  const beforeColdStart = await identityState(f);
  f.api.bindProductionReleaseMaintenance(f.DB, f.activationAssemblyAuthority);
  const retiredMaintenance = f.api.createProductionOwnerMaintenancePort(
    f.DB,
    f.activationAssemblyAuthority,
  );
  const retiredAuthority = await f.load(f.activationRecord, {
    assemblyAuthority: f.activationAssemblyAuthority,
    maintenance: retiredMaintenance,
  });
  f.api.bindProductionLegacyOwnerBridge(f.DB, retiredAuthority);
  assert.equal(await f.api.readLegacyOwnerBinding(f.DB), null);
  assert.equal(await f.api.resolveLegacyOwnerLogin(f.DB, "provest"), null);
  await assert.rejects(
    f.api.createProductionOwnerOperations(f.DB, retiredAuthority).activate(),
  );
  assert.equal(await identityState(f), beforeColdStart);
  assert.equal(await preservedData(f), protectedBefore);
  // Restore the exact rollback binding in this same disposable D1; neither
  // binding change opens maintenance or sends a production operation.
  const rollbackAssemblyAuthority = f.assemblyAuthority();
  f.api.bindProductionReleaseMaintenance(f.DB, rollbackAssemblyAuthority);
  const currentAuthority = await f.load(f.record, {
    maintenance: f.api.createProductionOwnerMaintenancePort(
      f.DB,
      rollbackAssemblyAuthority,
    ),
  });
  const current = f.api.createProductionOwnerOperations(f.DB, currentAuthority);
  const second = await current.rollback.restore();
  assert.equal(second.namesRestored, true);
  const result = await names(f);
  assert.equal(result.former.username, "provest");
  assert.equal(result.former.profile_count, 0);
  assert.equal(result.destiny.username, "destinyrr");
  assert.equal(result.destiny.profile_count, 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM platform_legacy_owner").first())
      .n,
    0,
  );
  assert.equal(await preservedData(f), protectedBefore);
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  assert.equal((await current.rollback.inspect()).nextPhase, "complete");
  assert.deepEqual(await current.rollback.revoke(), first);
  assert.deepEqual(await current.rollback.restore(), second);
});

test("actual D1: ignored rollback profile deletion aborts restore while retaining committed revocation and closed maintenance", async (t) => {
  const f = await rollbackSetup(t, {
    trigger:
      "CREATE TRIGGER synthetic_ignore_owner_profile_delete BEFORE DELETE ON account_profiles BEGIN SELECT RAISE(IGNORE); END",
  });
  const protectedBefore = await preservedData(f);
  const first = await f.operations.rollback.revoke();
  const beforeRestore = await identityState(f);
  await assert.rejects(f.operations.rollback.restore());
  assert.equal(await identityState(f), beforeRestore);
  assert.equal(await preservedData(f), protectedBefore);
  assert.equal((await names(f)).former.username, "provestx");
  assert.equal((await f.api.maintenanceSnapshot(f.DB)).state, "closed");
  const evidence = await f.operations.rollback.inspect();
  assert.deepEqual(evidence.revoked, first);
  assert.equal(evidence.restored, null);
});

test("actual D1: a genuine ignored profile write aborts the complete activation transaction", async (t) => {
  const f = await setup(t, {
    trigger:
      "CREATE TRIGGER synthetic_ignore_owner_profile BEFORE INSERT ON account_profiles BEGIN SELECT RAISE(IGNORE); END",
  });
  const before = await identityState(f);
  const protectedBefore = await preservedData(f);
  const authority = await f.load(await f.makeRecord());
  const operations = f.api.createProductionOwnerOperations(f.DB, authority);
  await assert.rejects(operations.activate());
  assert.equal(await identityState(f), before);
  assert.equal(await preservedData(f), protectedBefore);
});

test("actual D1: activation rejects a changed closed epoch and expired approval without mutating names", async (t) => {
  const f = await setup(t);
  const record = await f.makeRecord();
  const authority = await f.load(record);
  const operations = f.api.createProductionOwnerOperations(f.DB, authority);
  const before = await identityState(f);
  await f.transition("close", {
    operationId: crypto.randomUUID(),
    expectedRevision: record.maintenance.revision,
    revision: crypto.randomUUID(),
    manifestHash: record.maintenance.manifestHash,
  });
  await assert.rejects(operations.activate());
  assert.equal(await identityState(f), before);
  const current = await f.makeRecord();
  const currentAuthority = await f.load(current);
  const currentOperations = f.api.createProductionOwnerOperations(
    f.DB,
    currentAuthority,
  );
  f.expire();
  await assert.rejects(currentOperations.activate());
  assert.equal(await identityState(f), before);
});
