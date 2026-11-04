// The caller must save a current D1 backup before invoking this migration.
import { pathToFileURL } from "node:url";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";
import { assertNoUnfinishedLargeRelease } from "./large-release-interlock.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { verifyMain } from "./run-large-provision-release.mjs";

export async function runLargeMigration({
  env = process.env,
  active = readActiveVersion,
  assertInterlock = assertNoUnfinishedLargeRelease,
  lock = lease,
  database = personalDatabase,
  migrate = migrateLargeUploads,
  verifySource = verifyMain,
} = {}) {
  requireDispatch(env);
  const sourceRevision = env.EXPECTED_RELEASE_SHA,
    owner = env.UNNC_LEASE_OWNER;
  if (
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
    env.GITHUB_SHA !== sourceRevision ||
    !owner ||
    env.GITHUB_RUN_ATTEMPT !== "1"
  )
    throw Error("Exact first-run source and lease required");
  await lock("assert", owner);
  await verifySource(sourceRevision, env);
  await assertInterlock();
  const before = await active();
  const bindings = inspectLargeUploadResourceBindings(before.version);
  if (
    !bindings.bindingsReady ||
    !bindings.switchesDisabled ||
    before.version.annotations?.["workers/message"] !==
      `UNNC Study 1.1 ${sourceRevision}`
  )
    throw Error("Closed candidate not confirmed");
  const db = await database(undefined, { diagnostics: true });
  await lock("assert", owner);
  await verifySource(sourceRevision, env);
  if ((await active()).id !== before.id)
    throw Error("Active candidate changed");
  return migrate(db, { sourceRevision, leaseOwner: owner, requireNew: true });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeMigration()));
  } catch {
    console.error(
      "0024 migration stopped or outcome unconfirmed; inspect the durable receipt before any retry.",
    );
    process.exitCode = 1;
  }
}
