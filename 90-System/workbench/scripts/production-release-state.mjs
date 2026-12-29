import { versionEndpoint } from "../lib/study-sites.mjs";
import { validStateVersion } from "./release-version.mjs";
// Read-only production metadata guard. ASSETS binding metadata does not prove
// retained asset bytes or routing: that requires the separate keep_assets path.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { transientNetworkError } from "./public-release-verification.mjs";
import { assertReviewedResourceBindingDelta } from "./reviewed-resource-binding-delta.mjs";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";

const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const workerName = "unncstudy-workbench";
const databaseId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const apiRoot = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
const workerPath = `/workers/scripts/${workerName}`;
const publicUrl = versionEndpoint;
const snapshotSql =
  "SELECT payload FROM workbench_snapshot WHERE id='personal'";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const requiredSecrets = [
  "REGISTRATION_PASSWORD_HASH",
  "LOGIN_PASSWORD_HASH",
  "SESSION_SECRET",
];
const resourceFields = [
  "id",
  "database_id",
  "namespace_id",
  "bucket_name",
  "queue_name",
  "service",
  "environment",
  "entrypoint",
  "class_name",
  "script_name",
  "dataset",
  "index_name",
  "pipeline",
];

function stop(reason) {
  // Only fixed local messages reach callers; never attach a response or cause.
  throw new Error("Production state check stopped: " + reason);
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function projectProductionBindingDescriptors(raw) {
  if (!Array.isArray(raw) || !raw.length) stop("missing Worker bindings");
  const names = new Set();
  const descriptors = raw.map((binding) => {
    if (
      !record(binding) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(binding.name || "") ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(binding.type || "") ||
      names.has(binding.name)
    )
      stop("invalid or duplicate Worker binding descriptor");
    names.add(binding.name);
    if (
      requiredSecrets.includes(binding.name) &&
      binding.type !== "secret_text"
    )
      stop("required authentication secret binding is missing");
    const safe = { name: binding.name, type: binding.type };
    if (binding.type === "secret_text") return safe;
    const fingerprintInput = { ...binding };
    // The API has used both id and database_id for D1 bindings.
    if (binding.type === "d1") {
      const id = binding.database_id ?? binding.id;
      if (
        !uuid.test(id || "") ||
        (binding.id &&
          binding.database_id &&
          binding.id !== binding.database_id)
      )
        stop("invalid D1 resource descriptor");
      delete fingerprintInput.id;
      fingerprintInput.database_id = id;
    }
    for (const key of resourceFields) {
      if (binding.type === "d1" && key === "id") continue;
      const value = fingerprintInput[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !/^[A-Za-z0-9_:.@-]{1,160}$/.test(value))
        stop("invalid binding resource identifier");
      safe[key] = value;
    }
    if (binding.name === "ACCOUNTS_ENABLED") {
      if (binding.type !== "plain_text" || binding.text !== "true")
        stop("production account authentication is not enabled");
      safe.text = "true";
    }
    if (
      ["STAGE2_ACCESS_ENABLED", "STAGE2_MAINTENANCE_ENABLED"].includes(
        binding.name,
      )
    ) {
      if (
        binding.type !== "plain_text" ||
        !["true", "false"].includes(binding.text)
      )
        stop("invalid public stage2 flag binding");
      safe.text = binding.text;
    }
    // Unknown values, including private URLs in plain_text bindings, are hashed
    // only. Secret values are never read, included in a hash, or returned.
    safe.fingerprint = hash(JSON.stringify(canonical(fingerprintInput)));
    return safe;
  });
  if (
    !descriptors.some(
      (binding) =>
        binding.name === "DB" &&
        binding.type === "d1" &&
        binding.database_id === databaseId,
    )
  )
    stop("production DB binding is missing or changed");
  if (
    !descriptors.some(
      (binding) => binding.name === "ASSETS" && binding.type === "assets",
    )
  )
    stop("production ASSETS binding is missing");
  if (
    !descriptors.some(
      (binding) =>
        binding.name === "ACCOUNTS_ENABLED" && binding.text === "true",
    )
  )
    stop("production account authentication is not enabled");
  if (
    requiredSecrets.some(
      (name) =>
        !descriptors.some(
          (binding) => binding.name === name && binding.type === "secret_text",
        ),
    )
  )
    stop("required authentication secret binding is missing");
  return descriptors.sort((a, b) => a.name.localeCompare(b.name));
}

async function readJson(fetcher, url, init, label) {
  let response;
  try {
    response = await fetcher(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    stop(label + " request failed");
  }
  if (!response?.ok) stop(label + " returned a non-success HTTP status");
  try {
    return await response.json();
  } catch {
    stop(label + " returned invalid JSON");
  }
}

// Bound both fetch and body reads even when an injected transport ignores abort.
function withinSignal(action, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve()
      .then(action)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", aborted));
  });
}

