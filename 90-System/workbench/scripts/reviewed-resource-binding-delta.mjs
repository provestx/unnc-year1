// Offline proposal and independently registered, server-owned approval only.
// No default approval, transport, credential read or Worker mutation is installed.
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";

const authorities = new WeakMap();
const proofs = new WeakMap();
const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
});
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const requiredSecrets = [
  "REGISTRATION_PASSWORD_HASH",
  "LOGIN_PASSWORD_HASH",
  "SESSION_SECRET",
];
const preservedFields = [
  "nonBindingSettingsSha256",
  "routesSha256",
  "cronSha256",
  "assetRetentionSha256",
  "authSecretMetadataSha256",
];
export const materialR2Additions = Object.freeze([
  Object.freeze({
    name: "MATERIAL_ORIGINALS",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-originals",
  }),
  Object.freeze({
    name: "MATERIAL_CLEAN",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-clean",
  }),
]);
export const stage2VariableAdditions = Object.freeze([
  Object.freeze({
    name: "STAGE2_ACCESS_ENABLED",
    type: "plain_text",
    text: "true",
  }),
  Object.freeze({
    name: "STAGE2_MAINTENANCE_ENABLED",
    type: "plain_text",
    text: "false",
  }),
]);
const additions = Object.freeze([
  ...materialR2Additions,
  ...stage2VariableAdditions,
]);
const fail = () => {
  throw new Error(
    "Reviewed resource binding delta unavailable or mismatched; operation closed",
  );
};
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, names) =>
  record(value) &&
  Object.keys(value).sort().join(",") === [...names].sort().join(",");
const digest = (value) =>
  typeof value === "string" && sha.test(value) && value !== "0".repeat(64);
