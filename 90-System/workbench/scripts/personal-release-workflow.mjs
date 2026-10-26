// Fixed production workflow: one export/restore, exact 0013, existing tested publish.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  cloudflare,
  requireDispatch,
  backupDatabase,
  wrangler,
} from "./release-backup.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";
import { publishRelease, verifyTestedBuild } from "./release-1-1.mjs";
import { verifiedReleaseSource } from "./release-ci-status.mjs";
import {
  createReviewedD1JsonRequest,
  createReviewedMigrationDatabase,
} from "./migrate-cloud.mjs";
import {
  migrationDataSnapshot,
  migrationDigest,
} from "./production-migration-ledger.mjs";
import { createPersonalMigrationRunner } from "./personal-migration-ledger.mjs";
import {
  inspectPersonalReleasePrerequisites,
  restoreSchemaQuery,
} from "./personal-release-preflight.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const contextName = "personal-context.json";
const selected = (restore) => ({
  resourceId: restore ? target.restoreDatabaseId : target.databaseId,
  configuration: {
    account_id: target.accountId,
    d1_databases: [
      {
        binding: "DB",
        database_id: restore ? target.restoreDatabaseId : target.databaseId,
        database_name: restore
          ? target.restoreDatabaseName
          : target.databaseName,
      },
    ],
  },
});
// Authentication stays in the existing account-bound helper; this adapter accepts
// only the two fixed D1 endpoints. It never discovers credentials or resources.
export async function personalDatabase(restore, read = cloudflare) {
  const selection = selected(restore);
  const base = `https://api.cloudflare.com/client/v4/accounts/${target.accountId}`;
  const endpoint = `${base}/d1/database/${selection.resourceId}`;
  const request = createReviewedD1JsonRequest({
    target: selection,
    production: !restore,
    send: async (url, init) => {
      if (![endpoint, endpoint + "/query"].includes(url))
        throw Error("PERSONAL_TARGET_MISMATCH");
      const result = await read(url.slice(base.length), init);
      return { ok: true, json: async () => ({ success: true, result }) };
    },
  });
  return createReviewedMigrationDatabase({
    target: selection,
    production: !restore,
    request,
  });
}
async function exportedSnapshot(file) {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(fs.readFileSync(file, "utf8"));
    if (sql.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("PERSONAL_EXPORT_FOREIGN_KEYS");
    const prepare = (query, params = []) => ({
      bind: (...values) => prepare(query, values),
      all: async () => ({
        success: true,
        results: sql.prepare(query).all(...params),
      }),
    });
    const db = {
      prepare,
      batch: (statements) => Promise.all(statements.map((s) => s.all())),
    };
    return await migrationDataSnapshot(db);
  } finally {
    sql.close();
  }
}
async function restoreExport({ directory, file }) {
  const config = path.join(directory, "restore-wrangler.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      ...selected(true).configuration,
      name: target.workerName,
      compatibility_date: "2026-05-15",
      workers_dev: false,
      preview_urls: false,
    }),
    { mode: 0o600 },
  );
  await wrangler([
    "d1",
    "execute",
    "DB",
    "--remote",
    "--config",
    config,
    "--file",
    file,
    "--env-file",
    "/dev/null",
  ]);
}
function verifySource({ mode, expectedSha, env, checkout }) {
  if (mode === "preflight") {
    if (
      env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      ![
        "refs/heads/main",
        "refs/heads/audit/simplified-personal-release-20261026",
      ].includes(env.GITHUB_REF)
    )
      throw Error("PERSONAL_WORKFLOW_SOURCE_MISMATCH");
  } else requireDispatch(env);
  if (
    env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    !/^[a-f0-9]{40}$/.test(expectedSha ?? "") ||
    expectedSha !== env.GITHUB_SHA ||
    checkout() !== expectedSha ||
    !["preflight", "prepare", "publish"].includes(mode)
  )
    throw Error("PERSONAL_WORKFLOW_SOURCE_MISMATCH");
}
export function personalWorkflowFailure() {
  return {
    code: "PERSONAL_WORKFLOW_CLOSED",
    productionState: "not-confirmed",
    automaticRetry: false,
  };
}
export async function runPersonalReleaseWorkflow({
  mode,
  expectedSha,
  root = process.cwd(),
  env = process.env,
  read = cloudflare,
  database = personalDatabase,
  backup = backupDatabase,
  restore = restoreExport,
  snapshot = migrationDataSnapshot,
  exportSnapshot = exportedSnapshot,
  studyLease = lease,
  maintenance = setReleaseMaintenance,
  runner = createPersonalMigrationRunner,
  publish = publishRelease,
  verifyBuild = verifyTestedBuild,
  verifyMain = verifiedReleaseSource,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
} = {}) {
  verifySource({ mode, expectedSha, env, checkout });
  if (mode === "preflight")
    return {
      ...(await inspectPersonalReleasePrerequisites({
        read,
        diagnosticOnly: env.PERSONAL_PREFLIGHT_SCOPE === "schema-diagnostic",
      })),
      sourceRevision: expectedSha,
      readyToPublish: false,
    };
  if (
    env.RELEASE_UNVALIDATED_BUILD === "true" ||
    !/^[a-f0-9]{40}$/.test(env.RELEASE_SOURCE_SHA ?? "") ||
    !/^[a-f0-9]{40}$/.test(env.RELEASE_SOURCE_TREE ?? "")
  )
    throw Error("PERSONAL_WORKFLOW_BUILD_MISMATCH");
  const source = {
    mainSha: expectedSha,
    sha: env.RELEASE_SOURCE_SHA,
    tree: env.RELEASE_SOURCE_TREE,
  };
  verifyBuild({
    sha: source.sha,
    tree: source.tree,
    root,
    evidence: path.join(root, "outputs/release-build/regression/build.json"),
  });
  const buildHash = digest(
    fs.readFileSync(
      path.join(root, "outputs/release-build/workbench-build.tar.gz"),
    ),
  );
  const directory = env.RELEASE_BACKUP_DIR;
  if (!directory || !path.isAbsolute(directory))
    throw Error("PERSONAL_BACKUP_DIRECTORY_REQUIRED");
  const file = path.join(directory, "database.sql"),
    contextFile = path.join(directory, contextName);
  const owner = env.UNNC_LEASE_OWNER,
    runId = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
  if (!/^publish-\d+-\d+$/.test(owner ?? "") || owner !== `publish-${runId}`)
    throw Error("PERSONAL_LEASE_OWNER_MISMATCH");
  if (mode === "prepare") {
    if (fs.existsSync(contextFile) || fs.existsSync(file))
      throw Error("PERSONAL_PREPARATION_ALREADY_EXISTS");
    const checks = await inspectPersonalReleasePrerequisites({ read });
    if (!checks.observationsComplete) throw Error("PERSONAL_RESOURCE_MISMATCH");
    const db = await database(false, read),
      query = (sql, params = []) =>
        db
          .prepare(sql)
          .bind(...params)
          .all();
    const original = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:maintenance"],
    );
    if (!Array.isArray(original.results) || original.results.length > 1)
      throw Error("PERSONAL_MAINTENANCE_INVALID");
    const originalPayload = original.results[0]?.payload ?? null;
    if (
      originalPayload !== null &&
      typeof JSON.parse(originalPayload)?.enabled !== "boolean"
    )
      throw Error("PERSONAL_MAINTENANCE_INVALID");
    await maintenance(query, true);
    const held = await studyLease("acquire", owner, { query });
    if (!held.held) throw Error("PERSONAL_LEASE_UNAVAILABLE");
    const snapshotHash = migrationDigest(await snapshot(db));
    await backup({ directory }); // Existing Time Travel bookmark + exactly one export.
    fs.chmodSync(file, 0o600);
    const recovery = JSON.parse(
      fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
    );
    if (
      recovery.databaseId !== target.databaseId ||
      recovery.sha !== expectedSha ||
      typeof recovery.recovery?.bookmark !== "string" ||
      !recovery.recovery.bookmark
    )
      throw Error("PERSONAL_BACKUP_IDENTITY_MISMATCH");
    if (
      migrationDigest(await snapshot(db)) !== snapshotHash ||
      migrationDigest(await exportSnapshot(file)) !== snapshotHash
    )
      throw Error("PERSONAL_BACKUP_SOURCE_CHANGED");
    const restoreDb = await database(true, read);
    const schema = await restoreDb.prepare(restoreSchemaQuery).all();
    if (
      schema.success !== true ||
      !Array.isArray(schema.results) ||
      schema.results.length
    )
      throw Error("PERSONAL_RESTORE_TARGET_NOT_EMPTY");
    await restore({ directory, file }); // Never clear or recreate the existing restore DB.
    // Exercise this same REST batch path on the restore target only. A rejected
    // tail must leave the inserted probe row absent; never clean up a partial commit.
    let rejected = false;
    try {
      await restoreDb.batch([
        restoreDb
          .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
          .bind(`release:0013-atomic-probe:${runId}`, "{}"),
        restoreDb.prepare(
          "SELECT json('personal-release-atomic-probe-reject')",
        ),
      ]);
    } catch (error) {
      if (error?.code !== "UNNC_D1_EXPECTED_ATOMIC_TAIL")
        throw Error("PERSONAL_RESTORE_ATOMIC_PROBE_UNCONFIRMED");
      rejected = true;
    }
    const restoredSnapshotHash = migrationDigest(await snapshot(restoreDb));
    if (!rejected) throw Error("PERSONAL_RESTORE_ATOMIC_PROBE_NOT_REJECTED");
    if (
      restoredSnapshotHash !== snapshotHash ||
      migrationDigest(await snapshot(db)) !== snapshotHash
    )
      throw Error("PERSONAL_RESTORE_MISMATCH");
    const context = {
      ...source,
      buildHash,
      runId,
      originalPayload,
      lease: { owner, expiresAt: held.expiresAt, runId },
      recovery: {
        databaseId: target.databaseId,
        restoreDatabaseId: target.restoreDatabaseId,
        bookmark: recovery.recovery.bookmark,
        artifactSha256: digest(fs.readFileSync(file)),
        snapshotHash,
        restoredSnapshotHash,
      },
    };
    fs.writeFileSync(contextFile, JSON.stringify(context) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    return {
      status: "prepared",
      sourceRevision: source.sha,
      productionRpoZeroEstablished: false,
    };
  }
  // The workflow persists the private backup artifact between prepare and publish.
  const saved = JSON.parse(fs.readFileSync(contextFile, "utf8"));
  if (
    saved.mainSha !== source.mainSha ||
    saved.sha !== source.sha ||
    saved.tree !== source.tree ||
    saved.buildHash !== buildHash ||
    saved.runId !== runId ||
    saved.lease?.owner !== owner ||
    saved.lease?.runId !== runId ||
    saved.recovery?.artifactSha256 !== digest(fs.readFileSync(file))
  )
    throw Error("PERSONAL_CONTEXT_MISMATCH");
  const db = await database(false, read),
    query = (sql, params = []) =>
      db
        .prepare(sql)
        .bind(...params)
        .all();
  await studyLease("assert", owner, { query });
  if (migrationDigest(await snapshot(db)) !== saved.recovery.snapshotHash)
    throw Error("PERSONAL_PRESTATE_CHANGED");
  const migration = runner({
    db,
    resourceId: target.databaseId,
    sourceRevision: source.sha,
    lease: saved.lease,
    recovery: saved.recovery,
  });
  const state = await migration.inspect();
  // A new invocation never resumes an uncertain prior migration/deployment.
  if (state.complete) throw Error("PERSONAL_MIGRATION_ALREADY_COMPLETE");
  const promoted = await verifyMain(
    {
      sha: source.mainSha,
      repository: env.GITHUB_REPOSITORY,
      token: env.GH_TOKEN,
    },
    env,
  );
  if (
    promoted.mainSha !== source.mainSha ||
    promoted.sha !== source.sha ||
    promoted.tree !== source.tree
  )
    throw Error("PERSONAL_REMOTE_SOURCE_CHANGED");
  await migration.apply();
  const result = await publish({
    ...source,
    backupDirectory: directory,
    query,
    readOnly: true,
    reopen: false,
    assertLease: async () => {
      await studyLease("renew", owner, { query });
    },
  });
  if (
    result.status !== "published-read-only-verified" ||
    result.commit !== source.sha ||
    result.sourceTree !== source.tree ||
    result.promotedMainSha !== source.mainSha
  )
    throw Error("PERSONAL_PUBLICATION_NOT_VERIFIED");
  if (
    env.RELEASE_REOPEN_AFTER_VERIFICATION === "true" &&
    (saved.originalPayload === null ||
      JSON.parse(saved.originalPayload).enabled === false)
  ) {
    try {
      await studyLease("assert", owner, { query });
      if (saved.originalPayload === null)
        await query("DELETE FROM task_sync_state WHERE id=?", [
          "site:maintenance",
        ]);
      else
        await query("UPDATE task_sync_state SET payload=? WHERE id=?", [
          saved.originalPayload,
          "site:maintenance",
        ]);
      const actual = await query(
        "SELECT payload FROM task_sync_state WHERE id=?",
        ["site:maintenance"],
      );
      if ((actual.results?.[0]?.payload ?? null) !== saved.originalPayload)
        throw Error("PERSONAL_MAINTENANCE_RESTORE_FAILED");
    } catch (error) {
      await maintenance(query, true);
      throw error;
    }
    return { ...result, maintenance: "disabled", maintenancePreserved: true };
  }
  return result;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const mode = process.argv[2];
    const result = await runPersonalReleaseWorkflow({
      mode,
      expectedSha: process.env.EXPECTED_RELEASE_SHA,
    });
    if (mode === "preflight" && process.env.PERSONAL_PREFLIGHT_OUTPUT)
      fs.writeFileSync(
        process.env.PERSONAL_PREFLIGHT_OUTPUT,
        JSON.stringify(result, null, 2) + "\n",
        { mode: 0o600 },
      );
    console.log(
      JSON.stringify(result, null, mode === "preflight" ? 2 : undefined),
    );
  } catch {
    console.error(JSON.stringify(personalWorkflowFailure()));
    process.exitCode = 1;
  }
}
