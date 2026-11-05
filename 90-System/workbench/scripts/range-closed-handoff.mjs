// Transition a confirmed rejected container attempt to a closed range Worker.
// Every provider write is journaled first; uncertain responses remain blocked.
import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, releaseConfig } from "./release-backup.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import {
  verifyMain,
  verifyRejectedContainerRun,
} from "./run-large-provision-release.mjs";
import { verifyEmptyLargeApplicationInventory } from "./large-container-inventory.mjs";
import { verifyScanCutoverBackup } from "./record-scan-cutover-evidence.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";
import { assertClosedRangeCandidate } from "./serialize-range-activation.mjs";

export async function runRangeClosedHandoff({
  env = process.env,
  query = d1,
  lock = lease,
  verifySource = verifyMain,
  verifyRejected = verifyRejectedContainerRun,
  verifyInventory = verifyEmptyLargeApplicationInventory,
  verifyBackup = verifyScanCutoverBackup,
  readActive = readActiveVersion,
  readCandidate = readUploadedCandidate,
  upload = uploadRetained,
  select = selectVersion,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  config,
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA,
    owner = env.UNNC_LEASE_OWNER,
    runId = env.GITHUB_RUN_ID;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sha ||
    checkout() !== sha ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? "") ||
    typeof config !== "string" ||
    !config
  )
    throw Error("Exact handoff authority required");
  const read = async () => {
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      largeReleaseCheckpointKey,
    ]);
    if (
      row?.results?.length !== 1 ||
      typeof row.results[0].payload !== "string"
    )
      throw Error("Handoff checkpoint unavailable");
    return row.results[0].payload;
  };
  const maintenance = async () => {
    const row = await query(
      "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
    );
    let value;
    try {
      value = JSON.parse(row?.results?.[0]?.payload ?? "null");
    } catch {
      /* fail closed */
    }
    if (value?.enabled !== true) throw Error("Site maintenance unconfirmed");
  };
  const backup = () =>
    verifyBackup({
      env,
      directory: env.RELEASE_BACKUP_DIR,
      artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
      lock,
    });
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  const previous = await read();
  let prior;
  try {
    prior = JSON.parse(previous);
  } catch {
    throw Error("Handoff checkpoint invalid");
  }
  if (
    prior?.phase !== "container-create-rejected" ||
    prior.httpStatus !== 400 ||
    !/^[1-9][0-9]*$/.test(prior.runId ?? "") ||
    !/^[a-f0-9]{40}$/.test(prior.sourceSha ?? "")
  )
    throw Error("Confirmed rejected container checkpoint required");
  await verifyRejected(prior);
  if ((await verifyInventory()) !== true)
    throw Error("Container inventory unconfirmed");
  const before = await readActive();
  if (before.id !== prior.candidateVersionId)
    throw Error("Rejected candidate is no longer active");
  const backupSha256 = await backup();
  if (!/^[a-f0-9]{64}$/.test(backupSha256 ?? ""))
    throw Error("Handoff backup unconfirmed");
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  if (
    !isDeepStrictEqual(await readActive(), before) ||
    (await read()) !== previous
  )
    throw Error("Handoff baseline changed");
  let raw = previous,
    state = {
      phase: "range-handoff-prepared",
      sourceSha: sha,
      activeVersionId: before.id,
      runId,
      owner,
      rangeHandoff: {
        priorCheckpoint: prior,
        backupSha256,
        backupArtifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
      },
    };
  const write = async (next) => {
    const payload = JSON.stringify(next);
    await query(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [payload, largeReleaseCheckpointKey, raw, owner],
    );
    if ((await read()) !== payload) throw Error("Handoff checkpoint changed");
    raw = payload;
    state = next;
  };
  await write(state);
  const candidate = await upload({
    active: before,
    sha,
    prepareRangeBrowser: true,
    preserveMaintenance: true,
    onUploadStarted: async () => {
      await lock("assert", owner);
      await maintenance();
      await backup();
      await write({ ...state, phase: "range-closed-upload-starting" });
    },
    onUploaded: async (id) => {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? ""))
        throw Error("Range candidate id unavailable");
      await write({
        ...state,
        phase: "range-closed-uploaded",
        candidateVersionId: id,
      });
    },
  });
  if (
    candidate !== state.candidateVersionId ||
    state.phase !== "range-closed-uploaded"
  )
    throw Error("Range upload receipt unconfirmed");
  const uploadedVersion = await readCandidate(candidate);
  assertClosedRangeCandidate({ id: candidate, version: uploadedVersion }, sha);
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  await backup();
  if (!isDeepStrictEqual(await readActive(), before))
    throw Error("Handoff active baseline changed");
  await write({ ...state, phase: "range-closed-selection-starting" });
  try {
    await select(candidate, config);
  } catch {
    /* resolve through readback */
  }
  const selected = await readActive();
  if (selected.id !== candidate)
    throw Error("Closed range selection outcome unconfirmed");
  assertClosedRangeCandidate(selected, sha);
  if (!isDeepStrictEqual(selected.version.resources, uploadedVersion.resources))
    throw Error("Closed range selected resources changed");
  await lock("assert", owner);
  await maintenance();
  await write({ ...state, phase: "range-ready" });
  return {
    phase: "range-ready",
    sourceSha: sha,
    candidateVersionId: candidate,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "range-handoff-"));
  try {
    console.log(
      JSON.stringify(
        await runRangeClosedHandoff({ config: releaseConfig(directory) }),
      ),
    );
  } catch {
    console.error(
      "Range handoff stopped; reconcile its checkpoint and active version before any retry.",
    );
    process.exitCode = 1;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
