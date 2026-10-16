// Server-supplied read-only transport. No environment discovery, D1 query,
// secret-value endpoint, resource creation, upload or binding mutation.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { projectProductionBindingDescriptors } from "./production-release-state.mjs";
import { verifyReviewedResourceBindingDelta } from "./reviewed-resource-binding-delta.mjs";

const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const workerName = "unncstudy-workbench";
const root = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
const script = `/workers/scripts/${workerName}`;
const environment = `/workers/services/${workerName}/environments/production`;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const buckets = new Set([
  "unncstudy-private-originals",
  "unncstudy-private-clean",
]);
const readers = new WeakMap();
const stop = () => {
  throw new Error("Production resource metadata unavailable; release closed");
};
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : record(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const hash = (v) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(v)))
    .digest("hex");
const sorted = (v) => {
  if (!Array.isArray(v)) stop();
  return v
    .map(canonical)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
};
function within(action, signal) {
  if (signal.aborted) return Promise.reject(new Error("Read cancelled"));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("Read cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve()
      .then(action)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createProductionResourceMetadataReader(options = {}) {
  const request = options.request;
  const timeoutMs = options.timeoutMs ?? 10000;
  const maxResponseBytes = options.maxResponseBytes ?? 1048576;
  if (
    typeof request !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000 ||
    !Number.isSafeInteger(maxResponseBytes) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > 8388608
  )
    stop();
  // newestFirst: list endpoints where only the newest item is used. Cloudflare
  // returns newest first, so later pages never affect the observation.
  const read = async (path, newestFirst = false) => {
    const url = root + path;
    const signal = AbortSignal.timeout(timeoutMs);
    let response, bodyReader;
    try {
      const pending = Promise.resolve().then(() =>
        request(
          url,
          Object.freeze({
            method: "GET",
            redirect: "error",
            headers: Object.freeze({ "Accept-Encoding": "identity" }),
            signal,
          }),
        ),
      );
      pending.then(
        (late) => {
          if (signal.aborted && late instanceof Response)
            late.body?.cancel().catch(() => {});
        },
        () => {},
      );
      response = await within(() => pending, signal);
      if (
        !(response instanceof Response) ||
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== url) ||
        !response.body ||
        (response.headers.has("content-encoding") &&
          response.headers.get("content-encoding") !== "identity") ||
        !/^application\/json(?:\s*;|$)/i.test(
          response.headers.get("content-type") || "",
        )
      )
        stop();
      const length = response.headers.get("content-length");
      if (
        length !== null &&
        (!/^(0|[1-9][0-9]*)$/.test(length) || Number(length) > maxResponseBytes)
      )
        stop();
      bodyReader = response.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const part = await within(() => bodyReader.read(), signal);
        if (part.done) break;
        if (!(part.value instanceof Uint8Array)) stop();
        size += part.value.byteLength;
        if (size > maxResponseBytes) stop();
        chunks.push(part.value);
      }
      if (signal.aborted || (length !== null && Number(length) !== size))
        stop();
      const bytes = Buffer.concat(chunks, size);
      const json = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (!record(json) || json.success !== true || json.result === undefined)
        stop();
      // These endpoints use single-page responses. Never silently truncate an
      // unexpected paginated response; a future API shape needs explicit review.
      if (
        !newestFirst &&
        json.result_info &&
        ((json.result_info.total_pages ?? 1) > 1 ||
          (json.result_info.total_count !== undefined &&
            json.result_info.count !== json.result_info.total_count))
      )
        stop();
      return json.result;
    } catch {
      stop();
    } finally {
      if (bodyReader) {
        bodyReader.cancel().catch(() => {});
        bodyReader.releaseLock();
      } else if (response instanceof Response)
        response.body?.cancel().catch(() => {});
    }
  };
  const observation = async (state) => {
    if (
      !record(state) ||
      state.accountId !== accountId ||
      state.workerName !== workerName ||
      !uuid.test(state.activeVersionId || "") ||
      !uuid.test(state.latestVersionId || "")
    )
      stop();
    const activeId = state.activeVersionId;
    const candidateId =
      state.latestVersionId === activeId ? null : state.latestVersionId;
    const version = async (id) => {
      const v = await read(script + "/versions/" + id);
      if (!record(v) || v.id !== id) stop();
      return {
        bindings: projectProductionBindingDescriptors(v.resources?.bindings),
      };
    };
    const sweep = async () => {
      // Routes/subdomain are the exact production environment endpoints used
      // by installed official Wrangler 4.92.0; domains is its SDK single page.
      const [
        active,
        candidate,
        settings,
        schedules,
        routes,
        domains,
        subdomain,
        deployments,
        versions,
      ] = await Promise.all([
        version(activeId),
        candidateId ? version(candidateId) : null,
        read(script + "/settings"),
        read(script + "/schedules"),
        read(environment + "/routes?show_zonename=true"),
        read(`/workers/domains?service=${workerName}&environment=production`),
        read(environment + "/subdomain"),
        read(script + "/deployments", true),
        read(script + "/versions", true),
      ]);
      const deployed = deployments?.deployments?.[0]?.versions;
      if (
        !Array.isArray(deployed) ||
        deployed.length !== 1 ||
        deployed[0]?.version_id !== activeId ||
        deployed[0]?.percentage !== 100 ||
        versions?.items?.[0]?.id !== state.latestVersionId ||
        !record(settings) ||
        !record(subdomain) ||
        !Array.isArray(schedules?.schedules)
      )
        stop();
      const settingsBindings = projectProductionBindingDescriptors(
        settings.bindings,
      );
      if (!isDeepStrictEqual(active.bindings, settingsBindings)) stop();
      const nonBindings = Object.fromEntries(
        Object.entries(settings).filter(([key]) => key !== "bindings"),
      );
      const secrets = active.bindings.filter((b) => b.type === "secret_text");
      if (
        candidate &&
        !isDeepStrictEqual(
          secrets,
          candidate.bindings.filter((b) => b.type === "secret_text"),
        )
      )
        stop();
      const assets = active.bindings.find((b) => b.name === "ASSETS");
      if (
        candidate &&
        !isDeepStrictEqual(
          assets,
          candidate.bindings.find((b) => b.name === "ASSETS"),
        )
      )
        stop();
      return {
        accountId,
        workerName,
        bindings: active.bindings,
        settingsBindings,
        ...(candidate ? { candidateBindings: candidate.bindings } : {}),
        preservedMetadata: {
          nonBindingSettingsSha256: hash(nonBindings),
          routesSha256: hash({
            routes: sorted(routes),
            domains: sorted(domains),
            subdomain,
          }),
          cronSha256: hash(sorted(schedules.schedules)),
          // This pins metadata only. Byte retention requires the independent
          // complete ASSETS inventory/coverage proof, never this digest alone.
          assetRetentionSha256: hash({
            binding: assets,
            settings: settings.assets ?? null,
          }),
          authSecretMetadataSha256: hash(secrets),
        },
      };
    };
    const first = await sweep(),
      second = await sweep();
    if (!isDeepStrictEqual(first, second)) stop();
    for (const key of [
      "bindings",
      "settingsBindings",
      ...(candidateId ? ["candidateBindings"] : []),
    ])
      if (!isDeepStrictEqual(state[key], second[key])) stop();
    return Object.freeze(structuredClone(second));
  };
  const handle = Object.freeze({});
  readers.set(handle, observation);
  return handle;
}

