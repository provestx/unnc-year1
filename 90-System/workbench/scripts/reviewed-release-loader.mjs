// Server composition only. Ports below are trusted readers, never request/env
// adapters. This module installs no production approval source or transport.
import { createHash } from "node:crypto";
import {
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
} from "./staged-build-provenance.mjs";
import { validStateVersion } from "./release-version.mjs";

const loaders = new WeakMap();
const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
});
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const types = new Set([
  "application/javascript+module",
  "application/javascript",
  "application/wasm",
  "text/plain",
  "application/octet-stream",
]);
const limit = 128 * 1024 * 1024;
const fail = () => {
  throw new Error(
    "Reviewed release loader unavailable or mismatched; release closed",
  );
};
const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const clone = (value) => structuredClone(value);
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function keys(value, names) {
  return (
    value && Object.keys(value).sort().join(",") === names.sort().join(",")
  );
}
function name(value) {
  return (
    typeof value === "string" &&
    value.length <= 240 &&
    /^[A-Za-z0-9_./-]+$/.test(value) &&
    !value.startsWith("/") &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}
function bytes(value, maximum) {
  if (!(value instanceof Uint8Array) || value.byteLength > maximum) fail();
  return Buffer.from(value);
}
function live(state, anchor) {
  const time = state.now();
  if (!Number.isSafeInteger(time) || time < 0 || time >= anchor.expiresAt)
    fail();
}
function scopeSnapshot(scope) {
  const saved = clone(scope);
  if (
    !keys(saved, ["expectedCommit", "expectedVersion", "stagedVersionId"]) ||
    !commit.test(saved.expectedCommit) ||
    !validStateVersion(saved.expectedVersion) ||
    !uuid.test(saved.stagedVersionId)
  )
    fail();
  return freeze(saved);
}
function anchorSnapshot(anchor, scope) {
  const saved = clone(anchor);
  if (
    !keys(saved, [
      "schemaVersion",
      "approvalSha256",
      "accountId",
      "workerName",
      "sourceCommit",
      "version",
      "versionId",
      "sourceManifestSha256",
      "configSha256",
      "lockSha256",
      "toolchainSha256",
      "expiresAt",
    ]) ||
    saved.schemaVersion !== "unnc-reviewed-release-anchor-v1" ||
    saved.accountId !== target.accountId ||
    saved.workerName !== target.workerName ||
    saved.sourceCommit !== scope.expectedCommit ||
    saved.version !== scope.expectedVersion ||
    saved.versionId !== scope.stagedVersionId ||
    !Number.isSafeInteger(saved.expiresAt) ||
    saved.expiresAt < 1 ||
    [
      saved.approvalSha256,
      saved.sourceManifestSha256,
      saved.configSha256,
      saved.lockSha256,
      saved.toolchainSha256,
    ].some((value) => !sha.test(value))
  )
    fail();
  return freeze(saved);
}
function manifestSnapshot(manifest) {
  const saved = clone(manifest);
  if (
    !keys(saved, ["schemaVersion", "entrypoint", "modules"]) ||
    saved.schemaVersion !== "unnc-worker-modules-v1" ||
    !name(saved.entrypoint) ||
    !Array.isArray(saved.modules) ||
    !saved.modules.length ||
    saved.modules.length > 4096
  )
    fail();
  const names = new Set();
  let total = 0;
  for (const row of saved.modules) {
    if (
      !keys(row, ["name", "type", "bytes", "sha256"]) ||
      !name(row.name) ||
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
    total > limit ||
    !saved.modules.some(
      (row) =>
        row.name === saved.entrypoint &&
        row.type === "application/javascript+module",
    )
  )
    fail();
  return freeze(saved);
}
function runSnapshot(run) {
  const saved = clone(run);
  if (
    !keys(saved, [
      "command",
      "exitCode",
      "signal",
      "spawnError",
      "timedOut",
      "timeoutMs",
      "startedAt",
      "finishedAt",
    ]) ||
    !Array.isArray(saved.command) ||
    JSON.stringify(saved.command) !== '["npm","run","build"]' ||
    saved.exitCode !== 0 ||
    saved.signal !== null ||
    saved.spawnError !== null ||
    saved.timedOut !== false ||
    !Number.isSafeInteger(saved.timeoutMs) ||
    saved.timeoutMs < 1 ||
    saved.timeoutMs > 1800000 ||
    !Number.isSafeInteger(saved.startedAt) ||
    saved.startedAt < 0 ||
    !Number.isSafeInteger(saved.finishedAt) ||
    saved.finishedAt < saved.startedAt ||
    saved.finishedAt - saved.startedAt > saved.timeoutMs
  )
    fail();
  return freeze(saved);
}
function sourceManifest(files) {
  if (!Array.isArray(files) || !files.length || files.length > 4096) fail();
  const names = new Set();
  let total = 0;
  const rows = files.map((file) => {
    if (
      !keys(file, ["name", "bytes"]) ||
      !name(file.name) ||
      names.has(file.name)
    )
      fail();
    names.add(file.name);
    const raw = bytes(file.bytes, 64 * 1024 * 1024);
    total += raw.length;
    if (total > limit) fail();
    return { name: file.name, bytes: raw.length, sha256: digestBytes(raw) };
  });
  rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { schemaVersion: "unnc-build-source-files-v1", files: rows };
}

// A caller possessing this constructor is trusted server composition. Callback
// authenticity cannot be inferred from JSON, function names or network headers.
// In particular approvalRoot must be independently controlled and reviewed; it
// must not wrap evidenceStore, a request body, environment JSON, or upload tags.
export function createReviewedReleaseLoader({
  approvalRoot,
  evidenceStore,
  buildInputReader,
  moduleReader,
  uploadedVersionReader,
  now = Date.now,
  transportTimeoutMs = 30000,
} = {}) {
  const readers = [
    approvalRoot,
    evidenceStore,
    buildInputReader,
    moduleReader,
    uploadedVersionReader,
  ];
  let functions;
  try {
    functions = readers.map((port) => port?.read);
  } catch {
    fail();
  }
  if (
    functions.some((reader) => typeof reader !== "function") ||
    approvalRoot === evidenceStore ||
    functions[0] === functions[1] ||
    typeof now !== "function" ||
    !Number.isSafeInteger(transportTimeoutMs) ||
    transportTimeoutMs < 1 ||
    transportTimeoutMs > 30000
  )
    fail();
  const loader = Object.freeze({});
  loaders.set(
    loader,
    Object.freeze({
      // Capture functions once: replacing mutable port.read later cannot redirect
      // the loader. Return values are separately cloned before asynchronous use.
      approvalRoot: functions[0].bind(approvalRoot),
      evidenceStore: functions[1].bind(evidenceStore),
      buildInputReader: functions[2].bind(buildInputReader),
      moduleReader: functions[3].bind(moduleReader),
      uploadedVersionReader: functions[4].bind(uploadedVersionReader),
      now,
      transportTimeoutMs,
    }),
  );
  return loader;
}

// Intentionally absent from the private registry. There is no registration API,
// implicit fetch, secret read, request adapter, or environment-based fallback.
export const productionReviewedReleaseLoader = Object.freeze({});

async function checkBuildSnapshot(state, scope, anchor, evidence, signal) {
  if (signal.aborted) fail();
  const input = clone(await state.buildInputReader(scope, { signal }));
  if (signal.aborted) fail();
  if (
    !keys(input, [
      "sourceCommit",
      "cleanCheckout",
      "files",
      "configBytes",
      "lockBytes",
      "toolchainBytes",
      "buildRun",
    ]) ||
    input.sourceCommit !== anchor.sourceCommit ||
    input.cleanCheckout !== true
  )
    fail();
  const calculated = {
    sourceManifestSha256: stagedEvidenceDigest(sourceManifest(input.files)),
    configSha256: digestBytes(bytes(input.configBytes, 4 * 1024 * 1024)),
    lockSha256: digestBytes(bytes(input.lockBytes, 4 * 1024 * 1024)),
    toolchainSha256: digestBytes(bytes(input.toolchainBytes, 4 * 1024 * 1024)),
  };
  for (const [field, value] of Object.entries(calculated))
    if (value !== anchor[field] || value !== evidence.buildEvidence[field])
      fail();
  const run = runSnapshot(input.buildRun);
  if (
    stagedEvidenceDigest(run) !==
      stagedEvidenceDigest(evidence.buildEvidence.buildRun) ||
    evidence.buildEvidence.cleanCheckout !== true ||
    evidence.buildEvidence.exitCode !== run.exitCode ||
    evidence.buildEvidence.signal !== run.signal ||
    JSON.stringify(evidence.buildEvidence.command) !==
      JSON.stringify(run.command)
  )
    fail();
}

async function checkAnchor(state, scope, expectedAnchor, signal) {
  if (signal.aborted) fail();
  const anchor = anchorSnapshot(
    await state.approvalRoot(scope, { signal }),
    scope,
  );
  if (signal.aborted) fail();
  if (stagedEvidenceDigest(anchor) !== stagedEvidenceDigest(expectedAnchor))
    fail();
  live(state, anchor);
}

async function checkpoint(state, scope, anchor, evidence, signal) {
  await checkAnchor(state, scope, anchor, signal);
  await checkBuildSnapshot(state, scope, anchor, evidence, signal);
  for (const row of evidence.artifactManifest.modules) {
    if (signal.aborted) fail();
    const raw = bytes(
      await state.moduleReader(
        freeze({
          sourceCommit: anchor.sourceCommit,
          name: row.name,
          bytes: row.bytes,
          sha256: row.sha256,
        }),
        { signal },
      ),
      row.bytes,
    );
    if (signal.aborted) fail();
    if (raw.length !== row.bytes || digestBytes(raw) !== row.sha256) fail();
  }
  // Module reads may yield while local files or approval are changed. Sampling
  // only before these awaits would miss a change in the last post-body check.
  await checkBuildSnapshot(state, scope, anchor, evidence, signal);
  await checkAnchor(state, scope, anchor, signal);
  if (signal.aborted) fail();
  live(state, anchor);
}

function guardedResponse(response, signal, entrypoint, check) {
  if (
    signal.aborted ||
    !(response instanceof Response) ||
    !response.body ||
    !response.ok ||
    response.headers.get("cf-entrypoint") !== entrypoint ||
    !/^multipart\/form-data;\s*boundary=/.test(
      response.headers.get("content-type") || "",
    )
  ) {
    // Reject before locking the stream. The original verifier rejects invalid
    // headers before acquiring a reader, so its cleanup cannot cancel this body.
    if (response instanceof Response && response.body)
      response.body.cancel().catch(() => {});
    fail();
  }
  const reader = response.body.getReader();
  const aborted = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", aborted, { once: true });
  const done = () => signal.removeEventListener("abort", aborted);
  let settled = false;
  const body = new ReadableStream(
    {
      async pull(controller) {
        try {
          if (settled) return;
          if (signal.aborted) fail();
          const part = await reader.read();
          if (settled) return;
          if (signal.aborted) fail();
          if (part.done) {
            await check();
            if (settled) return;
            if (signal.aborted) fail();
            settled = true;
            done();
            controller.close();
          } else controller.enqueue(part.value);
        } catch {
          if (settled) return;
          settled = true;
          done();
          reader.cancel().catch(() => {});
          controller.error(
            new Error("Reviewed release response unavailable; release closed"),
          );
        }
      },
      cancel() {
        settled = true;
        done();
        return reader.cancel();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  });
}

async function bounded(state, action) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Loader timeout"));
    }, state.transportTimeoutMs);
  });
  try {
    return await Promise.race([action(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function loadReviewedReleaseVerifier(loader, requestedScope) {
  try {
    const state = loaders.get(loader);
    if (!state) fail();
    const scope = scopeSnapshot(requestedScope);
    return await bounded(state, async (signal) => {
      const anchor = anchorSnapshot(
        await state.approvalRoot(scope, { signal }),
        scope,
      );
      if (signal.aborted) fail();
      live(state, anchor);
      const evidence = clone(
        await state.evidenceStore(
          freeze({
            approvalSha256: anchor.approvalSha256,
            sourceCommit: anchor.sourceCommit,
            versionId: anchor.versionId,
          }),
          { signal },
        ),
      );
      if (signal.aborted) fail();
      if (
        !keys(evidence, [
          "approval",
          "buildEvidence",
          "uploadReceipt",
          "artifactManifest",
        ]) ||
        stagedEvidenceDigest(evidence.approval) !== anchor.approvalSha256 ||
        evidence.approval?.expiresAt !== anchor.expiresAt ||
        evidence.approval?.sourceCommit !== anchor.sourceCommit ||
        evidence.approval?.version !== anchor.version ||
        evidence.approval?.versionId !== anchor.versionId
      )
        fail();
      evidence.artifactManifest = manifestSnapshot(evidence.artifactManifest);
      freeze(evidence);
      await checkpoint(state, scope, anchor, evidence, signal);
      let loading = true;
      const verifier = createReviewedStagedBuildVerifier({
        ...evidence,
        approvedApprovalSha256: anchor.approvalSha256,
        now: state.now,
        transportTimeoutMs: state.transportTimeoutMs,
        readUploadedVersion: async (tuple, { signal: verifierSignal }) => {
          // The first readback shares the loader deadline. Subsequent verifier
          // calls receive their own original bounded transport signal.
          const readSignal = loading
            ? AbortSignal.any([signal, verifierSignal])
            : verifierSignal;
          await checkpoint(state, scope, anchor, evidence, readSignal);
          const response = await state.uploadedVersionReader(tuple, {
            signal: readSignal,
          });
          return guardedResponse(
            response,
            readSignal,
            evidence.artifactManifest.entrypoint,
            () => checkpoint(state, scope, anchor, evidence, readSignal),
          );
        },
      });
      const binding = bindReviewedStagedBuild(verifier, scope);
      await verifyReviewedStagedBuild(
        binding,
        {
          accountId: anchor.accountId,
          workerName: anchor.workerName,
          candidateBuild: {
            versionId: anchor.versionId,
            tag: anchor.version,
            message:
              "Approved code-only " +
              anchor.version +
              " " +
              anchor.sourceCommit,
          },
        },
        { candidateVersionId: anchor.versionId },
      );
      if (signal.aborted) fail();
      live(state, anchor);
      loading = false;
      return verifier;
    });
  } catch {
    fail();
  }
}
