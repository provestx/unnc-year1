// Fixed Cloudflare request bodies and private readiness checks. No provider
// calls occur without an explicitly supplied probe; nothing enables uploads.
import { accountId } from "./release-backup.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";

const services = [
  {
    kind: "pdf",
    binding: "LARGE_PDF_CONTAINER",
    className: "LargePdfContainer",
  },
  {
    kind: "office",
    binding: "LARGE_OFFICE_CONTAINER",
    className: "LargeOfficeContainer",
  },
  {
    kind: "image",
    binding: "LARGE_IMAGE_CONTAINER",
    className: "LargeImageContainer",
  },
];
export function prepareContainerApplicationRequests({ version, images } = {}) {
  const check = inspectLargeUploadResourceBindings(version);
  if (!check.bindingsReady || !check.switchesDisabled)
    throw Error("Closed Worker bindings not verified");
  if (!images || Object.keys(images).sort().join(",") !== "image,office,pdf")
    throw Error("Three registry digests required");
  return services.map(({ kind, binding, className }) => {
    const ref = images[kind];
    if (
      typeof ref !== "string" ||
      !new RegExp(
        `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
      ).test(ref)
    )
      throw Error("Expected fixed Cloudflare registry image digest");
    const namespace = version.resources.bindings.find(
      (row) => row.name === binding,
    ).namespace_id;
    if (!/^[a-f0-9]{32}$/.test(namespace))
      throw Error("Unrecognized Durable Object namespace");
    return {
      kind,
      className,
      request: {
        name: `unnc-study-large-${kind}`,
        scheduling_policy: "default",
        instances: 0,
        max_instances: 1,
        configuration: { image: ref, instance_type: "basic" },
        durable_objects: { namespace_id: namespace },
      },
    };
  });
}

export async function verifyPrivateContainerReadiness({ probe } = {}) {
  if (typeof probe !== "function")
    throw Error("Private readiness transport unavailable");
  for (const { kind, binding } of services) {
    const response = await probe(binding, {
      signal: AbortSignal.timeout(30000),
    });
    if (
      !(response instanceof Response) ||
      response.status !== 200 ||
      !response.body
    )
      throw Error(`Private ${kind} container readiness not confirmed`);
    const reader = response.body.getReader(),
      bytes = [];
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        if (bytes.length + part.value.length > 5)
          throw Error(`Private ${kind} container readiness not confirmed`);
        bytes.push(...part.value);
      }
      if (new TextDecoder().decode(Uint8Array.from(bytes)) !== "ready")
        throw Error(`Private ${kind} container readiness not confirmed`);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return {
    allPrivateContainersReady: true,
    uploadEnabled: false,
    fullUploadVerified: false,
  };
}

// Only a Wrangler dev server bound to the runner's loopback is accepted.
export function createLoopbackHealthProbe({ port, request = fetch } = {}) {
  if (
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof request !== "function"
  )
    throw Error("Loopback probe transport unavailable");
  const paths = {
    LARGE_PDF_CONTAINER: "pdf",
    LARGE_OFFICE_CONTAINER: "office",
    LARGE_IMAGE_CONTAINER: "image",
  };
  return async (binding, { signal } = {}) => {
    const kind = paths[binding];
    if (!kind) throw Error("Unknown private health binding");
    return request(`http://127.0.0.1:${port}/ready/${kind}`, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal,
    });
  };
}
