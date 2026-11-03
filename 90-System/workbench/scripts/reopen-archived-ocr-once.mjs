// Exact release recovery: read back the selected version before reopening.
import { execFileSync } from "node:child_process";
import { requireDispatch } from "./release-backup.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { readOnlyReleaseSmoke } from "./release-smoke.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
const release = "91ab99eb6fe0c82d006f395764c4d64097f62314";
const version = "78a627b3-8fb5-4bde-9a5d-10a4f5dc8045";
requireDispatch();
if (
  process.env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
  !/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? "") ||
  !/^publish-[0-9]+-[0-9]+$/.test(process.env.UNNC_LEASE_OWNER ?? "")
)
  throw Error("Recovery workflow identity mismatch");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (git("rev-parse", "HEAD") !== process.env.GITHUB_SHA)
  throw Error("Recovery checkout mismatch");
const expectedFiles = [
  ".github/workflows/reopen-archived-ocr-once.yml",
  "90-System/workbench/scripts/reopen-archived-ocr-once.mjs",
]
  .sort()
  .join("\n");
if (
  git("diff", "--name-only", release, "HEAD").split("\n").sort().join("\n") !==
  expectedFiles
)
  throw Error("Recovery scope mismatch");
const assertLease = () => lease("assert", process.env.UNNC_LEASE_OWNER);
const query = async (...args) => {
  await assertLease();
  return d1(...args);
};
const checkActive = async () => {
  const active = await readActiveVersion();
  if (
    active.id !== version ||
    active.version.annotations?.["workers/message"] !==
      `UNNC Study 1.1 ${release}`
  )
    throw Error("Active version mismatch");
};
await assertLease();
await checkActive();
const state = await query("SELECT payload FROM task_sync_state WHERE id=?", [
  "site:maintenance",
]);
if (state.results?.length !== 1) throw Error("Maintenance state unavailable");
const before = JSON.parse(state.results[0].payload);
if (typeof before.enabled !== "boolean")
  throw Error("Maintenance state invalid");
if (before.enabled) {
  await readOnlyReleaseSmoke({
    expectedCommit: release,
    maintenance: true,
    versionOnly: true,
  });
  await checkActive();
  try {
    await setReleaseMaintenance(query, false);
    await readOnlyReleaseSmoke({
      expectedCommit: release,
      maintenance: false,
      versionOnly: true,
    });
    await checkActive();
  } catch (e) {
    await setReleaseMaintenance(query, true);
    throw e;
  }
} else
  await readOnlyReleaseSmoke({
    expectedCommit: release,
    maintenance: false,
    versionOnly: true,
  });
console.log(
  JSON.stringify({
    state: "open-confirmed",
    sourceRevision: release,
    versionId: version,
  }),
);
