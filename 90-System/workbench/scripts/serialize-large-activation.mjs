// Offline candidate preparation only. No network, deployment or traffic change.
import { isDeepStrictEqual } from "node:util";
import { bindingDeclarations } from "./release-candidate-config.mjs";
import { inspectLargeUploadResourceBindings } from "./large-upload-resource-check.mjs";

const flags = [
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
];
export async function serializeLargeActivation({
  retained,
  active,
  sha,
  includeDispatchMetadata = false,
} = {}) {
  if (typeof includeDispatchMetadata !== "boolean")
    throw Error("Invalid dispatch metadata option");
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !(retained?.bytes instanceof Uint8Array) ||
    !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
      retained?.contentType ?? "",
    )
  )
    throw Error("Retained candidate unavailable");
  const bindings = active?.version?.resources?.bindings;
  const readiness = inspectLargeUploadResourceBindings(active?.version);
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(active?.id ?? "") ||
    !readiness.bindingsReady ||
    !readiness.switchesDisabled ||
    active.version.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
  )
    throw Error("Closed candidate unavailable");
  const form = await new Response(retained.bytes, {
    headers: { "Content-Type": retained.contentType },
  }).formData();
  if (
    form.getAll("metadata").length !== 1 ||
    typeof form.get("metadata") !== "string"
  )
    throw Error("Invalid metadata");
  const metadata = JSON.parse(form.get("metadata"));
  if (
    metadata.keep_assets !== true ||
    metadata.assets?.config?.run_worker_first !== true ||
    metadata.migrations !== undefined ||
    metadata.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}` ||
    !isDeepStrictEqual(metadata.keep_bindings, [
      "plain_text",
      "json",
      "secret_text",
      "secret_key",
    ]) ||
    !isDeepStrictEqual(
      metadata.bindings,
      bindingDeclarations(bindings, { preserveMaintenance: true }),
    )
  )
    throw Error("Retained candidate did not preserve the closed baseline");
  if (
    includeDispatchMetadata &&
    bindings.some((binding) => binding.name === "WORKER_VERSION_METADATA")
  )
    throw Error("Version metadata binding already exists");
  metadata.bindings = [
    ...metadata.bindings.filter((item) => !flags.includes(item.name)),
    ...flags.map((name) => ({ name, type: "plain_text", text: "true" })),
    ...(includeDispatchMetadata
      ? [{ name: "WORKER_VERSION_METADATA", type: "version_metadata" }]
      : []),
  ];
  form.set("metadata", JSON.stringify(metadata));
  const encoded = new Response(form);
  return {
    bytes: Buffer.from(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("Content-Type"),
    activeVersionId: active.id,
    deployable: false,
  };
}
