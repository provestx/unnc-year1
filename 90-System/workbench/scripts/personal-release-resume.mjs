// Exact historical personal-migration continuation. No SQL replay or workflow trigger.
// This capability stays outside the ordinary publish UI until separately enabled.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assertPersonalDataPreserved } from "./personal-migration-ledger.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
import {
  verifiedContinuationBuild,
  verifiedMainBuild,
} from "./release-ci-status.mjs";
import { verifyTestedBuild } from "./release-tested-build.mjs";
export const verifyPersonalContinuationSource = (options) =>
  options.runAttempt === undefined
    ? verifiedMainBuild(options)
    : verifiedContinuationBuild(options);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const stop = (reason) => {
  throw Error("PERSONAL_RESUME_" + reason);
};
// Lease heartbeats belong to each run; preserve its schema and all application data.
const withoutLease = (snapshot) => ({
  ...snapshot,
  tables: snapshot.tables.filter(
    (table) => table.name !== "study_writer_lease",
  ),
});
export async function verifyOriginalPersonalRun({
  saved,
  env,
  request = fetch,
}) {
  const [id, attempt] = saved.runId.split("-");
  const get = async (route) => {
    const response = await request(
      `https://api.github.com/repos/provestx/unnc-year1/${route}`,
      {
        headers: {
          Authorization: `Bearer ${env.GH_TOKEN}`,
          Accept: "application/vnd.github+json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      },
    );
    if (!response.ok) stop("ORIGINAL_RUN_UNREADABLE");
    return response.json();
  };
  const run = await get(`actions/runs/${id}`);
  if (
    String(run.id) !== id ||
    String(run.run_attempt) !== attempt ||
    ![
      ".github/workflows/publish-site.yml",
      ".github/workflows/resume-personal-release.yml",
    ].includes(run.path) ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.head_sha !== saved.mainSha ||
    run.status !== "completed" ||
    !["failure", "cancelled"].includes(run.conclusion)
  )
    stop("ORIGINAL_RUN_MISMATCH");
  const artifacts = await get(`actions/runs/${id}/artifacts?per_page=100`);
  const matching = artifacts.artifacts?.filter(
    (item) => item.name === `release-backup-${id}`,
  );
  if (
    artifacts.total_count > 100 ||
    matching?.length !== 1 ||
    matching[0].expired ||
    !Number.isSafeInteger(matching[0].id)
  )
    stop("ORIGINAL_ARTIFACT_UNAVAILABLE");
  return {
    runId: id,
    attempt: Number(attempt),
    backupArtifactId: matching[0].id,
  };
}
export async function resumePersonalDeployment({
  source,
  buildHash,
  directory,
  owner,
  runId,
  env,
  root,
  read,
  database,
  snapshot,
  exportSnapshot,
  studyLease,
  maintenance,
  runner,
  publish,
  verifyMain = verifyPersonalContinuationSource,
  verifyArtifact = verifyTestedBuild,
  verifyOriginalRun = verifyOriginalPersonalRun,
}) {
  const contextName =
    env.PERSONAL_RESUME_CONTEXT_FILE ?? "personal-context.json";
  if (
    !/^(?:personal-context|personal-continuation-\d+-\d+)\.json$/.test(
      contextName,
    )
  )
    stop("CONTEXT_PATH");
  const originalFile = path.join(directory, contextName);
  const saved = JSON.parse(fs.readFileSync(originalFile, "utf8"));
  const original = env.PERSONAL_RESUME_RUN_ID;
  if (
    !/^\d+-\d+$/.test(original ?? "") ||
    original === runId ||
    !/^\d+-\d+$/.test(runId ?? "") ||
    owner !== `publish-${runId}` ||
    saved.runId !== original ||
    saved.contextVersion !== 2 ||
    saved.mainSha !== source.mainSha ||
    saved.sha !== source.sha ||
    saved.tree !== source.tree ||
    saved.buildHash !== buildHash ||
    saved.lease?.runId !== original ||
    saved.lease.owner !== `publish-${original}` ||
    saved.recovery?.databaseId !== target.databaseId ||
    saved.recovery.artifactSha256 !==
      hash(fs.readFileSync(path.join(directory, "database.sql"))) ||
    !saved.validation ||
    ![
      "migration-started",
      "migration-confirmed",
      "upload-started",
      "candidate-uploaded",
      "traffic-selection-started",
      "traffic-selected",
      "public-readback-verified",
    ].includes(saved.phase)
  )
    stop("CONTEXT_MISMATCH");
  if (
    [
      "upload-started",
      "candidate-uploaded",
      "traffic-selection-started",
      "traffic-selected",
      "public-readback-verified",
    ].includes(saved.phase) &&
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
      saved.candidateVersionId ?? "",
    )
  )
    stop("UPLOAD_OUTCOME_UNKNOWN");
  if (
    saved.candidateVersionId &&
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
      saved.previousVersionId ?? "",
    )
  )
    stop("PREVIOUS_VERSION_UNCONFIRMED");
  const origin = await verifyOriginalRun({ saved, env });
  const assertQualification = async () => {
    const promoted = await verifyMain(
      {
        sha: source.mainSha,
        repository: env.GITHUB_REPOSITORY,
        token: env.GH_TOKEN,
        runId: saved.validation.runId,
        runAttempt: saved.validation.runAttempt,
      },
      env,
    );
    if (
      promoted.mainSha !== source.mainSha ||
      promoted.sha !== source.sha ||
      promoted.tree !== source.tree ||
      promoted.artifactId !== saved.validation.artifactId ||
      promoted.runId !== saved.validation.runId ||
      promoted.runAttempt !== saved.validation.runAttempt
    )
      stop("CURRENT_QUALIFICATION_CHANGED");
    verifyArtifact({
      sha: source.sha,
      tree: source.tree,
      root,
      evidence: path.join(root, "outputs/release-build/regression/build.json"),
      runId:
        saved.validation.runAttempt === undefined
          ? undefined
          : saved.validation.runId,
      runAttempt: saved.validation.runAttempt,
    });
    return promoted;
  };
  await assertQualification();
  const db = await database(read);
  const query = (sql, params = []) =>
    db
      .prepare(sql)
      .bind(...params)
      .all();
  // Inspect with the historical contract, never with the new lease. inspect is read only.
  const migration = runner({
    db,
    resourceId: target.databaseId,
    sourceRevision: source.sha,
    lease: saved.migrationLease ?? saved.lease,
    recovery: saved.recovery,
  });
  const inspect = async () => {
    const state = await migration
      .inspect()
      .catch(() => stop("MIGRATION_RECEIPT_UNCONFIRMED"));
    if (
      !state.complete ||
      !state.receipt ||
      (saved.migrationReceipt &&
        JSON.stringify(state.receipt) !==
          JSON.stringify(saved.migrationReceipt))
    )
      stop("MIGRATION_RECEIPT_UNCONFIRMED");
    try {
      const before = await exportSnapshot(path.join(directory, "database.sql"));
      assertPersonalDataPreserved(
        withoutLease(before),
        withoutLease(await snapshot(db)),
      );
    } catch {
      stop("DATA_CHANGED_OR_UNCONFIRMED");
    }
    const fk = await query("PRAGMA foreign_key_check");
    if (fk.success !== true || !Array.isArray(fk.results) || fk.results.length)
      stop("FOREIGN_KEYS");
    const maintenance = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:maintenance"],
    );
    if (
      maintenance.success !== true ||
      maintenance.results?.length !== 1 ||
      JSON.parse(maintenance.results[0].payload).enabled !== true
    )
      stop("MAINTENANCE_CHANGED");
    return state.receipt;
  };
  const receipt = await inspect(); // All checks above precede the first write/new lease.
  const resumedFile = path.join(
    directory,
    `personal-continuation-${runId}.json`,
  );
  let context = {
    ...saved,
    originalRunId: saved.originalRunId ?? original,
    migrationLease: saved.migrationLease ?? saved.lease,
    runId,
    origin,
    migrationReceipt: receipt,
    originalLease: saved.lease,
    originalBackup: saved.originalBackup ?? {
      runId: original,
      ...saved.recovery,
    },
  };
  const checkpoint = async (update) => {
    context = { ...context, ...update };
    const temporary = resumedFile + ".next";
    fs.writeFileSync(temporary, JSON.stringify(context) + "\n", {
      mode: 0o600,
    });
    fs.renameSync(temporary, resumedFile);
  };
  let acquired = false;
  try {
    const held = await studyLease("acquire", owner, { query });
    if (
      !held.held ||
      !Number.isSafeInteger(held.expiresAt) ||
      held.expiresAt <= Date.now()
    )
      stop("LEASE_UNAVAILABLE");
    acquired = true;
    if (env.GITHUB_OUTPUT)
      fs.appendFileSync(env.GITHUB_OUTPUT, "lease_acquired=true\n");
    await inspect(); // Recheck application state after exclusive ownership.
    await checkpoint({
      lease: { owner, runId, expiresAt: held.expiresAt },
      phase: "migration-confirmed",
    });
    const result = await publish({
      ...source,
      backupDirectory: directory,
      query,
      readOnly: true,
      reopen: false,
      assertMain: assertQualification,
      resumeCandidate: saved.candidateVersionId,
      previousVersionId: saved.previousVersionId,
      checkpoint,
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
      stop("PUBLICATION_NOT_VERIFIED");
    // Restore only the original exact payload, under the existing explicit reopen policy.
    if (
      env.RELEASE_REOPEN_AFTER_VERIFICATION === "true" &&
      (saved.originalPayload === null ||
        JSON.parse(saved.originalPayload).enabled === false)
    ) {
      await studyLease("assert", owner, { query });
      await assertQualification();
      try {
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
          stop("MAINTENANCE_RESTORE_FAILED");
      } catch (error) {
        await maintenance(query, true);
        throw error;
      }
      result.maintenance = "disabled";
      result.maintenancePreserved = true;
    }
    await checkpoint({ phase: "publication-verified", publication: result });
    return {
      ...result,
      originalRunId: saved.originalRunId ?? original,
      continuationRunId: runId,
      migrationReplayed: false,
      lease: "released",
    };
  } finally {
    if (acquired) await studyLease("release", owner, { query });
  }
}
