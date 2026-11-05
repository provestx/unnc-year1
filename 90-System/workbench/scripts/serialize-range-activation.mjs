// Offline preparation only. The returned bytes are not authorization to post
// or select a version; 0024, owner fence and remote acceptance remain separate.
import { isDeepStrictEqual } from "node:util";
import { bindingDeclarations } from "./release-candidate-config.mjs";
import { personalReleaseTargets as target } from "./personal-release-targets.mjs";

const flags = [
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
  "LARGE_RANGE_UPLOADS_ENABLED",
];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export async function serializeRangeActivation({ retained, active, sha } = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !uuid.test(active?.id ?? "") ||
    !(retained?.bytes instanceof Uint8Array) ||
    !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
      retained?.contentType ?? "",
    )
  )
    throw new Error("Range activation candidate unavailable");
  const bindings = active.version?.resources?.bindings;
  if (
    !Array.isArray(bindings) ||
    bindings.some((b) => !b || typeof b.name !== "string") ||
    new Set(bindings.map((b) => b.name)).size !== bindings.length ||
    active.version?.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
  )
    throw new Error("Closed range candidate unconfirmed");
  const byName = (name) => bindings.find((row) => row.name === name);
  if (
    byName("RANGE_BROWSER")?.type !== "browser" ||
    byName("DB")?.type !== "d1" ||
    byName("DB")?.id !== target.databaseId ||
    byName("DB")?.database_id !== target.databaseId ||
    byName("MATERIAL_ORIGINALS")?.type !== "r2_bucket" ||
    byName("MATERIAL_ORIGINALS")?.bucket_name !== target.originals ||
    byName("MATERIAL_CLEAN")?.type !== "r2_bucket" ||
    byName("MATERIAL_CLEAN")?.bucket_name !== target.clean ||
    byName("ASSETS")?.type !== "assets" ||
    flags.some((name) => {
      const row = byName(name);
      return row && (row.type !== "plain_text" || row.text !== "false");
    }) ||
    byName("LARGE_RANGE_UPLOADS_ENABLED")?.text !== "false"
  )
    throw new Error("Closed range bindings unconfirmed");
  const form = await new Response(retained.bytes, {
    headers: { "Content-Type": retained.contentType },
  }).formData();
  if (
    form.getAll("metadata").length !== 1 ||
    typeof form.get("metadata") !== "string"
  )
    throw new Error("Invalid range metadata");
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
    throw new Error("Retained range baseline unconfirmed");
  const metadataBinding = byName("WORKER_VERSION_METADATA");
  if (metadataBinding && metadataBinding.type !== "version_metadata")
    throw new Error("Version metadata binding conflicts");
  metadata.bindings = [
    ...metadata.bindings.filter((row) => !flags.includes(row.name)),
    ...flags.map((name) => ({ name, type: "plain_text", text: "true" })),
    ...(metadataBinding
      ? []
      : [{ name: "WORKER_VERSION_METADATA", type: "version_metadata" }]),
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
