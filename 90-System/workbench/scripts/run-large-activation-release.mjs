// Coordinated activation. External writes are journaled before dispatch and
// are never retried automatically after an uncertain response.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import {
  cloudflare,
  requireDispatch,
  releaseConfig,
  workerName,
  productionOrigin,
} from "./release-backup.mjs";
import { verifyMain } from "./run-large-provision-release.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import { checkLargeActivation } from "./large-activation-preflight.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { verifyLargeContainerApplications } from "./large-release-cloudflare-adapter.mjs";
import { runLargePrivateHealth } from "./run-large-private-health.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
  selectVersion,
  serializeRetained,
} from "./release-retained-upload.mjs";
import { serializeLargeActivation } from "./serialize-large-activation.mjs";
import {
  compareLargeUploadBindingTransition,
  inspectLargeUploadResourceBindings,
} from "./large-upload-resource-check.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const flags = new Set([
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
]);
export function validateActivatedCandidate(before, after, sha) {
  const cmp = compareLargeUploadBindingTransition(before, after);
  const ready = inspectLargeUploadResourceBindings(after);
  const old = before.resources.bindings,
    next = after.resources.bindings;
  const preserved = old
    .filter((x) => !flags.has(x.name))
    .every((x) => {
      const y = next.find((row) => row.name === x.name);
      return (
        y?.type === x.type && (x.type !== "plain_text" || y.text === x.text)
      );
    });
  const assets = (v) => v.resources.script_runtime?.assets;
  const retained = (v) =>
    Object.fromEntries(
      Object.entries(assets(v) ?? {}).filter(
        ([k]) => !["raw_run_worker_first", "run_worker_first"].includes(k),
      ),
    );
  if (
    !cmp.noUnexpectedAdditions ||
    !cmp.existingNamesAndTypesRetained ||
    !cmp.knownResourceCoordinatesRetained ||
    !ready.workerMetadataReady ||
    !preserved ||
    !assets(before) ||
    !assets(after) ||
    !isDeepStrictEqual(retained(before), retained(after)) ||
    !(
      assets(after).run_worker_first === true ||
      assets(after).raw_run_worker_first === true
    ) ||
    after.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
  )
    throw Error("Activation candidate readback differs from closed baseline");
}

async function prepare({ active, sha }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-activation-build-"));
  try {
    fs.cpSync("dist/server", path.join(dir, "server"), { recursive: true });
    fs.cpSync("dist/client", path.join(dir, "client"), { recursive: true });
    const retained = await serializeRetained({
      active,
      sha,
      configPath: path.join(dir, "server/wrangler.json"),
      preserveMaintenance: true,
    });
    return await serializeLargeActivation({ retained, active, sha });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runLargeActivation({
  env = process.env,
  query = d1,
  lock = lease,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  verifySource = (sha) => verifyMain(sha, env),
  readActive = readActiveVersion,
  dbFactory = personalDatabase,
  migration = migrateLargeUploads,
  verifyApps = verifyLargeContainerApplications,
  health = runLargePrivateHealth,
  build = prepare,
  post = (artifact) =>
    cloudflare(
      `/workers/scripts/${workerName}/versions?bindings_inherit=strict`,
      {
        method: "POST",
        body: artifact.bytes,
        headers: { "Content-Type": artifact.contentType },
      },
    ),
  readCandidate = readUploadedCandidate,
  select = selectVersion,
  request = fetch,
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sha ||
    checkout() !== sha ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !env.GH_TOKEN
  )
    throw Error("Exact reviewed first-run source required");
  const owner = `large-activation:${randomUUID()}`;
  const acquired = await lock("acquire", owner);
  if (!acquired.held) throw Error("Shared lease unavailable");
  const assertLease = () => lock("assert", owner);
  const readCheckpoint = async () => {
    const result = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [largeReleaseCheckpointKey],
    );
    if (result?.results?.length !== 1)
      throw Error("Large checkpoint unavailable");
    return JSON.parse(result.results[0].payload);
  };
  const update = async (previous, change) => {
    const old = JSON.stringify(previous),
      next = { ...previous, ...change };
    const payload = JSON.stringify(next);
    await query(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [payload, largeReleaseCheckpointKey, old, owner],
    );
    if (!isDeepStrictEqual(await readCheckpoint(), next))
      throw Error("Activation checkpoint changed");
    return next;
  };
  let dir;
  try {
    const db = await dbFactory(undefined, { diagnostics: true });
    const readMigration = () =>
      migration(db, { leaseOwner: owner, sourceRevision: sha, readOnly: true });
    const preflight = () =>
      checkLargeActivation({
        sha,
        assertLease,
        verifySource,
        readActive,
        readCheckpoint,
        readMigration,
        verifyApps,
        checkHealth: health,
      });
    const proof = await preflight();
    const before = await readActive(),
      checkpoint = await readCheckpoint();
    if (before.id !== proof.activeVersionId)
      throw Error("Active version changed");
    const artifact = await build({ active: before, sha });
    if (
      artifact?.deployable !== false ||
      artifact.activeVersionId !== before.id ||
      !(artifact.bytes instanceof Uint8Array) ||
      !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
        artifact.contentType ?? "",
      )
    )
      throw Error("Activation artifact invalid");
    await preflight();
    let state = await update(checkpoint, {
      phase: "activation-upload-starting",
      activationOwner: owner,
      activationRunId: env.GITHUB_RUN_ID,
    });
    await assertLease();
    const uploaded = await post(artifact);
    if (!uuid.test(uploaded?.id ?? ""))
      throw Error("Activation upload outcome unconfirmed");
    state = await update(state, {
      phase: "activation-uploaded",
      activationVersionId: uploaded.id,
    });
    const candidate = await readCandidate(uploaded.id);
    validateActivatedCandidate(before.version, candidate, sha);
    await assertLease();
    await verifySource(sha);
    const current = await readActive();
    if (
      current.id !== before.id ||
      !isDeepStrictEqual(current.version.resources, before.version.resources)
    )
      throw Error("Active baseline changed");
    await readMigration();
    await verifyApps({
      version: before.version,
      images: checkpoint.images,
      applications: checkpoint.applications,
    });
    const ready = await health();
    if (
      ready?.allPrivateContainersReady !== true ||
      ready.uploadEnabled !== false ||
      ready.fullUploadVerified !== false
    )
      throw Error("Container health unconfirmed");
    await assertLease();
    await verifySource(sha);
    const selectionBaseline = await readActive();
    if (
      selectionBaseline.id !== before.id ||
      !isDeepStrictEqual(
        selectionBaseline.version.resources,
        before.version.resources,
      )
    )
      throw Error("Active baseline changed before selection");
    state = await update(state, { phase: "activation-selection-starting" });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-activation-select-"));
    try {
      await select(uploaded.id, releaseConfig(dir));
    } catch {
      /* resolve through readback */
    }
    const selected = await readActive();
    if (selected.id !== uploaded.id)
      throw Error("Activation selection outcome unconfirmed");
    validateActivatedCandidate(before.version, selected.version, sha);
    const homepage = await request(productionOrigin + "/", {
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    if (homepage.status !== 200) throw Error("Activated homepage unavailable");
    await assertLease();
    await update(state, { phase: "activation-verified" });
    return {
      sourceSha: sha,
      candidateVersionId: uploaded.id,
      featureEnabled: true,
      fullUploadVerified: false,
    };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await lock("release", owner);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeActivation()));
  } catch {
    console.error(
      "Activation stopped or outcome uncertain. Reconcile checkpoint and active version before retrying; no automatic rollback was attempted.",
    );
    process.exitCode = 1;
  }
}