const equal = (left, right) =>
  stagedEvidenceDigest(left) === stagedEvidenceDigest(right);
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function snapshot(value) {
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
    const descriptors = Object.getOwnPropertyDescriptors(part);
    if (
      Object.getOwnPropertySymbols(part).length ||
      Object.values(descriptors).some((row) => !Object.hasOwn(row, "value"))
    )
      fail();
    const names = Object.keys(part);
    if (
      Array.isArray(part) &&
      (names.length !== part.length ||
        names.some((name, index) => name !== String(index)) ||
        Object.keys(descriptors).length !== names.length + 1)
    )
      fail();
    // Reject value-bearing secret descriptors before traversing or copying any
    // secret property. The existing guard supplies only name/type metadata.
    if (
      descriptors.type?.value === "secret_text" &&
      !keys(part, ["name", "type"])
    )
      fail();
    for (const name of names) {
      if (name.length > 240 || !descriptors[name].enumerable) fail();
      check(descriptors[name].value, depth + 1);
    }
    if (
      !Array.isArray(part) &&
      Object.keys(descriptors).length !== names.length
    )
      fail();
  }
  check(value);
  if (Buffer.byteLength(JSON.stringify(value)) > 4 * 1024 * 1024) fail();
  return structuredClone(value);
}
function descriptors(value) {
  if (!Array.isArray(value) || !value.length || value.length > 4096) fail();
  const names = new Set();
  for (const row of value) {
    if (
      !record(row) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(row.name) ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(row.type) ||
      names.has(row.name)
    )
      fail();
    names.add(row.name);
    if (row.type === "secret_text") {
      if (!keys(row, ["name", "type"])) fail();
    } else if (!digest(row.fingerprint)) fail();
  }
  if (
    !value.some(
      (row) =>
        row.name === "DB" &&
        row.type === "d1" &&
        row.database_id === "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    ) ||
    !value.some((row) => row.name === "ASSETS" && row.type === "assets") ||
    !value.some(
      (row) =>
        row.name === "ACCOUNTS_ENABLED" &&
        row.type === "plain_text" &&
        row.text === "true",
    ) ||
    requiredSecrets.some(
      (name) =>
        !value.some((row) => row.name === name && row.type === "secret_text"),
    )
  )
    fail();
  // Match the existing descriptor guard's canonical name ordering. Do not
  // reduce old rows to a name/type whitelist or discard unknown safe fields.
  const ordered = [...value].sort((a, b) => a.name.localeCompare(b.name));
  if (!equal(ordered, value)) fail();
  return value;
}
function preserved(value) {
  if (
    !keys(value, preservedFields) ||
    preservedFields.some((name) => !digest(value[name]))
  )
    fail();
  return value;
}
function projected(raw) {
  return { ...raw, fingerprint: stagedEvidenceDigest(raw) };
}
export function proposeReviewedResourceBindingDelta(request) {
  try {
    const saved = snapshot(request);
    if (
      !keys(saved, ["sourceCommit", "baseline", "preservedMetadata"]) ||
      typeof saved.sourceCommit !== "string" ||
      !commit.test(saved.sourceCommit) ||
      !record(saved.baseline) ||
      saved.baseline.accountId !== target.accountId ||
      saved.baseline.workerName !== target.workerName
    )
      fail();
    const original = descriptors(saved.baseline.bindings);
    if (
      !equal(original, descriptors(saved.baseline.settingsBindings)) ||
      original.some((row) => additions.some((added) => row.name === added.name))
    )
      fail();
    preserved(saved.preservedMetadata);
    const expected = [...original, ...additions.map(projected)].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const proposal = {
      schemaVersion: "unnc-reviewed-resource-binding-proposal-v1",
      ...target,
      sourceCommit: saved.sourceCommit,
      baselineSha256: stagedEvidenceDigest(saved.baseline),
      baseline: saved.baseline,
      preservedMetadata: saved.preservedMetadata,
      additions: structuredClone(additions),
      expectedBindings: expected,
    };
    return freeze({
      ...proposal,
      proposalSha256: stagedEvidenceDigest(proposal),
    });
  } catch {
    fail();
  }
}
function proposalSnapshot(value) {
  const proposal = snapshot(value);
  if (
    !keys(proposal, [
      "schemaVersion",
      "accountId",
      "workerName",
      "sourceCommit",
      "baselineSha256",
      "baseline",
      "preservedMetadata",
      "additions",
      "expectedBindings",
      "proposalSha256",
    ])
  )
    fail();
  const rebuilt = proposeReviewedResourceBindingDelta({
    sourceCommit: proposal.sourceCommit,
    baseline: proposal.baseline,
    preservedMetadata: proposal.preservedMetadata,
  });
  if (!equal(proposal, rebuilt)) fail();
  return rebuilt;
}
function scopeFor(proposal, phase) {
  if (!["candidate", "applied"].includes(phase)) fail();
  return freeze({
    action: "add-exact-material-r2-bindings",
    ...target,
    sourceCommit: proposal.sourceCommit,
    baselineSha256: proposal.baselineSha256,
    proposalSha256: proposal.proposalSha256,
    phase,
  });
}
function live(state, approval) {
  const now = state.now();
  if (!Number.isSafeInteger(now) || now < 0 || now >= approval.expiresAt)
    fail();
}
function approvalSnapshot(value, proposal, scope) {
  const approval = snapshot(value);
  if (
    !keys(approval, [
      ...Object.keys(scope),
      "schemaVersion",
      "expiresAt",
      "additions",
      "inventoryReceiptSha256",
    ]) ||
    approval.schemaVersion !== "unnc-reviewed-resource-binding-action-v1" ||
    Object.keys(scope).some((name) => approval[name] !== scope[name]) ||
    !Number.isSafeInteger(approval.expiresAt) ||
    approval.expiresAt <= 0 ||
    !equal(approval.additions, proposal.additions) ||
    !keys(
      approval.inventoryReceiptSha256,
      materialR2Additions.map((row) => row.bucket_name),
    ) ||
    materialR2Additions.some(
      (row) => !digest(approval.inventoryReceiptSha256[row.bucket_name]),
    )
  )
    fail();
  return freeze(approval);
}
function actualSnapshot(value, proposal, phase) {
  const actual = snapshot(value);
  if (
    !keys(actual, [
      "accountId",
      "workerName",
      "bindings",
      "settingsBindings",
      "preservedMetadata",
      ...(phase === "candidate" ? ["candidateBindings"] : []),
    ]) ||
    actual.accountId !== target.accountId ||
    actual.workerName !== target.workerName ||
    !equal(preserved(actual.preservedMetadata), proposal.preservedMetadata)
  )
    fail();
  const expected =
    phase === "candidate"
      ? proposal.baseline.bindings
      : proposal.expectedBindings;
  if (
    !equal(descriptors(actual.bindings), expected) ||
    !equal(descriptors(actual.settingsBindings), expected)
  )
    fail();
  if (
    phase === "candidate" &&
    !equal(descriptors(actual.candidateBindings), proposal.expectedBindings)
  )
    fail();
  return freeze(actual);
}

// The root must independently review the approval source and actual metadata
// adapter. Arbitrary JSON/hash fields and A-package inventory are not authority.
export function registerReviewedResourceBindingDelta(ports = {}) {
  try {
    const {
      actionApprovalRoot,
      inventoryReader,
      now = Date.now,
      timeoutMs = 30000,
    } = ports;
    const approvalRead = actionApprovalRoot?.read,
      inventoryRead = inventoryReader?.read;
    if (
      typeof approvalRead !== "function" ||
      typeof inventoryRead !== "function" ||
      actionApprovalRoot === inventoryReader ||
      approvalRead === inventoryRead ||
      typeof now !== "function" ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 30000
    )
      fail();
    const authority = Object.freeze({});
    authorities.set(
      authority,
      Object.freeze({
        approvalRead: approvalRead.bind(actionApprovalRoot),
        inventoryRead: inventoryRead.bind(inventoryReader),
        now,
        timeoutMs,
      }),
    );
    return authority;
  } catch {
    fail();
  }
}
export const productionReviewedResourceBindingDelta = Object.freeze({});

// Pre-upload inspection grants no metadata proof or traffic selection. The
// same independently controlled root is read again against real observations.
export async function inspectReviewedResourceBindingDelta(authority, request) {
  try {
    const state = authorities.get(authority);
    if (!state || !keys(request, ["proposal", "phase"])) fail();
    const proposal = proposalSnapshot(request.proposal);
    const scope = scopeFor(proposal, request.phase);
    const signal = AbortSignal.timeout(state.timeoutMs);
    const approval = approvalSnapshot(
      await Promise.race([
        state.approvalRead(scope, { signal }),
        new Promise((_, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("Binding review timeout")),
            { once: true },
          ),
        ),
      ]),
      proposal,
      scope,
    );
    if (signal.aborted) fail();
    live(state, approval);
    return () => live(state, approval);
  } catch {
    fail();
  }
}

