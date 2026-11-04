// Offline multipart assembly only. This does not upload, provision containers,
// apply a migration, select traffic, or enable uploads.
import { bindingDeclarations } from "./release-candidate-config.mjs";
import { serializeRetained } from "./release-retained-upload.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const additions = Object.freeze([
  {
    name: "LARGE_PDF_CONTAINER",
    type: "durable_object_namespace",
    class_name: "LargePdfContainer",
  },
  {
    name: "LARGE_OFFICE_CONTAINER",
    type: "durable_object_namespace",
    class_name: "LargeOfficeContainer",
  },
  {
    name: "LARGE_IMAGE_CONTAINER",
    type: "durable_object_namespace",
    class_name: "LargeImageContainer",
  },
]);
const flags = [
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
];
const versionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );

// Supply an ordinary retained-upload build config, not a container config:
// the existing serializer deliberately rejects unprovisioned containers.
export async function serializeRetainedLargeWorker({
  active,
  sha,
  configPath,
  run,
  latestVersionId,
  observedMigrationTag,
} = {}) {
  const source = path.resolve(configPath ?? "dist/server/wrangler.json");
  const server = path.dirname(source),
    client = path.join(path.dirname(server), "client");
  const config = JSON.parse(fs.readFileSync(source, "utf8"));
  if (
    typeof config.assets?.directory !== "string" ||
    path.resolve(server, config.assets.directory) !== client
  )
    throw Error("Retained candidate needs the verified sibling client build");
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-large-worker-build-"),
  );
  try {
    fs.cpSync(server, path.join(temporary, "server"), {
      recursive: true,
      errorOnExist: true,
    });
    fs.cpSync(client, path.join(temporary, "client"), {
      recursive: true,
      errorOnExist: true,
    });
    const retained = await serializeRetained({
      active,
      sha,
      configPath: path.join(temporary, "server", path.basename(source)),
      run,
      preserveMaintenance: true,
    });
    return await serializeLargeWorkerCandidate({
      retained,
      active,
      latestVersionId,
      observedMigrationTag,
    });
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export async function serializeLargeWorkerCandidate({
  retained,
  active,
  latestVersionId,
  observedMigrationTag,
} = {}) {
  const bindings = active?.version?.resources?.bindings;
  if (
    !versionId.test(active?.id ?? "") ||
    active.id !== latestVersionId ||
    !Array.isArray(bindings) ||
    typeof observedMigrationTag !== "string" ||
    !/^[a-zA-Z0-9_.-]{1,100}$/.test(observedMigrationTag) ||
    ["v2-large-pdf", "v3-large-office", "v4-large-image"].includes(
      observedMigrationTag,
    )
  )
    throw Error(
      "Exact active/latest version and previously observed migration tag required",
    );
  if (
    bindings.some(
      (row) =>
        !row || typeof row.name !== "string" || typeof row.type !== "string",
    ) ||
    new Set(bindings.map((row) => row.name)).size !== bindings.length ||
    additions.some((expected) =>
      bindings.some(
        (row) =>
          row.name === expected.name || row.class_name === expected.class_name,
      ),
    )
  )
    throw Error(
      "Existing binding or class conflicts with large upload candidate",
    );
  if (
    flags.some((name) => {
      const row = bindings.find((binding) => binding.name === name);
      return row && (row.type !== "plain_text" || row.text !== "false");
    })
  )
    throw Error("Large upload switches must be explicitly off or absent");
  if (
    !(retained?.bytes instanceof Uint8Array) ||
    typeof retained.contentType !== "string" ||
    !retained.contentType.startsWith("multipart/form-data;")
  )
    throw Error("Retained Worker upload unavailable");
  const form = await new Response(retained.bytes, {
    headers: { "Content-Type": retained.contentType },
  }).formData();
  if (
    form.getAll("metadata").length !== 1 ||
    typeof form.get("metadata") !== "string"
  )
    throw Error("Invalid Worker metadata");
  const metadata = JSON.parse(form.get("metadata"));
  if (
    metadata.keep_assets !== true ||
    metadata.assets?.config?.run_worker_first !== true ||
    metadata.migrations !== undefined ||
    canonical(metadata.bindings) !==
      canonical(bindingDeclarations(bindings, { preserveMaintenance: true })) ||
    canonical(metadata.keep_bindings) !==
      canonical(["plain_text", "json", "secret_text", "secret_key"])
  )
    throw Error(
      "Retained Worker upload does not preserve the expected baseline",
    );
  metadata.bindings.push(...additions);
  metadata.migrations = {
    old_tag: observedMigrationTag,
    new_tag: "v4-large-image",
    steps: additions.map(({ class_name }) => ({
      new_sqlite_classes: [class_name],
    })),
  };
  form.set("metadata", JSON.stringify(metadata));
  const encoded = new Response(form);
  return {
    bytes: Buffer.from(await encoded.arrayBuffer()),
    contentType: encoded.headers.get("Content-Type"),
    activeVersionId: active.id,
    deployable: false,
  };
}
