// Fixed Cloudflare request bodies and private readiness checks. No provider
// calls occur without an explicitly supplied probe; nothing enables uploads.
import { accountId } from "./release-backup.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";

const services = [
  { kind: "pdf", binding: "LARGE_PDF_CONTAINER", className: "LargePdfContainer" },
  { kind: "office", binding: "LARGE_OFFICE_CONTAINER", className: "LargeOfficeContainer" },
  { kind: "image", binding: "LARGE_IMAGE_CONTAINER", className: "LargeImageContainer" },
];
export function prepareContainerApplicationRequests({ version, images } = {}) {
  const check = inspectLargeUploadResourceBindings(version);
  if (!check.bindingsReady || !check.switchesDisabled) throw Error("Closed Worker bindings not verified");
  if (!images || Object.keys(images).sort().join(",") !== "image,office,pdf") throw Error("Three registry digests required");
  return services.map(({ kind, binding, className }) => {
    const ref = images[kind];
    if (typeof ref !== "string" || !new RegExp(`^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`).test(ref))
      throw Error("Expected fixed Cloudflare registry image digest");
    const namespace = version.resources.bindings.find((row) => row.name === binding).namespace_id;
    if (!/^[a-f0-9]{32}$/.test(namespace)) throw Error("Unrecognized Durable Object namespace");
    return { kind, className, request: { name: `unnc-study-large-${kind}`, scheduling_policy: "default",
      instances: 0, max_instances: 1, configuration: { image: ref, instance_type: "basic" },
      durable_objects: { namespace_id: namespace } } };
  });
}

export async function verifyPrivateContainerReadiness({ probe } = {}) {
  if (typeof probe !== "function") throw Error("Private readiness transport unavailable");
  for (const { kind, binding } of services) {
    const response = await probe(binding);
    if (!(response instanceof Response) || response.status !== 200 || await response.text() !== "ready")
      throw Error(`Private ${kind} container readiness not confirmed`);
  }
  return { allPrivateContainersReady: true, uploadEnabled: false, fullUploadVerified: false };
}
