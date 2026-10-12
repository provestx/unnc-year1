// Explicit synthetic identities; actual disposable SQLite/D1 and a second D1
// restore rehearsal. Backup bytes stay private in memory, never in test logs.
import { Miniflare, NoOpLog } from "miniflare";
import { stage4Fixture, ALICE, BOB } from "./stage4-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
export { ALICE, BOB } from "./stage4-runtime-fixture.mjs";

const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
async function restoreIntoD1(bytes, t) {
  const artifact = JSON.parse(new TextDecoder().decode(bytes));
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('isolated restore')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "stage5-private-restore-rehearsal" },
    d1Persist: false,
    outboundService: () => {
      throw Error("External restore calls forbidden");
    },
  });
  let disposed = false;
  const dispose = async () => {
    if (!disposed) {
      disposed = true;
      await mf.dispose();
    }
  };
  t.after(dispose);
  try {
    const db = await mf.getD1Database("DB");
    for (const schema of artifact.schema.filter((row) => row.type === "table"))
      await db.prepare(schema.sql).run();
    const tables = new Map(artifact.tables.map((table) => [table.name, table]));
    const dependencies = new Map();
    for (const name of tables.keys()) {
      const references = (
        await db.prepare("PRAGMA foreign_key_list(" + quote(name) + ")").all()
      ).results;
      dependencies.set(
        name,
        new Set(
          references
            .map((row) => row.table)
            .filter((other) => other !== name && tables.has(other)),
        ),
      );
    }
    const restored = new Set();
    while (restored.size < tables.size) {
      const available = [...tables.keys()].filter(
        (name) =>
          !restored.has(name) &&
          [...dependencies.get(name)].every((other) => restored.has(other)),
      );
      if (!available.length) throw Error("Restore dependency cycle");
      for (const name of available) {
        const table = tables.get(name);
        if (table.rows.length) {
          const sql =
            "INSERT INTO " +
            quote(name) +
            "(" +
            table.columns.map(quote).join(",") +
            ") VALUES(" +
            table.columns.map(() => "?").join(",") +
            ")";
          await db.batch(
            table.rows.map((row) =>
              db
                .prepare(sql)
                .bind(...table.columns.map((column) => row[column])),
            ),
          );
        }
        restored.add(name);
      }
    }
    for (const type of ["index", "view", "trigger"])
      for (const schema of artifact.schema.filter((row) => row.type === type))
        await db.prepare(schema.sql).run();
    const violations = (await db.prepare("PRAGMA foreign_key_check").all())
      .results;
    if (violations.length)
      throw Error("Restored database violates foreign keys");
    return { db, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export async function stage5Fixture(t, options = {}) {
  let beforeNames;
  const f = await stage4Fixture(t, {
    ...options,
    async beforeActivation(context) {
      const { DB, run } = context;
      if (options.formerProfileExists === false)
        await run("DELETE FROM account_profiles WHERE user_id=?", ALICE);
      if (options.destinyProfileExists === false)
        await run("DELETE FROM account_profiles WHERE user_id=?", BOB);
      await options.beforeActivation?.(context);
      const former = await DB.prepare(
        "SELECT username FROM auth_users WHERE id=?",
      )
        .bind(ALICE)
        .first();
      const formerProfile = await DB.prepare(
        "SELECT display_username FROM account_profiles WHERE user_id=?",
      )
        .bind(ALICE)
        .first();
      const destinyProfile = await DB.prepare(
        "SELECT display_username FROM account_profiles WHERE user_id=?",
      )
        .bind(BOB)
        .first();
      beforeNames = {
        formerLogin: former.username,
        formerProfileExists: formerProfile !== null,
        formerDisplay: formerProfile?.display_username ?? null,
        destinyProfileExists: destinyProfile !== null,
        destinyDisplay: destinyProfile?.display_username ?? null,
      };
      return {
        expectedFormerDisplay: beforeNames.formerDisplay,
        expectedDestinyDisplay: beforeNames.destinyDisplay,
      };
    },
  });
  for (const sql of stage3SchemaPlan("0011-release-maintenance.sql").statements)
    await f.DB.prepare(sql).run();
  let nextFault = null;
  const baseBatch = f.DB.batch;
  f.DB.batch = async (statements) => {
    const fault = nextFault;
    nextFault = null;
    if (fault === "before") throw Error("SYNTHETIC_OFFLINE_BATCH_NOT_SENT");
    const result = await baseBatch(statements);
    if (fault === "after")
      throw Error("SYNTHETIC_OFFLINE_COMMITTED_RESPONSE_LOST");
    return result;
  };
  await options.beforeMaintenanceBind?.(f);
  const binding = {
    mode: "isolated-development",
    syntheticAccountIds: [ALICE, BOB],
    deploymentRevision: "stage5-synthetic",
  };
  f.api.bindReleaseMaintenance(f.DB, binding);
  const controller = f.api.createReleaseMaintenanceController(f.DB);
  const Aauthority = controller.authorize();
  let maintenanceReceipt = await controller.initialize(Aauthority, {
    operationId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    state: "open",
    manifestHash: null,
  });
  const identity = f.instance.access.identity;
  const ownerPrincipal = await identity.resolve(
    await f.request(f.ownerCookie, "/me"),
  );
  async function transition(
    action,
    {
      manifestHash,
      revision = crypto.randomUUID(),
      operationId = crypto.randomUUID(),
    } = {},
  ) {
    const current = await f.api.maintenanceSnapshot(f.DB);
    maintenanceReceipt = await controller[action](Aauthority, {
      operationId,
      expectedRevision: current.revision,
      revision,
      manifestHash:
        manifestHash === undefined ? current.manifestHash : manifestHash,
    });
    return maintenanceReceipt;
  }
  return {
    ...f,
    get sendCount() {
      return f.sendCount;
    },
    binding,
    beforeNames,
    controller,
    Aauthority,
    identity,
    ownerPrincipal,
    get maintenanceReceipt() {
      return maintenanceReceipt;
    },
    close: (input) => transition("close", input),
    open: (input) => transition("open", input),
    offlineBatch: (input) =>
      f.api.executeMaintenanceBatch(f.DB, Aauthority, input),
    injectOfflineResponseLossOnce() {
      nextFault = "after";
    },
    injectOfflineFailureOnce() {
      nextFault = "before";
    },
  };
}

export async function prepareVerifiedRollback(f, t) {
  const metadata = await f.api.readOwnerRollbackAuthorityMetadata(
    f.DB,
    f.Aauthority,
    [ALICE, BOB],
  );
  const sourceRef = "synthetic:stage5-backup:" + crypto.randomUUID();
  const backupBytes = await f.api.captureSyntheticReleaseBackup(
    f.DB,
    f.Aauthority,
    sourceRef,
  );
  const backupProvider = await f.api.prepareReleaseBackupProvider(
    f.DB,
    f.Aauthority,
    {
      providerId: "stage5-fixture-provider",
      sourceRef,
      expectedBackupDigest: await f.api.releaseDigest(backupBytes),
      readBytes: async () => Uint8Array.from(backupBytes),
      restore: (bytes) => restoreIntoD1(bytes, t),
    },
  );
  const summary = f.api.releaseBackupProviderSummary(backupProvider);
  const manifest = {
    schemaVersion: "unnc-owner-rollback-v1",
    operationId: crypto.randomUUID(),
    planRevision: crypto.randomUUID(),
    maintenance: {
      revision: crypto.randomUUID(),
      manifestHash: "0".repeat(64),
      deploymentRevision: f.binding.deploymentRevision,
    },
    binding: {
      bindingRevision: f.ownerBridge.bindingRevision,
      formerProvestAccountId: ALICE,
      destinyAccountId: BOB,
      evidenceRef: f.ownerBridge.evidenceRef,
      aliasEnabled: true,
    },
    forward: {
      operationId: f.activation.operationId,
      requestHash: f.activation.requestHash,
    },
    before: f.beforeNames,
    verifiedBackupDigest: summary.backupDigest,
    authorityMetadataFingerprint: metadata.fingerprint,
  };
  manifest.maintenance.manifestHash =
    await f.api.ownerRollbackManifestHash(manifest);
  const maintenanceReceipt = await f.close({
    revision: manifest.maintenance.revision,
    manifestHash: manifest.maintenance.manifestHash,
  });
  const backupPreflight = await f.api.createReleaseBackupPreflight(
    f.DB,
    f.Aauthority,
    backupProvider,
    {
      manifestHash: manifest.maintenance.manifestHash,
      schemaHash: summary.schemaHash,
      backupDigest: summary.backupDigest,
    },
  );
  const Bauthority = f.api.bindOwnerRollbackAuthority(f.DB, {
    mode: "isolated-development",
    syntheticAccountIds: [ALICE, BOB],
    maintenanceAuthority: f.Aauthority,
    preflight: backupPreflight,
  });
  const result = {
    Bauthority,
    executor: f.api.createOwnerRollbackExecutor(f.DB, Bauthority),
    manifest,
    backupProvider,
    backupPreflight,
    backupBytes,
    backupSummary: summary,
    maintenanceReceipt,
  };
  // Expose named ports for sibling core tests without replacing the fixture's
  // dynamic maintenanceReceipt getter with a stale copy.
  for (const [key, value] of Object.entries(result))
    if (key !== "maintenanceReceipt") f[key] = value;
  return result;
}
