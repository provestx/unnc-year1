// Fixed release: existing Time Travel + one export/local replay, exact0013 and tested publish.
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
import { inspectPersonalReleasePrerequisites } from "./personal-release-preflight.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const contextName = "personal-context.json";
const selection = {
  resourceId: target.databaseId,
  configuration: {
    account_id: target.accountId,
    d1_databases: [
      {
        binding: "DB",
        database_id: target.databaseId,
        database_name: target.databaseName,
      },
    ],
  },
};
// Existing credential helper and the original production DB only. No restore writes.
export async function personalDatabase(
  read = cloudflare,
  { diagnostics = false } = {},
) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${target.accountId}`;
  const endpoint = `${base}/d1/database/${target.databaseId}`;
  const request = createReviewedD1JsonRequest({
    target: selection,
    production: true,
    diagnostics,
    send: async (url, init) => {
      if (![endpoint, endpoint + "/query"].includes(url))
        throw Error("PERSONAL_TARGET_MISMATCH");
      const result = await read(url.slice(base.length), init);
      return { ok: true, json: async () => ({ success: true, result }) };
    },
  });
  return createReviewedMigrationDatabase({
    target: selection,
    production: true,
    request,
    diagnostics,
  });
}
export async function exportedSnapshot(file) {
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
    ![
      "preflight",
      "prepare",
      "publish",
      "resume",
      "large-prepare",
      "large-images",
      "large-candidate",
      "large-containers",
      "large-select",
      "large-health",
    ].includes(mode)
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
  snapshot = migrationDataSnapshot,
  exportSnapshot = exportedSnapshot,
  studyLease = lease,
  maintenance = setReleaseMaintenance,
  runner = createPersonalMigrationRunner,
  publish = publishRelease,
  verifyBuild = verifyTestedBuild,
  verifyMain = verifiedReleaseSource,
  verifyOriginalRun,
  uploadLargeCandidate,
  stageLargeImages,
  createLargeContainers,
  readLargeCandidate,
  readActiveForLarge,
  runLargeHealth,
  selectLargeCandidate,
  verifyLargeApplications,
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
  if (mode === "resume") {
    const { resumePersonalDeployment } =
      await import("./personal-release-resume.mjs");
    return resumePersonalDeployment({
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
      verifyMain: verifyMain === verifiedReleaseSource ? undefined : verifyMain,
      verifyArtifact: verifyBuild,
      verifyOriginalRun,
    });
  }
  if (mode === "large-prepare") {
    if (fs.existsSync(contextFile))
      throw Error("PERSONAL_PREPARATION_ALREADY_EXISTS");
    const db = await database(read),
      query = (sql, params = []) =>
        db
          .prepare(sql)
          .bind(...params)
          .all();
    await studyLease("assert", owner, { query });
    const recovery = JSON.parse(
      fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
    );
    if (
      recovery.databaseId !== target.databaseId ||
      recovery.sha !== expectedSha ||
      typeof recovery.recovery?.bookmark !== "string" ||
      !recovery.recovery.bookmark ||
      !fs.statSync(file).size
    )
      throw Error("PERSONAL_BACKUP_IDENTITY_MISMATCH");
    const context = {
      ...source,
      contextVersion: 2,
      phase: "prepared",
      buildHash,
      runId,
      lease: { owner, runId },
      recovery: { artifactSha256: digest(fs.readFileSync(file)) },
    };
    fs.writeFileSync(contextFile, JSON.stringify(context) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    return {
      status: "large-candidate-prepared",
      sourceRevision: source.sha,
      featureEnabled: false,
    };
  }
  if (mode === "prepare") {
    if (fs.existsSync(contextFile) || fs.existsSync(file))
      throw Error("PERSONAL_PREPARATION_ALREADY_EXISTS");
    const checks = await inspectPersonalReleasePrerequisites({ read });
    if (!checks.observationsComplete) throw Error("PERSONAL_RESOURCE_MISMATCH");
    const db = await database(read),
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
    const replayedSnapshotHash = migrationDigest(await exportSnapshot(file));
    if (
      migrationDigest(await snapshot(db)) !== snapshotHash ||
      replayedSnapshotHash !== snapshotHash
    )
      throw Error("PERSONAL_BACKUP_SOURCE_CHANGED");
    const context = {
      ...source,
      contextVersion: 2,
      phase: "prepared",
      buildHash,
      runId,
      originalPayload,
      lease: { owner, expiresAt: held.expiresAt, runId },
      recovery: {
        databaseId: target.databaseId,
        method: "time-travel-export-local-replay-v1",
        bookmark: recovery.recovery.bookmark,
        artifactSha256: digest(fs.readFileSync(file)),
        snapshotHash,
        replayedSnapshotHash,
        cloudImportRehearsed: false,
        restBatchRollbackProven: false,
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
      cloudImportRehearsed: false,
      restBatchRollbackProven: false,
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
  const db = await database(read),
    query = (sql, params = []) =>
      db
        .prepare(sql)
        .bind(...params)
        .all();
  await studyLease("assert", owner, { query });
  // Reuse the existing private context file and artifact handling. A candidate
  // is upload-only: it must not enter the migration or traffic-selection path.
  const checkpoint = async (update) => {
    Object.assign(saved, update);
    const temporary = contextFile + ".next";
    fs.writeFileSync(temporary, JSON.stringify(saved) + "\n", { mode: 0o600 });
    fs.renameSync(temporary, contextFile);
  };
  if (mode === "large-images") {
    if (saved.phase !== "prepared")
      throw Error("PERSONAL_LARGE_IMAGES_ALREADY_STARTED");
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
    const stage =
      stageLargeImages ??
      (await import("./stage-large-container-images.mjs"))
        .stageLargeContainerImages;
    const result = await stage({
      env,
      collectDigests: true,
      checkpoint,
      assertLease: async () => {
        await studyLease("assert", owner, { query });
      },
    });
    if (
      result?.sourceSha !== source.mainSha ||
      result.imageCommandsCompleted !== true ||
      result.workerDeployed !== false ||
      result.featureSwitchChanged !== false ||
      !result.images ||
      Object.keys(result.images).sort().join(",") !== "image,office,pdf"
    )
      throw Error("PERSONAL_LARGE_IMAGES_UNCONFIRMED");
    await checkpoint({
      phase: "images-staged",
      imageSourceSha: source.mainSha,
      imageSourceTree: source.tree,
      images: result.images,
    });
    return {
      status: "images-staged",
      sourceRevision: source.sha,
      registryReadbackVerified: false,
      featureEnabled: false,
    };
  }
  if (mode === "large-candidate") {
    if (!["prepared", "images-staged"].includes(saved.phase))
      throw Error("PERSONAL_LARGE_CANDIDATE_ALREADY_STARTED");
    const verifySource = async (requestedSha) => {
      if (requestedSha !== source.sha)
        throw Error("PERSONAL_REMOTE_SOURCE_CHANGED");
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
    };
    const upload =
      uploadLargeCandidate ??
      (await import("./large-release-cloudflare-adapter.mjs"))
        .uploadLargeWorkerInCoordinatedRelease;
    const result = await upload({
      sha: source.sha,
      env,
      read,
      verifySource,
      checkpoint,
    });
    if (
      !result ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
        result.candidateVersionId ?? "",
      ) ||
      result.featureEnabled !== false ||
      result.containerHealthVerified !== false ||
      result.trafficSelected !== false
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    return {
      status: "candidate-bindings-verified",
      candidateVersionId: result.candidateVersionId,
      sourceRevision: source.sha,
      trafficSelected: false,
      featureEnabled: false,
      containerHealthVerified: false,
    };
  }
  if (mode === "large-containers") {
    const versionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
    if (
      saved.phase !== "candidate-bindings-verified" ||
      !versionId.test(saved.candidateVersionId ?? "") ||
      !versionId.test(saved.activeVersionId ?? "")
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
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
    const { readActiveVersion, readUploadedCandidate } =
      await import("./release-retained-upload.mjs");
    const { compareLargeUploadBindingTransition } =
      await import("./large-upload-resource-check.mjs");
    const active = await (
      readActiveForLarge ?? (() => readActiveVersion(read))
    )();
    const candidate = await (
      readLargeCandidate ?? ((id) => readUploadedCandidate(id, { read }))
    )(saved.candidateVersionId);
    if (
      active.id !== saved.activeVersionId ||
      candidate.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${source.sha}`
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    const comparison = compareLargeUploadBindingTransition(
      active.version,
      candidate,
    );
    if (
      !comparison.noUnexpectedAdditions ||
      !comparison.existingNamesAndTypesRetained ||
      !comparison.knownResourceCoordinatesRetained ||
      !comparison.bindingsReady ||
      !comparison.switchesDisabled
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    const create =
      createLargeContainers ??
      (await import("./large-release-cloudflare-adapter.mjs"))
        .createLargeContainerApplications;
    if (
      saved.imageSourceSha !== source.mainSha ||
      saved.imageSourceTree !== source.tree ||
      !saved.images
    )
      throw Error("PERSONAL_LARGE_IMAGES_UNCONFIRMED");
    const images = saved.images;
    const result = await create({
      env,
      version: candidate,
      images,
      read,
      checkpoint,
      assertLease: async () => {
        await studyLease("assert", owner, { query });
      },
    });
    if (
      !Array.isArray(result?.applications) ||
      result.applications.length !== 3 ||
      result.featureEnabled !== false ||
      result.readyVerified !== false
    )
      throw Error("PERSONAL_LARGE_CONTAINERS_UNCONFIRMED");
    await checkpoint({
      phase: "container-applications-verified",
      applications: result.applications,
    });
    return {
      status: "container-applications-verified",
      featureEnabled: false,
      containerHealthVerified: false,
      trafficSelected: false,
    };
  }
  if (mode === "large-health") {
    if (
      saved.phase !== "closed-candidate-selected" ||
      !Array.isArray(saved.applications) ||
      saved.applications.length !== 3
    )
      throw Error("PERSONAL_LARGE_CONTAINERS_UNCONFIRMED");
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
    const { readActiveVersion } = await import("./release-retained-upload.mjs");
    const { inspectLargeUploadResourceBindings } =
      await import("./large-upload-resource-check.mjs");
    const active = await (
      readActiveForLarge ?? (() => readActiveVersion(read))
    )();
    const check = inspectLargeUploadResourceBindings(active.version);
    if (
      active.id !== saved.candidateVersionId ||
      active.version.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${source.sha}` ||
      !check.bindingsReady ||
      !check.switchesDisabled
    )
      throw Error("PERSONAL_LARGE_ACTIVE_CANDIDATE_UNCONFIRMED");
    await checkpoint({ phase: "container-health-starting" });
    await studyLease("assert", owner, { query });
    const runHealth =
      runLargeHealth ??
      (await import("./run-large-private-health.mjs")).runLargePrivateHealth;
    const result = await runHealth();
    if (
      result?.allPrivateContainersReady !== true ||
      result.uploadEnabled !== false ||
      result.fullUploadVerified !== false
    )
      throw Error("PERSONAL_LARGE_HEALTH_UNCONFIRMED");
    await checkpoint({ phase: "container-health-verified" });
    return {
      status: "container-health-verified",
      featureEnabled: false,
      fullUploadVerified: false,
    };
  }
  if (mode === "large-select") {
    if (
      saved.phase !== "container-applications-verified" ||
      !Array.isArray(saved.applications) ||
      saved.applications.length !== 3 ||
      saved.imageSourceSha !== source.mainSha ||
      saved.imageSourceTree !== source.tree ||
      !saved.images
    )
      throw Error("PERSONAL_LARGE_CONTAINERS_UNCONFIRMED");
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
    const { readActiveVersion, readUploadedCandidate, selectVersion } =
      await import("./release-retained-upload.mjs");
    const { releaseConfig } = await import("./release-backup.mjs");
    const { compareLargeUploadBindingTransition } =
      await import("./large-upload-resource-check.mjs");
    const activeReader = readActiveForLarge ?? (() => readActiveVersion(read));
    const active = await activeReader();
    const candidate = await (
      readLargeCandidate ?? ((id) => readUploadedCandidate(id, { read }))
    )(saved.candidateVersionId);
    if (
      active.id !== saved.activeVersionId ||
      candidate.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${source.sha}`
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    const compared = compareLargeUploadBindingTransition(
      active.version,
      candidate,
    );
    if (
      !compared.noUnexpectedAdditions ||
      !compared.existingNamesAndTypesRetained ||
      !compared.knownResourceCoordinatesRetained ||
      !compared.bindingsReady ||
      !compared.switchesDisabled
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    const originalAssets = active.version.resources.script_runtime?.assets,
      newAssets = candidate.resources.script_runtime?.assets;
    const retained = (assets) =>
      Object.fromEntries(
        Object.entries(assets).filter(
          ([key]) =>
            !["run_worker_first", "raw_run_worker_first"].includes(key),
        ),
      );
    if (
      !originalAssets ||
      !newAssets ||
      digest(JSON.stringify(retained(originalAssets))) !==
        digest(JSON.stringify(retained(newAssets))) ||
      !(
        newAssets.run_worker_first === true ||
        newAssets.raw_run_worker_first === true
      )
    )
      throw Error("PERSONAL_LARGE_CANDIDATE_UNCONFIRMED");
    const verifyApplications =
      verifyLargeApplications ??
      (await import("./large-release-cloudflare-adapter.mjs"))
        .verifyLargeContainerApplications;
    await verifyApplications({
      version: candidate,
      images: saved.images,
      applications: saved.applications,
      read,
    });
    await studyLease("assert", owner, { query });
    await checkpoint({ phase: "closed-selection-starting" });
    const select =
      selectLargeCandidate ??
      ((id) =>
        selectVersion(
          id,
          releaseConfig(path.join(directory, "large-selection")),
        ));
    try {
      await select(saved.candidateVersionId);
    } catch {
      /* Resolve a lost response by reading the active version once. */
    }
    const selected = await activeReader();
    if (selected.id !== saved.candidateVersionId)
      throw Error("PERSONAL_LARGE_SELECTION_UNCONFIRMED");
    await checkpoint({ phase: "closed-candidate-selected" });
    return {
      status: "closed-candidate-selected",
      featureEnabled: false,
      healthVerified: false,
    };
  }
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
  await checkpoint({ phase: "migration-started", validation: promoted });
  const receipt = await migration.apply();
  await checkpoint({ phase: "migration-confirmed", migrationReceipt: receipt });
  const result = await publish({
    ...source,
    backupDirectory: directory,
    checkpoint,
    query,
    readOnly: true,
    reopen: false,
    assertLease: async () => {
      await studyLease("renew", owner, { query });
    },
  });
  await checkpoint({ phase: "publication-verified", publication: result });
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
    return {
      ...result,
      maintenance: "disabled",
      maintenancePreserved: true,
      cloudImportRehearsed: false,
      restBatchRollbackProven: false,
      productionRpoZeroEstablished: false,
    };
  }
  return {
    ...result,
    cloudImportRehearsed: false,
    restBatchRollbackProven: false,
    productionRpoZeroEstablished: false,
  };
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
    if (mode === "resume" && process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `部署续接完成：source ${result.commit}，main ${result.promotedMainSha}，原运行 ${result.originalRunId}，续接运行 ${result.continuationRunId}；迁移未重放，原备份关联保留；维护 ${result.maintenance}，新租约已释放。\n`,
      );
    console.log(
      JSON.stringify(result, null, mode === "preflight" ? 2 : undefined),
    );
  } catch (error) {
    const failure =
      process.argv[2] === "resume"
        ? {
            ...personalWorkflowFailure(),
            reason: /^PERSONAL_RESUME_[A-Z_]+$/.test(error?.message ?? "")
              ? error.message
              : "PERSONAL_RESUME_NOT_CONFIRMED",
          }
        : personalWorkflowFailure();
    console.error(JSON.stringify(failure));
    if (process.argv[2] === "resume" && process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `部署续接未确认：${failure.reason}；不重放迁移，不自动重复投递，核对本次私有 checkpoint 与活动版本。\n`,
      );
    process.exitCode = 1;
  }
}