async function readConvergedPublicBuild({
  fetcher,
  expected,
  timeoutMs,
  retryIntervalMs,
  requestTimeoutMs,
  now,
  sleep,
  log,
}) {
  const deadline = now() + timeoutMs;
  const maxRounds = Math.ceil(timeoutMs / retryIntervalMs) + 1;
  const exhausted = () =>
    stop("public build did not converge before the deadline");
  for (let round = 0; round < maxRounds && now() < deadline; round++) {
    const remaining = Math.floor(deadline - now());
    if (remaining <= 0) exhausted();
    const usesTotalBudget = requestTimeoutMs >= remaining;
    const signal = AbortSignal.timeout(Math.min(requestTimeoutMs, remaining));
    let response;
    let data;
    let bodyRead = false;
    try {
      response = await withinSignal(
        () =>
          fetcher(publicUrl, {
            method: "GET",
            headers: { "Cache-Control": "no-cache" },
            credentials: "omit",
            cache: "no-store",
            redirect: "error",
            signal,
          }),
        signal,
      );
    } catch (error) {
      // This timeout was fenced by the whole remaining budget. Timer rounding
      // must not turn its expiry into another request in a fractional window.
      if (signal.aborted && usesTotalBudget) exhausted();
      if (!transientNetworkError(error, signal))
        stop("Public app version request failed");
    }
    if (response) {
      if (response.status !== 200)
        stop("Public app version returned a non-success HTTP status");
      try {
        data = await withinSignal(() => response.json(), signal);
        bodyRead = true;
      } catch (error) {
        if (signal.aborted && usesTotalBudget) exhausted();
        if (!transientNetworkError(error, signal))
          stop("Public app version returned invalid JSON");
      }
      const version = response.headers?.get("X-Workbench-Version");
      const commit = response.headers?.get("X-Workbench-Commit");
      if (!validStateVersion(version) || !/^[a-f0-9]{40}$/.test(commit || ""))
        stop("public app version headers are invalid");
      if (
        bodyRead &&
        (!record(data) ||
          !validStateVersion(data.version) ||
          !/^[a-f0-9]{40}$/.test(data.commit || ""))
      )
        stop("public app version metadata is invalid");
      log(
        "Production public build read: " +
          JSON.stringify({
            endpoint: "/api/public/app-version",
            status: response.status,
            version,
            commit,
            metadataVersion: data?.version ?? null,
            metadataCommit: data?.commit ?? null,
          }),
      );
      if (now() >= deadline) exhausted();
      if (
        bodyRead &&
        version === expected.version &&
        commit === expected.commit &&
        data.version === expected.version &&
        data.commit === expected.commit
      )
        return data;
    } else {
      log(
        "Production public build read: " +
          JSON.stringify({
            endpoint: "/api/public/app-version",
            status: null,
            version: null,
            commit: null,
          }),
      );
    }
    if (round + 1 >= maxRounds || now() >= deadline) break;
    await sleep(Math.min(retryIntervalMs, Math.max(0, deadline - now())));
  }
  exhausted();
}