export async function readProductionResourceBindingObservation(reader, state) {
  try {
    const read =
      reader && typeof reader === "object" ? readers.get(reader) : null;
    if (!read) stop();
    // A clone/JSON/fake .read handle cannot inject user-generated digests.
    return await read(structuredClone(state));
  } catch {
    stop();
  }
}

export async function readAndVerifyProductionResourceBindingDelta({
  reader,
  authority,
  proposal,
  phase,
  state,
}) {
  const actualMetadata = await readProductionResourceBindingObservation(
    reader,
    state,
  );
  const bindingDeltaProof = await verifyReviewedResourceBindingDelta(
    authority,
    { proposal, phase, actualMetadata },
  );
  return Object.freeze({
    bindingDeltaProof,
    bindingDeltaMetadata: actualMetadata,
  });
}

export function createProductionBucketInventoryReader(options = {}) {
  const request = options.request;
  const timeoutMs = options.timeoutMs ?? 10000;
  // Reuse the same bounded transport implementation without an authority
  // claim about ASSETS inventory. This factory reads bucket metadata only.
  if (
    typeof request !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  )
    stop();
  return Object.freeze({
    async read(tuple, { signal: callerSignal } = {}) {
      if (
        !record(tuple) ||
        tuple.accountId !== accountId ||
        !buckets.has(tuple.bucketName) ||
        Object.keys(tuple).sort().join(",") !== "accountId,bucketName" ||
        !(callerSignal instanceof AbortSignal) ||
        callerSignal.aborted
      )
        stop();
      const signal = AbortSignal.any([
        callerSignal,
        AbortSignal.timeout(timeoutMs),
      ]);
      const path = `/r2/buckets/${tuple.bucketName}`;
      const get = async (suffix) => {
        const url = root + path + suffix;
        let response;
        try {
          const pending = Promise.resolve().then(() =>
            request(
              url,
              Object.freeze({
                method: "GET",
                redirect: "error",
                headers: Object.freeze({ "Accept-Encoding": "identity" }),
                signal,
              }),
            ),
          );
          pending.then(
            (late) => {
              if (signal.aborted && late instanceof Response)
                late.body?.cancel().catch(() => {});
            },
            () => {},
          );
          response = await within(() => pending, signal);
          if (
            !(response instanceof Response) ||
            response.status !== 200 ||
            response.redirected ||
            (response.url && response.url !== url) ||
            (response.headers.has("content-encoding") &&
              response.headers.get("content-encoding") !== "identity") ||
            !/^application\/json(?:\s*;|$)/i.test(
              response.headers.get("content-type") || "",
            )
          )
            stop();
          // Metadata only; hard cap and timeout also cover uncooperative bodies.
          const stream = response.body?.getReader();
          if (!stream) stop();
          const chunks = [];
          let count = 0;
          try {
            for (;;) {
              const p = await within(() => stream.read(), signal);
              if (p.done) break;
              if (!(p.value instanceof Uint8Array)) stop();
              count += p.value.byteLength;
              if (count > 65536) stop();
              chunks.push(p.value);
            }
          } finally {
            stream.cancel().catch(() => {});
            stream.releaseLock();
          }
          const value = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks, count),
            ),
          );
          if (
            !record(value) ||
            value.success !== true ||
            value.result === undefined ||
            (value.result_info &&
              (!record(value.result_info) ||
                (value.result_info.total_pages ?? 1) > 1 ||
                (value.result_info.total_count !== undefined &&
                  value.result_info.count !== value.result_info.total_count)))
          )
            stop();
          return value.result;
        } catch {
          response?.body?.cancel().catch(() => {});
          stop();
        }
      };
      const [bucket, managed, custom] = await Promise.all([
        get(""),
        get("/domains/managed"),
        get("/domains/custom"),
      ]);
      if (
        !record(bucket) ||
        bucket.name !== tuple.bucketName ||
        bucket.storage_class !== "Standard" ||
        !record(managed) ||
        managed.enabled !== false ||
        !Array.isArray(custom?.domains) ||
        custom.domains.length !== 0 ||
        signal.aborted
      )
        stop();
      return {
        schemaVersion: "unnc-reviewed-r2-inventory-receipt-v1",
        accountId,
        bucketName: tuple.bucketName,
        exists: true,
        storageClass: "Standard",
        publicDevelopmentUrlEnabled: false,
        customDomains: [],
      };
    },
  });
}
