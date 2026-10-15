import { createHash } from "node:crypto";

// Entirely synthetic complete Worker/upload/approval evidence; never production.
export function stagedBuildFixture({
  createVerifier,
  digest,
  versionId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
  sourceCommit = "ab".repeat(20),
  version = "v0.5.12",
  now = () => 1000,
  readUploadedVersion,
} = {}) {
  const bytes = Buffer.from(
      "export default { fetch() { return new Response('synthetic'); } };",
    ),
    entrypoint = "worker.mjs",
    artifactManifest = {
      schemaVersion: "unnc-worker-modules-v1",
      entrypoint,
      modules: [
        {
          name: entrypoint,
          type: "application/javascript+module",
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    },
    artifactManifestSha256 = digest(artifactManifest),
    publicManifestSha256 = "e".repeat(64),
    buildEvidence = {
      schemaVersion: "unnc-reviewed-build-v1",
      sourceCommit,
      version,
      cleanCheckout: true,
      command: ["npm", "run", "build"],
      exitCode: 0,
      signal: null,
      lockSha256: "a".repeat(64),
      toolchainSha256: "b".repeat(64),
      artifactManifestSha256,
      publicManifestSha256,
    },
    uploadReceipt = {
      schemaVersion: "unnc-accepted-upload-v1",
      accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
      workerName: "unncstudy-workbench",
      versionId,
      accepted: true,
      artifactManifestSha256,
    },
    approval = {
      schemaVersion: "unnc-staged-approval-v1",
      accountId: uploadReceipt.accountId,
      workerName: uploadReceipt.workerName,
      versionId,
      sourceCommit,
      version,
      buildEvidenceSha256: digest(buildEvidence),
      uploadReceiptSha256: digest(uploadReceipt),
      artifactManifestSha256,
      publicManifestSha256,
      expiresAt: 100000,
    },
    staged = {
      accountId: approval.accountId,
      workerName: approval.workerName,
      candidateBuild: {
        versionId,
        tag: version,
        message: "Approved code-only " + version + " " + sourceCommit,
      },
    };
  function response({
    payload = bytes,
    type = "application/javascript+module",
    name = entrypoint,
    duplicate = false,
    extra = false,
    missing = false,
    responseEntrypoint = entrypoint,
  } = {}) {
    const form = new FormData();
    if (!missing) form.append(name, new File([payload], name, { type }));
    if (duplicate) form.append(name, new File([payload], name, { type }));
    if (extra)
      form.append(
        "extra.txt",
        new File(["extra"], "extra.txt", { type: "text/plain" }),
      );
    const result = new Response(form);
    result.headers.set("cf-entrypoint", responseEntrypoint);
    return result;
  }
  const params = {
    approval,
    approvedApprovalSha256: digest(approval),
    buildEvidence,
    uploadReceipt,
    artifactManifest,
    now,
    readUploadedVersion: readUploadedVersion || (async () => response()),
  };
  return { params, verifier: createVerifier(params), staged, response, bytes };
}
