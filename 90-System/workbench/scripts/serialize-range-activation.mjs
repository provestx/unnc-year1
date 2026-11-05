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

export function assertClosedRangeCandidate(active, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !uuid.test(active?.id ?? ""))
    throw new Error("Closed range candidate unconfirmed");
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
  return bindings;
}

export async function serializeRangeActivation({ retained, active, sha } = {}) {
  if (
    !(retained?.bytes instanceof Uint8Array) ||
    !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
      retained?.contentType ?? "",
    )
  )
    throw new Error("Range activation candidate unavailable");
  const bindings = assertClosedRangeCandidate(active, sha);
  const byName = (name) => bindings.find((row) => row.name === name);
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

// Provider readback must preserve the closed candidate's resources and enable
// exactly the reviewed range switches. This does not prove browser acceptance.
export function validateRangeActivatedCandidate(before, after, sha) {
  const old = assertClosedRangeCandidate(before, sha);
  const next = after?.resources?.bindings;
  if (
    !Array.isArray(next) ||
    next.some((row) => !row || typeof row.name !== "string") ||
    new Set(next.map((row) => row.name)).size !== next.length ||
    after.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
  )
    throw new Error("Range activation readback unconfirmed");
  const lookup = (name) => next.find((row) => row.name === name);
  if (
    flags.some(
      (name) =>
        lookup(name)?.type !== "plain_text" || lookup(name)?.text !== "true",
    )
  )
    throw new Error("Range activation switches unconfirmed");
  const meta = old.find((row) => row.name === "WORKER_VERSION_METADATA");
  const expectedNames = new Set([
    ...old.map((row) => row.name),
    ...flags,
    "WORKER_VERSION_METADATA",
  ]);
  if (
    next.length !== expectedNames.size ||
    next.some((row) => !expectedNames.has(row.name)) ||
    lookup("WORKER_VERSION_METADATA")?.type !== "version_metadata" ||
    (meta && !isDeepStrictEqual(meta, lookup("WORKER_VERSION_METADATA"))) ||
    old.some(
      (row) =>
        !flags.includes(row.name) && !isDeepStrictEqual(row, lookup(row.name)),
    )
  )
    throw new Error("Range activation retained bindings changed");
  const assets = (version) => version?.resources?.script_runtime?.assets;
  const beforeAssets = assets(before.version),
    afterAssets = assets(after);
  if (
    !beforeAssets ||
    !afterAssets ||
    !isDeepStrictEqual(
      Object.fromEntries(
        Object.entries(beforeAssets).filter(
          ([key]) =>
            !["run_worker_first", "raw_run_worker_first"].includes(key),
        ),
      ),
      Object.fromEntries(
        Object.entries(afterAssets).filter(
          ([key]) =>
            !["run_worker_first", "raw_run_worker_first"].includes(key),
        ),
      ),
    ) ||
    !(
      afterAssets.run_worker_first === true ||
      afterAssets.raw_run_worker_first === true
    )
  )
    throw new Error("Range activation retained assets changed");
}
