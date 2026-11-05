// Fixed Cloudflare operations for the coordinated release. Importing this
// module never sends a request. The caller must provide the existing durable
// release checkpoint and source-verification functions.
import { createHash } from "node:crypto";
import {
  cloudflare,
  ReleaseOperationError,
  requireDispatch,
  workerName,
} from "./release-backup.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
} from "./release-retained-upload.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { coordinateLargeWorkerCandidate } from "./coordinate-large-worker-candidate.mjs";
import { prepareContainerApplicationRequests } from "./large-container-application-candidate.mjs";
import { assertLargeContainerInventoryAvailable } from "./large-container-inventory.mjs";

const route = `/workers/scripts/${workerName}`;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function largeReleaseCloudflareAdapter({
  env = process.env,
  read = cloudflare,
  checkpoint,
  verifySource,
} = {}) {
  requireDispatch(env);
  if (
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(env.UNNC_LEASE_OWNER ?? "") ||
    typeof checkpoint !== "function" ||
    typeof verifySource !== "function" ||
    typeof read !== "function"
  )
    throw Error("Lease, durable checkpoint and source verification required");
  const assertLease = () => lease("assert", env.UNNC_LEASE_OWNER);
  return {
    assertLease,
    verifySource,
    checkpoint,
    async readState() {
      const active = await readActiveVersion(read);
      const latest = await read(`${route}/versions`);
      const scripts = await read("/workers/scripts");
      if (
        !Array.isArray(scripts) ||
        scripts.filter((item) => item?.id === workerName).length !== 1 ||
        !uuid.test(latest?.items?.[0]?.id ?? "")
      )
        throw Error("Worker metadata unavailable");
      const migrationTag = scripts.find(
        (item) => item.id === workerName,
      ).migration_tag;
      if (typeof migrationTag !== "string" || !migrationTag)
        throw Error("Durable Object migration tag unavailable");
      return { active, latestVersionId: latest.items[0].id, migrationTag };
    },
    async postCandidate({ bytes, contentType, strictInheritance }) {
      if (
        strictInheritance !== true ||
        !(bytes instanceof Uint8Array) ||
        !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
          contentType ?? "",
        )
      )
        throw Error("Strict retained Worker multipart required");
      return read(`${route}/versions?bindings_inherit=strict`, {
        method: "POST",
        body: bytes,
        headers: { "Content-Type": contentType },
      });
    },
    async readCandidate(id) {
      return readUploadedCandidate(id, { read });
    },
  };
}

// The surrounding release must bind verifySource and checkpoint to its tested
// build and durable journal; no fallback silently skips either requirement.
export async function uploadLargeWorkerInCoordinatedRelease({
  sha,
  configPath,
  run,
  ...dependencies
} = {}) {
  const adapter = largeReleaseCloudflareAdapter(dependencies);
  return coordinateLargeWorkerCandidate({ sha, configPath, run, ...adapter });
}

// This operation is intended for the same serialized release after the
// Worker namespace readback. The supplied inventory guard must confirm all
// pages and each namespace/name before any create; it is mandatory.
export async function createLargeContainerApplications({
  env = process.env,
  version,
  images,
  read = cloudflare,
  assertLease,
  assertAvailable = (specs) =>
    assertLargeContainerInventoryAvailable(specs, {
      token: env.CLOUDFLARE_API_TOKEN,
    }),
  checkpoint,
} = {}) {
  requireDispatch(env);
  for (const callback of [assertLease, assertAvailable, checkpoint, read])
    if (typeof callback !== "function")
      throw Error("Container release coordination unavailable");
  const specs = prepareContainerApplicationRequests({ version, images });
  await assertLease();
  await assertAvailable(specs);
  const result = [];
  for (const { kind, request } of specs) {
    await assertLease();
    const body = JSON.stringify(request);
    const requestSha256 = createHash("sha256").update(body).digest("hex");
    await checkpoint({
      phase: "container-create-starting",
      kind,
      name: request.name,
      requestSha256,
    });
    // No retry: response loss is uncertain and requires reconciliation.
    let created;
    try {
      created = await read("/containers/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    } catch (error) {
      // A received client-error response is distinct from a lost response. It
      // remains an interlocked failure; it never authorizes a retry by itself.
      if (
        error instanceof ReleaseOperationError &&
        Number.isInteger(error.httpStatus) &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500
      ) {
        const providerCodes = Array.isArray(error.serviceCodes)
          ? [
              ...new Set(
                error.serviceCodes.filter(
                  (code) =>
                    Number.isSafeInteger(code) && code > 0 && code <= 999999999,
                ),
              ),
            ].slice(0, 10)
          : [];
        await checkpoint({
          phase: "container-create-rejected",
          kind,
          name: request.name,
          requestSha256,
          httpStatus: error.httpStatus,
          providerCodes,
        });
      }
      throw error;
    }
    if (
      typeof created?.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(created.id)
    )
      throw Error("Container creation outcome unconfirmed");
    await checkpoint({
      phase: "container-created",
      kind,
      name: request.name,
      applicationId: created.id,
    });
    await assertLease();
    const confirmed = await read(
      `/containers/applications/${encodeURIComponent(created.id)}`,
    );
    if (
      confirmed?.id !== created.id ||
      confirmed.name !== request.name ||
      confirmed.scheduling_policy !== "default" ||
      confirmed.max_instances !== 1 ||
      confirmed.configuration?.instance_type !== "basic" ||
      confirmed.configuration?.image !== request.configuration.image ||
      confirmed.durable_objects?.namespace_id !==
        request.durable_objects.namespace_id
    )
      throw Error("Created container application did not read back");
    await checkpoint({
      phase: "container-verified",
      kind,
      name: request.name,
      applicationId: created.id,
    });
    result.push({ kind, applicationId: created.id });
  }
  return { applications: result, readyVerified: false, featureEnabled: false };
}

// Verify the exact saved applications again immediately before selecting a
// closed Worker version. This performs GETs only; it does not start instances.
export async function verifyLargeContainerApplications({
  version,
  images,
  applications,
  read = cloudflare,
} = {}) {
  const specs = prepareContainerApplicationRequests({ version, images });
  if (
    !Array.isArray(applications) ||
    applications.length !== 3 ||
    new Set(applications.map((row) => row?.kind)).size !== 3
  )
    throw Error("Container application receipts unavailable");
  for (const { kind, request } of specs) {
    const row = applications.find((item) => item?.kind === kind);
    if (
      typeof row?.applicationId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(row.applicationId)
    )
      throw Error("Container application receipt invalid");
    const actual = await read(
      `/containers/applications/${encodeURIComponent(row.applicationId)}`,
    );
    if (
      actual?.id !== row.applicationId ||
      actual.name !== request.name ||
      actual.scheduling_policy !== "default" ||
      actual.max_instances !== 1 ||
      actual.configuration?.instance_type !== "basic" ||
      actual.configuration?.image !== request.configuration.image ||
      actual.durable_objects?.namespace_id !==
        request.durable_objects.namespace_id
    )
      throw Error("Container application changed before selection");
  }
}
