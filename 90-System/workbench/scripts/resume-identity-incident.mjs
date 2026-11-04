// Incident-specific continuation. Never uploads, never opens maintenance.
// Qualification and build checks are the ordinary release checks; unavailable
// provenance is a hard stop, not a substitute or a fabricated CI receipt.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { lease } from "../../cloud-backup/lease.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { requireDispatch } from "./release-backup.mjs";
import { verifiedReleaseSource } from "./release-ci-status.mjs";
import { verifyTestedBuild } from "./release-tested-build.mjs";
import { publishRelease } from "./release-1-1.mjs";
import {
  readActiveVersion,
  selectVersion,
} from "./release-retained-upload.mjs";
import { incident } from "./inspect-identity-incident.mjs";

export async function qualifyIdentityIncident({
  qualify = verifiedReleaseSource,
  env = process.env,
} = {}) {
  if (
    env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    env.GITHUB_SHA !== incident.source
  )
    throw Error("INCIDENT_SOURCE_NOT_CURRENT_MAIN");
  const result = await qualify({
    sha: incident.source,
    repository: env.GITHUB_REPOSITORY,
    token: env.GH_TOKEN,
  });
  if (
    result.sha !== incident.source ||
    result.tree !== incident.tree ||
    result.mainSha !== incident.source
  )
    throw Error("INCIDENT_RELEASE_QUALIFICATION_MISMATCH");
  return result;
}

export async function resumeIdentityIncident({
  qualification,
  backupDirectory,
  query = d1,
  assertLease,
  active = readActiveVersion,
  select = selectVersion,
  publish = publishRelease,
}) {
  if (
    qualification?.sha !== incident.source ||
    qualification?.tree !== incident.tree ||
    qualification?.mainSha !== incident.source
  )
    throw Error("INCIDENT_RELEASE_QUALIFICATION_MISMATCH");
  const backup = JSON.parse(
    fs.readFileSync(path.join(backupDirectory, "recovery.json"), "utf8"),
  );
  if (
    backup.sha !== incident.source ||
    !backup.recovery?.bookmark ||
    !fs.statSync(path.join(backupDirectory, "database.sql")).size
  )
    throw Error("INCIDENT_BACKUP_UNCONFIRMED");
  const maintenance = async (_query, enabled) => {
    if (enabled !== true)
      throw Error("INCIDENT_MAINTENANCE_MUST_REMAIN_ENABLED");
    await assertLease();
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      "site:maintenance",
    ]);
    if (
      row.results?.length !== 1 ||
      JSON.parse(row.results[0].payload).enabled !== true
    )
      throw Error("INCIDENT_MAINTENANCE_NOT_ENABLED");
  };
  await maintenance(query, true);
  if ((await active()).id !== incident.previous)
    throw Error("INCIDENT_PREVIOUS_VERSION_CHANGED");
  const result = await publish({
    sha: incident.source,
    mainSha: incident.source,
    tree: incident.tree,
    backupDirectory,
    query,
    assertLease,
    readOnly: true,
    reopen: false,
    previousVersionId: incident.previous,
    resumeCandidate: incident.candidate,
    readActive: active,
    maintenance,
    upload: async () => {
      throw Error("INCIDENT_REUPLOAD_FORBIDDEN");
    },
    select: async (id, config) => {
      if (id !== incident.candidate) throw Error("INCIDENT_CANDIDATE_CHANGED");
      await maintenance(query, true);
      if ((await active()).id !== incident.previous)
        throw Error("INCIDENT_PREVIOUS_VERSION_CHANGED");
      await assertLease();
      return select(id, config);
    },
  });
  if (
    result.status !== "published-read-only-verified" ||
    result.maintenance !== "enabled"
  )
    throw Error("INCIDENT_PUBLICATION_NOT_CONFIRMED");
  // The incident's candidate byte-to-CI-artifact link remains unproven.
  return {
    status: "published-byte-provenance-unverified",
    source: incident.source,
    maintenance: result.maintenance,
    candidateBytesToBuild: "not-independently-verified",
    ownerAcceptance: "pending",
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    const qualification = await qualifyIdentityIncident();
    if (process.argv[2] === "--qualify") {
      if (process.env.GITHUB_OUTPUT)
        fs.appendFileSync(
          process.env.GITHUB_OUTPUT,
          `artifact-id=${qualification.artifactId}\nrun-id=${qualification.runId}\n`,
        );
      console.log(
        JSON.stringify({
          qualification: "qualified",
          candidateBytesToBuild: "not-independently-verified",
        }),
      );
    } else {
      verifyTestedBuild({ sha: incident.source, tree: incident.tree });
      const result = await resumeIdentityIncident({
        qualification,
        backupDirectory: process.env.RELEASE_BACKUP_DIR,
        assertLease: async () => lease("renew", process.env.UNNC_LEASE_OWNER),
      });
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(
      `Incident continuation stopped: ${error instanceof Error ? error.message : "UNAVAILABLE"}`,
    );
    process.exitCode = 1;
  }
}