export async function verifyReviewedResourceBindingDelta(authority, request) {
  let timer;
  const controller = new AbortController();
  try {
    const state = authorities.get(authority);
    if (!state) fail();
    const saved = snapshot(request);
    if (!keys(saved, ["proposal", "phase", "actualMetadata"])) fail();
    const proposal = proposalSnapshot(saved.proposal);
    const scope = scopeFor(proposal, saved.phase);
    const actual = actualSnapshot(saved.actualMetadata, proposal, saved.phase);
    const readApproval = async () => {
      if (controller.signal.aborted) fail();
      const approval = approvalSnapshot(
        await state.approvalRead(scope, { signal: controller.signal }),
        proposal,
        scope,
      );
      if (controller.signal.aborted) fail();
      live(state, approval);
      return approval;
    };
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Binding review timeout"));
      }, state.timeoutMs);
    });
    return await Promise.race([
      (async () => {
        const approval = await readApproval();
        for (const row of materialR2Additions) {
          if (controller.signal.aborted) fail();
          const receipt = snapshot(
            await state.inventoryRead(
              freeze({
                accountId: target.accountId,
                bucketName: row.bucket_name,
              }),
              { signal: controller.signal },
            ),
          );
          if (
            controller.signal.aborted ||
            !keys(receipt, [
              "schemaVersion",
              "accountId",
              "bucketName",
              "exists",
              "publicDevelopmentUrlEnabled",
              "customDomains",
              "storageClass",
            ]) ||
            receipt.schemaVersion !== "unnc-reviewed-r2-inventory-receipt-v1" ||
            receipt.accountId !== target.accountId ||
            receipt.bucketName !== row.bucket_name ||
            receipt.exists !== true ||
            receipt.publicDevelopmentUrlEnabled !== false ||
            !Array.isArray(receipt.customDomains) ||
            receipt.customDomains.length !== 0 ||
            receipt.storageClass !== "Standard" ||
            stagedEvidenceDigest(receipt) !==
              approval.inventoryReceiptSha256[row.bucket_name]
          )
            fail();
        }
        const current = await readApproval();
        if (!equal(current, approval) || controller.signal.aborted) fail();
        live(state, approval);
        const proof = Object.freeze({});
        proofs.set(
          proof,
          Object.freeze({
            state,
            proposal,
            scope,
            actualSha256: stagedEvidenceDigest(actual),
            approval,
          }),
        );
        return proof;
      })(),
      timeout,
    ]);
  } catch {
    fail();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function assertReviewedResourceBindingDelta(proof, request) {
  try {
    const state = proofs.get(proof);
    if (!state) fail();
    const saved = snapshot(request);
    if (
      !keys(saved, [
        "sourceCommit",
        "baselineSha256",
        "phase",
        "actualMetadata",
      ]) ||
      saved.sourceCommit !== state.scope.sourceCommit ||
      saved.baselineSha256 !== state.scope.baselineSha256 ||
      saved.phase !== state.scope.phase
    )
      fail();
    live(state.state, state.approval);
    const actual = actualSnapshot(
      saved.actualMetadata,
      state.proposal,
      saved.phase,
    );
    if (stagedEvidenceDigest(actual) !== state.actualSha256) fail();
    return true;
  } catch {
    fail();
  }
}
