// Trusted server composition only. Build approval does not authorize traffic.
// Importing this module leaves the production action registry empty.
import { loadReviewedReleaseVerifier } from "./reviewed-release-loader.mjs";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";
import { validStateVersion } from "./release-version.mjs";

const commands = new WeakMap();
const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
  databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
});
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const gates = Object.freeze([
  "fullCiSha256",
  "independentSecurityAuditSha256",
  "resourceVerificationSha256",
  "backupSha256",
  "rollbackSha256",
]);
const fail = () => {
  throw new Error(
    "Reviewed publish action unavailable or mismatched; release closed",
  );
};
const unsupported = () => {
  throw new Error(
    "Reviewed stage-only upload is not implemented; release closed",
  );
};
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, names) =>
  record(value) &&
  Object.keys(value).sort().join(",") === [...names].sort().join(",");
const digest = (value) =>
  typeof value === "string" && sha.test(value) && value !== "0".repeat(64);
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function scopeSnapshot(value) {
  const scope = structuredClone(value);
  if (scope?.action === "stage-only-upload") unsupported();
  if (
    !keys(scope, [
      "action",
      "expectedCommit",
      "expectedVersion",
      "stagedVersionId",
      "baselineSha256",
    ]) ||
    scope.action !== "select-existing-version" ||
    typeof scope.expectedCommit !== "string" ||
    !commit.test(scope.expectedCommit) ||
    !validStateVersion(scope.expectedVersion) ||
    typeof scope.stagedVersionId !== "string" ||
    !uuid.test(scope.stagedVersionId) ||
    !digest(scope.baselineSha256)
  )
    fail();
  return freeze(scope);
}

export function parseReviewedPublishCommandArgs(args) {
  try {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
      fail();
    if (args.includes("--stage-retained-version")) unsupported();
    const flags = new Set([
      "--yes",
      "--code-only",
      "--retain-production-assets",
      "--deploy-retained-version",
    ]);
    const names = {
      "--expected-commit": "expectedCommit",
      "--expected-version": "expectedVersion",
      "--staged-version-id": "stagedVersionId",
      "--baseline-sha256": "baselineSha256",
    };
    const seen = new Set();
    const scope = { action: "select-existing-version" };
    for (const arg of args) {
      const split = arg.indexOf("=");
      const name = split < 0 ? arg : arg.slice(0, split);
      if (seen.has(name)) fail();
      seen.add(name);
      if (flags.has(name)) {
        if (split >= 0) fail();
      } else if (Object.hasOwn(names, name) && split >= 0) {
        scope[names[name]] = arg.slice(split + 1);
      } else fail();
    }
    if (seen.size !== 8 || [...flags].some((flag) => !seen.has(flag))) fail();
    return scopeSnapshot(scope);
  } catch (error) {
    if (
      error?.message ===
      "Reviewed stage-only upload is not implemented; release closed"
    )
      unsupported();
    fail();
  }
}

function baselineSnapshot(value, expectedDigest) {
  if (!record(value)) fail();
  // Accept only bounded JSON data. No cycles, typed arrays, toJSON hooks or
  // non-finite values may alter the canonical approval/baseline comparison.
  let entries = 0;
  function check(part, depth = 0) {
    if (depth > 24 || ++entries > 16384) fail();
    if (part === null || typeof part === "boolean") return;
    if (typeof part === "number" && Number.isFinite(part)) return;
    if (typeof part === "string" && part.length <= 65536) return;
    if (
      typeof part !== "object" ||
      (!Array.isArray(part) && Object.getPrototypeOf(part) !== Object.prototype)
    )
      fail();
    if (
      Array.isArray(part) &&
      (Object.keys(part).length !== part.length ||
        Object.keys(part).some((name, index) => name !== String(index)))
    )
      fail();
    Object.entries(part).forEach(([name, child]) => {
      if (name.length > 240) fail();
      check(child, depth + 1);
    });
  }
  check(value);
  if (
    Buffer.byteLength(JSON.stringify(value)) > 4 * 1024 * 1024 ||
    value.accountId !== target.accountId ||
    value.workerName !== target.workerName ||
    value.databaseId !== target.databaseId ||
    !uuid.test(value.activeVersionId) ||
    !uuid.test(value.latestVersionId) ||
    !digest(value.snapshotSha256) ||
    !Array.isArray(value.bindings) ||
    !Array.isArray(value.settingsBindings) ||
    !Number.isSafeInteger(value.fileAssetsCount) ||
    value.fileAssetsCount < 0 ||
    !Number.isSafeInteger(value.previewAssetsCount) ||
    value.previewAssetsCount < 0 ||
    !validStateVersion(value.publicVersion) ||
    !commit.test(value.publicCommit) ||
    !record(value.protectedTaskState) ||
    stagedEvidenceDigest(value) !== expectedDigest
  )
    fail();
  return freeze(value);
}