export async function readProductionReleaseState({
  env = process.env,
  fetcher = fetch,
  candidateVersionId,
  expectedPublicBuild,
  publicTimeoutMs = 30000,
  publicRetryIntervalMs = 5000,
  publicRequestTimeoutMs = 15000,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = (message) => console.log(message),
} = {}) {
  if (candidateVersionId !== undefined && !uuid.test(candidateVersionId))
    stop("invalid candidate Worker version ID");
  if (
    expectedPublicBuild !== undefined &&
    (!record(expectedPublicBuild) ||
      !validStateVersion(expectedPublicBuild.version) ||
      !/^[a-f0-9]{40}$/.test(expectedPublicBuild.commit || "") ||
      [publicTimeoutMs, publicRetryIntervalMs, publicRequestTimeoutMs].some(
        (value) => !Number.isSafeInteger(value) || value <= 0,
      ))
  )
    stop("invalid expected public build or convergence deadline");
  const publicBuild =
    expectedPublicBuild === undefined
      ? undefined
      : {
          version: expectedPublicBuild.version,
          commit: expectedPublicBuild.commit,
        };
  const token = env.CLOUDFLARE_API_TOKEN;
  if (typeof token !== "string" || !token.trim())
    stop("existing Cloudflare token is unavailable");
  const api = async (pathname, label, query) => {
    const data = await readJson(
      fetcher,
      apiRoot + pathname,
      {
        method: query ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        ...(query ? { body: JSON.stringify(query) } : {}),
      },
      label,
    );
    if (!record(data) || data.success !== true || data.result === undefined)
      stop(label + " API did not confirm success");
    return data.result;
  };
  const [deployments, versions, settings] = await Promise.all([
    api(workerPath + "/deployments", "Worker deployments"),
    api(workerPath + "/versions", "Worker versions"),
    api(workerPath + "/settings", "Worker settings"),
  ]);
  const active = deployments?.deployments?.[0]?.versions;
  if (
    !Array.isArray(active) ||
    active.length !== 1 ||
    active[0]?.percentage !== 100 ||
    !uuid.test(active[0]?.version_id || "")
  )
    stop("production deployment is not a single 100 percent version");
  const activeVersionId = active[0].version_id;
  const latestVersionId = versions?.items?.[0]?.id;
  if (!uuid.test(latestVersionId || ""))
    stop("latest Worker version is missing");
  if (latestVersionId !== (candidateVersionId ?? activeVersionId))
    stop("latest Worker version does not match the expected version");
  const readVersion = async (id) => {
    const version = await api(
      workerPath + "/versions/" + id,
      "Worker version details",
    );
    if (version?.id !== id)
      stop("Worker version details do not match the requested ID");
    const tag = version?.annotations?.["workers/tag"];
    const message = version?.annotations?.["workers/message"];
    const match =
      typeof message === "string" &&
      message.match(
        /^Approved code-only (1\.0|v[0-9]+\.[0-9]+\.[0-9]+) ([a-f0-9]{40})$/,
      );
    // Whitelist only the recognized tag/message tuple. Arbitrary annotation
    // text (or other metadata/private fields) never reaches release logs.
    const build =
      match && tag === match[1] ? { versionId: id, tag, message } : null;
    return {
      bindings: projectProductionBindingDescriptors(
        version?.resources?.bindings,
      ),
      build,
    };
  };
  const activeVersion = await readVersion(activeVersionId);
  const bindings = activeVersion.bindings;
  const settingsBindings = projectProductionBindingDescriptors(
    settings?.bindings,
  );
  if (!isDeepStrictEqual(bindings, settingsBindings))
    stop("Worker settings bindings do not match the active version");
  const candidateVersion = candidateVersionId
    ? candidateVersionId === activeVersionId
      ? activeVersion
      : await readVersion(candidateVersionId)
    : undefined;
  const snapshot = await api(
    `/d1/database/${databaseId}/query`,
    "Production snapshot SELECT",
    { sql: snapshotSql, params: [] },
  );
  if (
    !Array.isArray(snapshot) ||
    snapshot.length !== 1 ||
    snapshot[0]?.success !== true ||
    !Array.isArray(snapshot[0]?.results) ||
    snapshot[0].results.length !== 1 ||
    typeof snapshot[0].results[0]?.payload !== "string"
  )
    stop("production snapshot SELECT did not return exactly one payload");
  const payload = snapshot[0].results[0].payload;
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    stop("production snapshot payload is invalid JSON");
  }
  if (!record(data?.fileAssets) || !record(data?.previewAssets))
    stop("production snapshot asset manifests are missing");
  const publicData = publicBuild
    ? await readConvergedPublicBuild({
        fetcher,
        expected: publicBuild,
        timeoutMs: publicTimeoutMs,
        retryIntervalMs: publicRetryIntervalMs,
        requestTimeoutMs: publicRequestTimeoutMs,
        now,
        sleep,
        log,
      })
    : await readJson(
        fetcher,
        publicUrl,
        { method: "GET", headers: { "Cache-Control": "no-cache" } },
        "Public app version",
      );
  if (
    !validStateVersion(publicData?.version) ||
    !/^[a-f0-9]{40}$/.test(publicData?.commit || "")
  )
    stop("public app version metadata is invalid");
  return {
    accountId,
    workerName,
    databaseId,
    activeVersionId,
    latestVersionId,
    bindings,
    settingsBindings,
    ...(candidateVersion
      ? {
          candidateBindings: candidateVersion.bindings,
          candidateBuild: candidateVersion.build,
        }
      : {}),
    snapshotSha256: hash(payload),
    fileAssetsCount: Object.keys(data.fileAssets).length,
    previewAssetsCount: Object.keys(data.previewAssets).length,
    publicVersion: publicData.version,
    publicCommit: publicData.commit,
    assetsRoutingMetadataAvailable: false,
  };
}

