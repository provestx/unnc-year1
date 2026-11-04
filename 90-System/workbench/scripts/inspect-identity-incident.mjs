// Read-only diagnosis for the uploaded-but-unconfirmed identity repair.
// This does not provide a traffic-selection or maintenance-opening authority.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { requireDispatch } from "./release-backup.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
} from "./release-retained-upload.mjs";
import { candidateConfiguration } from "./release-candidate-config.mjs";
import { d1 } from "../../cloud-backup/cloud-api.mjs";

export const incident = Object.freeze({
  source: "74bda939bb8d4dbd80f318d80322a6f7218fea42",
  tree: "4b550dce18905e91ad36c567eb6b48bc28309782",
  execution: "e0e7b646-7175-430d-810f-14e46d1f0111",
  packageSha256:
    "48dc57986049a6f4e949366845a4a06413f775d0eb525917f879e57dc95cffa0",
  manifestSha256:
    "5fc93002ab178a8b2b6af2fac5cbaffff2b27ae6f48cc5a3a48ed0e3e7f92588",
  previous: "aeae5d6e-18d1-4bd8-8355-602682b6ae9a",
  candidate: "48b651ee-cb22-4a4e-bbbd-a0a7d846560f",
});
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function reviewBindingStatus(active, candidate, source) {
  const names = [
    "MODEL_PROVIDER",
    "OPENAI_MODEL_REVIEW_ID",
    "OPENAI_REVIEW_SOURCE_REVISION",
  ];
  const read = (version, name) => {
    const matches = version?.resources?.bindings?.filter(
      (binding) => binding.name === name,
    );
    if (
      !matches ||
      matches.length !== 1 ||
      matches[0].type !== "plain_text" ||
      typeof matches[0].text !== "string" ||
      !matches[0].text
    )
      throw Error("Model binding identity is unconfirmed");
    return matches[0].text;
  };
  const before = names.map((name) => read(active, name));
  const after = names.map((name) => read(candidate, name));
  if (
    before.some((value, index) => value !== after[index]) ||
    after[0] !== "openai"
  )
    throw Error("Model bindings changed");
  return { reviewRevisionMatchesCandidateSource: after[2] === source };
}

export async function inspectIdentityIncident({
  readActive,
  readCandidate,
  readMaintenance,
  compareConfiguration,
  packageFile,
  manifestFile,
  expected = incident,
}) {
  if (Boolean(packageFile) !== Boolean(manifestFile))
    throw Error("Both original build files are required");
  let build = "not-available";
  if (packageFile && manifestFile) {
    const [archive, manifest] = await Promise.all([
      readFile(packageFile),
      readFile(manifestFile),
    ]);
    let receipt;
    try {
      receipt = JSON.parse(manifest);
    } catch {
      throw Error("Original build receipt is invalid");
    }
    if (
      hash(archive) !== expected.packageSha256 ||
      receipt.archiveSha256 !== expected.packageSha256 ||
      receipt.actualCheckout !== expected.source ||
      receipt.gitTree !== expected.tree ||
      receipt.executionId !== expected.execution ||
      !receipt.buildHashes ||
      hash(JSON.stringify(receipt.buildHashes)) !== expected.manifestSha256 ||
      receipt.buildManifestSha256 !== expected.manifestSha256
    )
      throw Error("Original build byte hashes differ");
    build = "archive-and-receipt-match";
  }
  const active = await readActive();
  if (active.id !== expected.previous)
    throw Error("Previous version is not the sole active version");
  const candidate = await readCandidate(expected.candidate);
  if (
    candidate.id !== expected.candidate ||
    candidate.annotations?.["workers/message"] !==
    `UNNC Study 1.1 ${expected.source}`
  )
    throw Error("Candidate source annotation differs");
  const configuration = await compareConfiguration(active.version, candidate);
  if (!configuration) throw Error("Candidate configuration is unconfirmed");
  const model = reviewBindingStatus(active.version, candidate, expected.source);
  const state = await readMaintenance();
  if (state !== true) throw Error("Maintenance is not confirmed enabled");
  if ((await readActive()).id !== expected.previous)
    throw Error("Active version changed during inspection");
  return {
    build,
    candidateMetadata: "matched",
    modelBindingsUnchanged: true,
    ...model,
    maintenance: "enabled",
    // An uploader-controlled annotation and an independently supplied build
    // digest do not themselves prove the candidate's actual module bytes.
    candidateBytesToBuild: "not-independently-verified",
    trafficSelectionAuthorized: false,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  requireDispatch();
  if (process.env.GITHUB_REPOSITORY !== "provestx/unnc-year1")
    throw Error("Wrong repository");
  const result = await inspectIdentityIncident({
    readActive: readActiveVersion,
    readCandidate: readUploadedCandidate,
    compareConfiguration: (active, candidate) =>
      candidateConfiguration(active, candidate).valid,
    readMaintenance: async () => {
      const row = await d1("SELECT payload FROM task_sync_state WHERE id=?", [
        "site:maintenance",
      ]);
      if (!Array.isArray(row.results) || row.results.length !== 1) return null;
      try {
        return JSON.parse(row.results[0].payload).enabled;
      } catch {
        return null;
      }
    },
  });
  console.log(JSON.stringify(result));
}