function approvalSnapshot(value, scope) {
  const approval = structuredClone(value);
  if (
    !keys(approval, [
      "schemaVersion",
      "action",
      "accountId",
      "workerName",
      "sourceCommit",
      "version",
      "versionId",
      "baselineSha256",
      "expiresAt",
      "evidence",
      "stagedBaseline",
    ]) ||
    approval.schemaVersion !== "unnc-reviewed-publish-action-v1" ||
    approval.action !== scope.action ||
    approval.accountId !== target.accountId ||
    approval.workerName !== target.workerName ||
    approval.sourceCommit !== scope.expectedCommit ||
    approval.version !== scope.expectedVersion ||
    approval.versionId !== scope.stagedVersionId ||
    approval.baselineSha256 !== scope.baselineSha256 ||
    !Number.isSafeInteger(approval.expiresAt) ||
    approval.expiresAt <= 0 ||
    !keys(approval.evidence, gates) ||
    gates.some((gate) => !digest(approval.evidence[gate]))
  )
    fail();
  approval.stagedBaseline = baselineSnapshot(
    approval.stagedBaseline,
    scope.baselineSha256,
  );
  return freeze(approval);
}
function live(state, approval) {
  const time = state.now();
  if (!Number.isSafeInteger(time) || time < 0 || time >= approval.expiresAt)
    fail();
}
function install(command, ports = {}) {
  try {
    const {
      actionApprovalRoot,
      releaseLoader,
      execute,
      now = Date.now,
      approvalTimeoutMs = 30000,
    } = ports;
    const read = actionApprovalRoot?.read;
    if (
      commands.has(command) ||
      typeof read !== "function" ||
      !record(releaseLoader) ||
      actionApprovalRoot === releaseLoader ||
      typeof execute !== "function" ||
      read === execute ||
      typeof now !== "function" ||
      !Number.isSafeInteger(approvalTimeoutMs) ||
      approvalTimeoutMs < 1 ||
      approvalTimeoutMs > 30000
    )
      fail();
    commands.set(
      command,
      Object.freeze({
        actionApprovalRoot: read.bind(actionApprovalRoot),
        releaseLoader,
        execute,
        now,
        approvalTimeoutMs,
      }),
    );
    return command;
  } catch {
    fail();
  }
}

// Registration must occur in reviewed server composition, never an args/env
// adapter. Callback origin and completed independent review cannot be inferred
// from fields or digests: the server owner must verify the referenced evidence.
export function registerReviewedPublishCommand(ports) {
  return install(Object.freeze({}), ports);
}
export const productionReviewedPublishCommand = Object.freeze({});
export function registerProductionReviewedPublishCommand(ports) {
  return install(productionReviewedPublishCommand, ports);
}

async function prepare(state, scope) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Action approval timeout"));
    }, state.approvalTimeoutMs);
  });
  const read = async () => {
    if (controller.signal.aborted) fail();
    const approval = approvalSnapshot(
      await state.actionApprovalRoot(scope, { signal: controller.signal }),
      scope,
    );
    if (controller.signal.aborted) fail();
    live(state, approval);
    return approval;
  };
  try {
    return await Promise.race([
      (async () => {
        const approval = await read();
        const reviewedBuildVerifier = await loadReviewedReleaseVerifier(
          state.releaseLoader,
          {
            expectedCommit: scope.expectedCommit,
            expectedVersion: scope.expectedVersion,
            stagedVersionId: scope.stagedVersionId,
          },
        );
        const current = await read();
        if (stagedEvidenceDigest(current) !== stagedEvidenceDigest(approval))
          fail();
        return { approval, reviewedBuildVerifier };
      })(),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function runReviewedPublishCommand(command, requestedScope) {
  let state, scope, prepared;
  try {
    scope = scopeSnapshot(requestedScope);
    state = commands.get(command);
    if (!state) fail();
    prepared = await prepare(state, scope);
    // The execute callback is entered synchronously after the final live check.
    live(state, prepared.approval);
  } catch (error) {
    if (
      error?.message ===
      "Reviewed stage-only upload is not implemented; release closed"
    )
      unsupported();
    fail();
  }
  return state.execute(
    Object.freeze({
      ...scope,
      stagedBaseline: prepared.approval.stagedBaseline,
      reviewedBuildVerifier: prepared.reviewedBuildVerifier,
    }),
  );
}
