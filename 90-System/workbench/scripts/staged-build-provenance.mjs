// Server-only port. The constructor is reserved for an independently reviewed
// build/upload/approval loader, never request JSON, environment flags or tags.
// No production loader or transport is installed by this module.
import { createHash } from "node:crypto";
import { validStateVersion } from "./release-version.mjs";

const verifiers = new WeakMap(),
  bindings = new WeakMap(),
  proofs = new WeakMap();
const sha = /^[a-f0-9]{64}$/,
  commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const target = {
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
};
const types = new Set([
  "application/javascript+module",
  "application/javascript",
  "application/wasm",
  "text/plain",
  "application/octet-stream",
]);
const fail = () => {
  throw new Error(
    "Reviewed staged build proof unavailable or mismatched; release closed",
  );
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
export const stagedEvidenceDigest = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const bytesDigest = (value) => createHash("sha256").update(value).digest("hex");
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function moduleName(value) {
  return (
    typeof value === "string" &&
    value.length <= 240 &&
    /^[A-Za-z0-9_./-]+$/.test(value) &&
    !value.startsWith("/") &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}
function checkManifest(manifest) {
  if (
    !manifest ||
    manifest.schemaVersion !== "unnc-worker-modules-v1" ||
    !moduleName(manifest.entrypoint) ||
    !Array.isArray(manifest.modules) ||
    !manifest.modules.length ||
    manifest.modules.length > 4096
  )
    fail();
  const names = new Set();
  let total = 0;
  for (const row of manifest.modules) {
    if (
      !row ||
      Object.keys(row).sort().join(",") !== "bytes,name,sha256,type" ||
      !moduleName(row.name) ||
      names.has(row.name) ||
      !types.has(row.type) ||
      !sha.test(row.sha256) ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      row.bytes > 64 * 1024 * 1024
    )
      fail();
    names.add(row.name);
    total += row.bytes;
  }
  if (
    total > 128 * 1024 * 1024 ||
    !manifest.modules.some(
      (row) =>
        row.name === manifest.entrypoint &&
        row.type === "application/javascript+module",
    )
  )
    fail();
  return total;
}

export function createReviewedStagedBuildVerifier({
  approval,
  approvedApprovalSha256,
  buildEvidence,
  uploadReceipt,
  artifactManifest,
  readUploadedVersion,
  now = Date.now,
  transportTimeoutMs = 30000,
}) {
  // Snapshot before any asynchronous transport; later caller mutations cannot
  // replace the reviewed tuple, modules, evidence, receipt or expiry.
  let saved;
  try {
    saved = structuredClone({
      approval,
      buildEvidence,
      uploadReceipt,
      artifactManifest,
    });
  } catch {
    fail();
  }
  const a = saved.approval,
    b = saved.buildEvidence,
    u = saved.uploadReceipt;
  const totalBytes = checkManifest(saved.artifactManifest);
  const artifactSha256 = stagedEvidenceDigest(saved.artifactManifest);
  if (
    !a ||
    a.schemaVersion !== "unnc-staged-approval-v1" ||
    a.accountId !== target.accountId ||
    a.workerName !== target.workerName ||
    !uuid.test(a.versionId) ||
    !commit.test(a.sourceCommit) ||
    !validStateVersion(a.version) ||
    !Number.isSafeInteger(a.expiresAt) ||
    !sha.test(approvedApprovalSha256) ||
    stagedEvidenceDigest(a) !== approvedApprovalSha256 ||
    a.artifactManifestSha256 !== artifactSha256 ||
    !sha.test(a.publicManifestSha256) ||
    !sha.test(a.buildEvidenceSha256) ||
    !sha.test(a.uploadReceiptSha256) ||
    typeof readUploadedVersion !== "function" ||
    typeof now !== "function" ||
    !Number.isSafeInteger(transportTimeoutMs) ||
    transportTimeoutMs < 1 ||
    transportTimeoutMs > 30000
  )
    fail();
  if (
    !b ||
    b.schemaVersion !== "unnc-reviewed-build-v1" ||
    b.sourceCommit !== a.sourceCommit ||
    b.version !== a.version ||
    b.cleanCheckout !== true ||
    b.exitCode !== 0 ||
    b.signal !== null ||
    !Array.isArray(b.command) ||
    b.command.join(" ") !== "npm run build" ||
    !sha.test(b.lockSha256) ||
    !sha.test(b.toolchainSha256) ||
    b.artifactManifestSha256 !== artifactSha256 ||
    b.publicManifestSha256 !== a.publicManifestSha256 ||
    stagedEvidenceDigest(b) !== a.buildEvidenceSha256
  )
    fail();
  if (
    !u ||
    u.schemaVersion !== "unnc-accepted-upload-v1" ||
    u.accepted !== true ||
    u.accountId !== a.accountId ||
    u.workerName !== a.workerName ||
    u.versionId !== a.versionId ||
    u.artifactManifestSha256 !== artifactSha256 ||
    stagedEvidenceDigest(u) !== a.uploadReceiptSha256
  )
    fail();
  const port = Object.freeze({});
  verifiers.set(port, {
    saved: freeze(saved),
    totalBytes,
    readUploadedVersion,
    now,
    transportTimeoutMs,
  });
  assertLive(verifiers.get(port));
  return port;
}

export function bindReviewedStagedBuild(
  verifier,
  { expectedCommit, expectedVersion, stagedVersionId },
) {
  const state = verifiers.get(verifier),
    a = state?.saved.approval;
  if (
    !state ||
    expectedCommit !== a.sourceCommit ||
    expectedVersion !== a.version ||
    stagedVersionId !== a.versionId
  )
    fail();
  assertLive(state);
  const binding = Object.freeze({});
  bindings.set(binding, { verifier, state });
  return binding;
}

function assertLive(state) {
  const time = state.now();
  if (!Number.isSafeInteger(time) || time >= state.saved.approval.expiresAt)
    fail();
}

async function withinTransport(state, action) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Staged proof transport timeout"));
    }, state.transportTimeoutMs);
  });
  try {
    return await Promise.race([action(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function uploadedManifest(response, state, signal) {
  if (
    !(response instanceof Response) ||
    !response.ok ||
    response.headers.get("cf-entrypoint") !==
      state.saved.artifactManifest.entrypoint ||
    !/^multipart\/form-data;\s*boundary=/.test(
      response.headers.get("content-type") || "",
    )
  )
    fail();
  // Bound the full response before multipart parsing, including its framing.
  const maxBytes =
    state.totalBytes +
    state.saved.artifactManifest.modules.length * 2048 +
    65536;
  const chunks = [];
  let count = 0;
  if (!response.body) fail();
  const reader = response.body.getReader();
  const aborted = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", aborted, { once: true });
  try {
    for (;;) {
      if (signal.aborted) fail();
      const part = await reader.read();
      if (signal.aborted) fail();
      if (part.done) break;
      count += part.value.byteLength;
      if (count > maxBytes) fail();
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener("abort", aborted);
    await reader.cancel().catch(() => {});
  }
  let form;
  try {
    form = await new Response(Buffer.concat(chunks), {
      headers: { "content-type": response.headers.get("content-type") },
    }).formData();
  } catch {
    fail();
  }
  const names = new Set(),
    modules = [];
  for (const [name, file] of form) {
    if (
      !moduleName(name) ||
      names.has(name) ||
      !(file instanceof File) ||
      file.name !== name ||
      !types.has(file.type)
    )
      fail();
    const approved = state.saved.artifactManifest.modules.find(
      (row) => row.name === name,
    );
    if (
      !approved ||
      file.size !== approved.bytes ||
      file.type !== approved.type
    )
      fail();
    names.add(name);
    modules.push({
      name,
      type: file.type,
      bytes: file.size,
      sha256: bytesDigest(new Uint8Array(await file.arrayBuffer())),
    });
  }
  const ordered = state.saved.artifactManifest.modules.map((row) =>
    modules.find((item) => item.name === row.name),
  );
  if (modules.length !== ordered.length || ordered.some((row) => !row)) fail();
  return {
    schemaVersion: "unnc-worker-modules-v1",
    entrypoint: response.headers.get("cf-entrypoint"),
    modules: ordered,
  };
}

export async function verifyReviewedStagedBuild(
  binding,
  staged,
  { candidateVersionId },
) {
  const bound = bindings.get(binding),
    a = bound?.state.saved.approval;
  if (
    !bound ||
    candidateVersionId !== a.versionId ||
    staged?.accountId !== a.accountId ||
    staged?.workerName !== a.workerName ||
    staged?.candidateBuild?.versionId !== a.versionId ||
    staged.candidateBuild.tag !== a.version ||
    staged.candidateBuild.message !==
      "Approved code-only " + a.version + " " + a.sourceCommit
  )
    fail();
  assertLive(bound.state);
  let actual;
  try {
    actual = await withinTransport(bound.state, async (signal) => {
      const response = await bound.state.readUploadedVersion(
        freeze({
          accountId: a.accountId,
          workerName: a.workerName,
          versionId: a.versionId,
        }),
        { signal },
      );
      if (signal.aborted) fail();
      return uploadedManifest(response, bound.state, signal);
    });
  } catch {
    fail();
  }
  if (stagedEvidenceDigest(actual) !== a.artifactManifestSha256) fail();
  assertLive(bound.state);
  const proof = Object.freeze({});
  proofs.set(proof, { binding, candidateVersionId });
  return proof;
}

export function assertReviewedStagedBuildCurrent(
  binding,
  proof,
  { candidateVersionId },
) {
  const bound = bindings.get(binding),
    p = proofs.get(proof);
  if (
    !bound ||
    !p ||
    p.binding !== binding ||
    p.candidateVersionId !== candidateVersionId ||
    candidateVersionId !== bound.state.saved.approval.versionId ||
    verifiers.get(bound.verifier) !== bound.state
  )
    fail();
  assertLive(bound.state);
}
