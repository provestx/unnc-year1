import { execFileSync } from "node:child_process";

// Only release orchestration and its tests may differ. Never equate two
// arbitrary commits or replace the Worker's recorded source identity.
const allowed = new Set([
  ".github/workflows/publish-site.yml",
  "90-System/workbench/scripts/large-closed-source.mjs",
  "90-System/workbench/scripts/large-container-inventory.mjs",
  "90-System/workbench/scripts/large-release-cloudflare-adapter.mjs",
  "90-System/workbench/scripts/release-safe-diagnostics.mjs",
  "90-System/workbench/scripts/release-backup.mjs",
  "90-System/workbench/scripts/run-large-provision-release.mjs",
  "90-System/workbench/scripts/large-upload-0024-workflow.mjs",
  "90-System/workbench/scripts/large-activation-preflight.mjs",
  "90-System/workbench/scripts/run-large-activation-release.mjs",
  "90-System/workbench/scripts/run-large-health-release.mjs",
  "90-System/workbench/tests/large-closed-source.mjs",
  "90-System/workbench/tests/large-container-inventory.mjs",
  "90-System/workbench/tests/large-provision-release.mjs",
  "90-System/workbench/tests/large-release-cloudflare-adapter.mjs",
  "90-System/workbench/tests/release-safe-diagnostics.mjs",
  "90-System/workbench/tests/large-migration-workflow.mjs",
  "90-System/workbench/tests/large-activation-release.mjs",
  "90-System/workbench/tests/large-health-release.mjs",
]);

export function closedWorkerSource(
  checkpoint,
  releaseSha,
  { run = execFileSync } = {},
) {
  const old = checkpoint?.sourceSha;
  if (
    !/^[a-f0-9]{40}$/.test(old ?? "") ||
    !/^[a-f0-9]{40}$/.test(releaseSha ?? "")
  )
    throw Error("Closed source identity unavailable");
  if (old === releaseSha) return old;
  const recovery = checkpoint?.rejectedContainerRecovery,
    prior = recovery?.priorCheckpoint;
  if (
    recovery?.status !== 400 ||
    recovery.recoverySourceSha !== releaseSha ||
    !/^[1-9][0-9]*$/.test(recovery.recoveryRunId ?? "") ||
    prior?.phase !== "container-create-starting" ||
    prior.sourceSha !== old ||
    !/^[a-f0-9]{64}$/.test(recovery.reconstructedRequestSha256 ?? "") ||
    recovery.originalRequestHashRecorded !==
      (prior.requestSha256 !== undefined) ||
    recovery.requestEvidenceMethod !==
      (prior.requestSha256 === undefined
        ? "legacy-source-reconstruction"
        : "recorded-hash") ||
    (prior.requestSha256 !== undefined &&
      prior.requestSha256 !== recovery.reconstructedRequestSha256) ||
    prior.candidateVersionId !== checkpoint.candidateVersionId ||
    prior.kind !== "pdf" ||
    prior.name !== "unnc-study-large-pdf"
  )
    throw Error("Closed source recovery identity unavailable");
  let names;
  try {
    run("git", ["merge-base", "--is-ancestor", old, releaseSha], {
      stdio: "ignore",
    });
    names = run("git", ["diff", "--name-only", "-z", old, releaseSha, "--"], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    throw Error("Closed source history unavailable");
  }
  if (names.some((name) => !allowed.has(name)))
    throw Error("Closed Worker source inputs changed");
  return old;
}