function validateState(state, allowStaged = false) {
  if (
    !record(state) ||
    state.accountId !== accountId ||
    state.workerName !== workerName ||
    state.databaseId !== databaseId ||
    !uuid.test(state.activeVersionId || "") ||
    !uuid.test(state.latestVersionId || "") ||
    (!allowStaged && state.activeVersionId !== state.latestVersionId) ||
    !Array.isArray(state.bindings) ||
    !Array.isArray(state.settingsBindings) ||
    !/^[a-f0-9]{64}$/.test(state.snapshotSha256 || "") ||
    !Number.isSafeInteger(state.fileAssetsCount) ||
    state.fileAssetsCount < 0 ||
    !Number.isSafeInteger(state.previewAssetsCount) ||
    state.previewAssetsCount < 0 ||
    !validStateVersion(state.publicVersion) ||
    !/^[a-f0-9]{40}$/.test(state.publicCommit || "")
  )
    stop("saved production metadata is incomplete or inconsistent");
  for (const descriptors of [state.bindings, state.settingsBindings]) {
    if (
      descriptors.some(
        (b) =>
          !record(b) ||
          (b.type !== "secret_text" &&
            !/^[a-f0-9]{64}$/.test(b.fingerprint || "")),
      ) ||
      !descriptors.some(
        (b) =>
          b.name === "DB" && b.type === "d1" && b.database_id === databaseId,
      ) ||
      !descriptors.some((b) => b.name === "ASSETS" && b.type === "assets") ||
      !descriptors.some(
        (b) =>
          b.name === "ACCOUNTS_ENABLED" &&
          b.type === "plain_text" &&
          b.text === "true",
      ) ||
      requiredSecrets.some(
        (name) =>
          !descriptors.some((b) => b.name === name && b.type === "secret_text"),
      )
    )
      stop("saved production binding descriptors are incomplete");
  }
}

function retainedSnapshot(before, after, preserveBindings = true) {
  for (const key of ["snapshotSha256", "fileAssetsCount", "previewAssetsCount"])
    if (before[key] !== after[key])
      stop("production snapshot or asset counts changed");
  if (
    preserveBindings &&
    (!isDeepStrictEqual(before.bindings, after.bindings) ||
      !isDeepStrictEqual(before.settingsBindings, after.settingsBindings))
  )
    stop("production binding descriptors changed");
}

function reviewedDelta(before, after, options, phase) {
  const {
    bindingDeltaProof = null,
    bindingDeltaMetadata = null,
    candidateCommit,
  } = options;
  if (bindingDeltaProof === null && bindingDeltaMetadata === null) return false;
  if (
    !/^[a-f0-9]{40}$/.test(candidateCommit || "") ||
    !record(bindingDeltaMetadata)
  )
    stop("reviewed resource delta is incomplete");
  for (const key of [
    "accountId",
    "workerName",
    "bindings",
    "settingsBindings",
    ...(phase === "candidate" ? ["candidateBindings"] : []),
  ])
    if (!isDeepStrictEqual(after[key], bindingDeltaMetadata[key]))
      stop("reviewed resource delta does not match the observed state");
  assertReviewedResourceBindingDelta(bindingDeltaProof, {
    sourceCommit: candidateCommit,
    baselineSha256: stagedEvidenceDigest(before),
    phase,
    actualMetadata: bindingDeltaMetadata,
  });
  return true;
}

export function assertStagedRetainedState(before, staged, options = {}) {
  const { candidateVersionId } = options;
  validateState(before);
  validateState(staged, true);
  if (
    !uuid.test(candidateVersionId || "") ||
    candidateVersionId === before.activeVersionId ||
    staged.activeVersionId !== before.activeVersionId ||
    staged.latestVersionId !== candidateVersionId
  )
    stop(
      "staged upload changed production or has an unexpected candidate version",
    );
  retainedSnapshot(before, staged);
  const delta = reviewedDelta(before, staged, options, "candidate");
  if (!delta && !isDeepStrictEqual(before.bindings, staged.candidateBindings))
    stop("staged candidate binding descriptors changed");
  if (
    before.publicVersion !== staged.publicVersion ||
    before.publicCommit !== staged.publicCommit
  )
    stop("staged upload changed the public production build");
  return true;
}

export function assertSameRetainedState(before, after, options = {}) {
  const { candidateCommit, candidateVersion } = options;
  validateState(before);
  validateState(after);
  const delta = reviewedDelta(before, after, options, "applied");
  retainedSnapshot(before, after, !delta);
  if (
    !/^[a-f0-9]{40}$/.test(candidateCommit || "") ||
    !validStateVersion(candidateVersion) ||
    after.publicCommit !== candidateCommit ||
    after.publicVersion !== candidateVersion
  )
    stop(
      "production build does not match the exact approved commit and version",
    );
  return true;
}

// A rollback selects the original version. The undeployed candidate is no
// longer being authorized and an expired candidate action must not block it.
export function assertRetainedRollback(before, after, { candidateVersionId }) {
  validateState(before);
  validateState(after, true);
  retainedSnapshot(before, after);
  if (
    !uuid.test(candidateVersionId || "") ||
    after.activeVersionId !== before.activeVersionId ||
    after.latestVersionId !== candidateVersionId ||
    after.publicVersion !== before.publicVersion ||
    after.publicCommit !== before.publicCommit
  )
    stop("rollback did not restore the original retained version");
  return true;
}
