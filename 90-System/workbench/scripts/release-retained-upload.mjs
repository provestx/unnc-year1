// Reuse the existing public-module wrapper while retaining all deployed private
// assets. Version selection never deploys assets, routes or non-version settings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
import {
  cloudflare,
  accountId,
  workerName,
  wrangler,
} from "./release-backup.mjs";

import {
  releaseVariables,
  candidateConfiguration,
} from "./release-candidate-config.mjs";
export { releaseVariables } from "./release-candidate-config.mjs";
const workerRoute = `/workers/scripts/${workerName}`;
export async function readActiveVersion(read = cloudflare) {
  // Shape evidenced by real GET /deployments and /versions/{id}, run 38894367042.
  const deployment = (await read(`${workerRoute}/deployments`)).deployments[0];
  if (
    deployment?.versions?.length !== 1 ||
    deployment.versions[0].percentage !== 100
  )
    throw new Error("A split deployment needs an explicit rollback decision");
  const id = deployment.versions[0].version_id;
  const version = await read(
    `${workerRoute}/versions/${encodeURIComponent(id)}`,
  );
  if (
    !Array.isArray(version?.resources?.bindings) ||
    !version?.resources?.script_runtime?.assets
  )
    throw new Error("Active version has no retained production assets");
  return { id, version };
}
export async function uploadRetained({
  active,
  sha,
  configPath = "dist/server/wrangler.json",
  run = wrangler,
  read = cloudflare,
}) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("Missing release SHA");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.account_id = accountId;
  config.name = workerName;
  config.workers_dev = false;
  config.preview_urls = false;
  // The CI Worker is already compiled. Serialize its modules unchanged rather
  // than running a second bundling pass over the tested output.
  config.no_bundle = true;
  config.find_additional_modules = true;
  // Every production resource/secret is inherited from the active version.
  // Do not ask Wrangler to resolve the build's local fixture resources.
  for (const key of [
    "d1_databases",
    "r2_buckets",
    "durable_objects",
    "migrations",
    "vars",
    "kv_namespaces",
    "queues",
    "services",
  ])
    delete config[key];
  config.assets = {
    ...config.assets,
    binding: "ASSETS",
    run_worker_first: true,
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  prepareRetainedAssets(configPath);
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-release-upload-"),
  );
  try {
    const outfile = path.join(temporary, "upload.multipart");
    await run([
      "versions",
      "upload",
      "--dry-run",
      "--config",
      configPath,
      "--env-file",
      "/dev/null",
      "--upload-source-maps=false",
      "--outdir",
      path.join(temporary, "bundle"),
      "--outfile",
      outfile,
    ]);
    const raw = fs.readFileSync(outfile);
    const boundary = raw
      .subarray(0, 160)
      .toString("latin1")
      .match(/^--([^\r\n]+)\r\n/)?.[1];
    if (!boundary)
      throw new Error("Wrangler did not serialize a multipart upload");
    const form = await new Response(raw, {
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    }).formData();
    const metadata = JSON.parse(form.get("metadata"));
    if (
      metadata.keep_assets !== true ||
      metadata.assets?.config?.run_worker_first !== true
    )
      throw new Error(
        "Serialized upload lost private asset retention or Worker authentication routing",
      );
    // Read names only: never copy deployed secret or plaintext values into logs.
    const names = active.version.resources.bindings.map(
      (binding) => binding.name,
    );
    if (new Set(names).size !== names.length)
      throw new Error("Duplicate production binding name");
    if (
      !["ASSETS", "DB", "MATERIAL_ORIGINALS", "MATERIAL_CLEAN"].every((name) =>
        names.includes(name),
      )
    )
      throw new Error("Required existing production bindings are missing");
    metadata.bindings = [
      ...names
        .filter((name) => !Object.hasOwn(releaseVariables, name))
        .map((name) => ({ name, type: "inherit" })),
      ...Object.entries(releaseVariables).map(([name, text]) => ({
        name,
        type: "plain_text",
        text,
      })),
    ];
    metadata.keep_bindings = [
      "plain_text",
      "json",
      "secret_text",
      "secret_key",
    ];
    metadata.annotations = {
      "workers/message": `UNNC Study 1.1 ${sha}`,
      "workers/tag": sha.slice(0, 12),
    };
    form.set("metadata", JSON.stringify(metadata));
    const result = await read(
      `${workerRoute}/versions?bindings_inherit=strict`,
      { method: "POST", body: form },
    );
    if (typeof result?.id !== "string")
      throw new Error("Version upload returned no candidate ID");
    const candidate = await read(
      `${workerRoute}/versions/${encodeURIComponent(result.id)}`,
    );
    if (!candidateConfiguration(active.version, candidate).valid)
      throw new Error("Uploaded candidate configuration did not read back");
    return result.id;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
export async function selectVersion(id, config, run = wrangler) {
  if (!/^[a-f0-9-]{36}$/.test(id ?? ""))
    throw new Error("Invalid Worker version ID");
  await run(["versions", "deploy", `${id}@100%`, "--config", config, "--yes"]);
}
