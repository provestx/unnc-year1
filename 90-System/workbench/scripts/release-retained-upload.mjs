// Reuse the existing public-module wrapper while retaining all deployed private
// assets. Version selection never deploys assets, routes or non-version settings.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
import {
  cloudflare,
  ReleaseOperationError,
  accountId,
  workerName,
  wrangler,
} from "./release-backup.mjs";

import {
  candidateConfiguration,
  bindingDeclarations,
} from "./release-candidate-config.mjs";
import {
  closedRangeBindingDeclarations,
  closedRangeCandidateConfiguration,
} from "./release-range-browser-binding.mjs";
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
// Readback for a staged, zero-traffic candidate. This function does not
// create a deployment or change routing and never accepts a partial split.
export async function readZeroTrafficCandidate(
  activeId,
  candidateId,
  read = cloudflare,
) {
  if (
    ![activeId, candidateId].every((id) =>
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? ""),
    ) ||
    activeId === candidateId
  )
    throw new Error("Exact distinct version IDs required");
  const deployment = (await read(`${workerRoute}/deployments`))
    .deployments?.[0];
  const versions = deployment?.versions;
  if (
    !Array.isArray(versions) ||
    versions.length !== 2 ||
    versions.filter(
      (item) => item.version_id === activeId && item.percentage === 100,
    ).length !== 1 ||
    versions.filter(
      (item) => item.version_id === candidateId && item.percentage === 0,
    ).length !== 1
  )
    throw new Error("Zero-traffic candidate deployment not confirmed");
  const [active, candidate] = await Promise.all(
    [activeId, candidateId].map((id) =>
      read(`${workerRoute}/versions/${encodeURIComponent(id)}`),
    ),
  );
  if (
    ![active, candidate].every(
      (version) =>
        Array.isArray(version?.resources?.bindings) &&
        version?.resources?.script_runtime?.assets,
    )
  )
    throw new Error("Staged version resources unavailable");
  const again = (await read(`${workerRoute}/deployments`)).deployments?.[0];
  if (JSON.stringify(again?.versions) !== JSON.stringify(versions))
    throw new Error("Deployment changed during readback");
  return {
    active: { id: activeId, version: active },
    candidate: { id: candidateId, version: candidate },
  };
}

// The caller must journal before the write and hold the existing study lease.
// A rejected or uncertain deploy is not retried here; reconcile readback first.
export async function stageZeroTrafficCandidate({
  activeId,
  candidateId,
  config,
  assertLease,
  assertBackup,
  assertMaintenance,
  verifyCandidate,
  recordDispatch,
  read = cloudflare,
  run = wrangler,
} = {}) {
  if (
    typeof assertLease !== "function" ||
    typeof assertBackup !== "function" ||
    typeof assertMaintenance !== "function" ||
    typeof verifyCandidate !== "function" ||
    typeof recordDispatch !== "function" ||
    typeof config !== "string" ||
    !config
  )
    throw new Error("Staging authority unavailable");
  const validId = (id) =>
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? "");
  if (!validId(activeId) || !validId(candidateId) || activeId === candidateId)
    throw new Error("Exact distinct version IDs required");
  await assertLease();
  const baseline = await readActiveVersion(read);
  if (baseline.id !== activeId) throw new Error("Active baseline changed");
  await assertBackup();
  await assertMaintenance();
  await verifyCandidate({ active: baseline, candidateId });
  await recordDispatch({
    activeId,
    candidateId,
    phase: "zero-traffic-selection-starting",
  });
  await assertLease();
  await assertMaintenance();
  await assertBackup();
  await run([
    "versions",
    "deploy",
    `${activeId}@100%`,
    `${candidateId}@0%`,
    "--config",
    config,
    "--yes",
  ]);
  await assertLease();
  return readZeroTrafficCandidate(activeId, candidateId, read);
}

export async function serializeRetained({
  active,
  sha,
  configPath = "dist/server/wrangler.json",
  run,
  validation = false,
  preserveMaintenance = false,
  addEmailBinding = false,
  emailRecipient,
  prepareRangeBrowser = false,
}) {
  if (typeof prepareRangeBrowser !== "boolean")
    throw new Error("Range browser preparation unavailable");
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("Missing release SHA");
  // A provider switch without its inherited secret disables all AI routes.
  // Inspect the binding inventory only; never read or print its value.
  if (
    !prepareRangeBrowser &&
    !validation &&
    !active?.version?.resources?.bindings?.some(
      ({ name, type }) => name === "GRADER_API_KEY" && type === "secret_text",
    )
  )
    throw new Error("DeepSeek secret binding GRADER_API_KEY is unavailable");
  const input = JSON.parse(fs.readFileSync(configPath, "utf8"));
  // `versions upload` cannot build or roll out Containers. Refuse rather than
  // silently discarding a candidate's container declarations or migrations.
  const containers = input.containers;
  const durable = input.durable_objects?.bindings;
  const migrations = input.migrations;
  const largeClasses = new Set([
    "LargePdfContainer",
    "LargeOfficeContainer",
    "LargeImageContainer",
  ]);
  if (
    (containers !== undefined &&
      (!Array.isArray(containers) || containers.length > 0)) ||
    (durable !== undefined &&
      (!Array.isArray(durable) ||
        durable.some(
          (item) =>
            largeClasses.has(item?.class_name) ||
            [
              "LARGE_PDF_CONTAINER",
              "LARGE_OFFICE_CONTAINER",
              "LARGE_IMAGE_CONTAINER",
            ].includes(item?.name),
        ))) ||
    (migrations !== undefined &&
      (!Array.isArray(migrations) ||
        migrations.some((item) =>
          ["new_classes", "new_sqlite_classes"].some(
            (key) =>
              Array.isArray(item?.[key]) &&
              item[key].some((name) => largeClasses.has(name)),
          ),
        )))
  )
    throw new Error(
      "Container candidate needs a separately verified provisioning workflow",
    );
  // Data-only allowlist: discard build commands, hooks, environments and all
  // candidate resource/secret configuration before invoking an offline tool.
  const config = {
    account_id: accountId,
    name: workerName,
    workers_dev: false,
    preview_urls: false,
    main: input.main,
    compatibility_date: input.compatibility_date,
    compatibility_flags: input.compatibility_flags,
    rules: input.rules,
    no_bundle: true,
    find_additional_modules: true,
    assets: {
      directory: input.assets?.directory,
      binding: "ASSETS",
      run_worker_first: true,
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  prepareRetainedAssets(configPath);
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-release-upload-"),
  );
  try {
    const outfile = path.join(temporary, "upload.multipart");
    const offline = async (args) => {
      const isolatedHome = path.join(temporary, "home");
      fs.mkdirSync(isolatedHome);
      const env = Object.fromEntries(
        ["PATH", "TMPDIR", "TMP", "TEMP", "SYSTEMROOT", "WINDIR"]
          .filter((key) => process.env[key])
          .map((key) => [key, process.env[key]]),
      );
      Object.assign(env, {
        HOME: isolatedHome,
        XDG_CONFIG_HOME: isolatedHome,
        WRANGLER_REGISTRY_PATH: isolatedHome,
        MINIFLARE_REGISTRY_PATH: isolatedHome,
      });
      return wrangler(args, undefined, env);
    };
    await (run ?? offline)([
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
    metadata.bindings = (
      prepareRangeBrowser ? closedRangeBindingDeclarations : bindingDeclarations
    )(active.version.resources.bindings, {
      addEmailBinding,
      emailRecipient,
      preserveMaintenance,
      forceDeepSeek: !prepareRangeBrowser && !validation,
    });
    metadata.keep_bindings = [
      "plain_text",
      "json",
      "secret_text",
      "secret_key",
    ];
    metadata.annotations = {
      "workers/message": validation
        ? `UNNC upload-validation ${sha} DO-NOT-DEPLOY`
        : `UNNC Study 1.1 ${sha}`,
      "workers/tag": sha.slice(0, 12),
    };
    form.set("metadata", JSON.stringify(metadata));
    const encoded = new Response(form);
    return {
      bytes: Buffer.from(await encoded.arrayBuffer()),
      contentType: encoded.headers.get("Content-Type"),
    };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
const candidateIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const candidateReadWaits = [1000, 2000, 4000, 8000];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A successful POST is never repeated. Only this exact candidate's explicit
// not-yet-readable response gets bounded GET retries; all other errors fail.
export async function readUploadedCandidate(
  id,
  { read = cloudflare, wait = pause } = {},
) {
  if (typeof id !== "string" || !candidateIdPattern.test(id))
    throw new Error("Version upload returned no candidate ID");
  const route = `${workerRoute}/versions/${encodeURIComponent(id)}`;
  for (let attempt = 0; ; attempt++) {
    try {
      return await read(route);
    } catch (error) {
      if (
        !(error instanceof ReleaseOperationError) ||
        error.httpStatus !== 404 ||
        !Array.isArray(error.serviceCodes) ||
        error.serviceCodes.length !== 1 ||
        error.serviceCodes[0] !== 100146 ||
        attempt >= candidateReadWaits.length
      )
        throw error;
      await wait(candidateReadWaits[attempt]);
    }
  }
}
export async function uploadRetained({
  active,
  sha,
  configPath,
  run,
  read = cloudflare,
  wait = pause,
  log = (record) => console.log(JSON.stringify(record)),
  onUploaded = async () => {},
  onUploadStarted = async () => {},
  onUploadRejected = async () => {},
  addEmailBinding = false,
  emailRecipient,
  prepareRangeBrowser = false,
  preserveMaintenance = false,
}) {
  const multipart = await serializeRetained({
    active,
    sha,
    configPath,
    run,
    addEmailBinding,
    emailRecipient,
    prepareRangeBrowser,
    preserveMaintenance,
  });
  await onUploadStarted();
  let result;
  try {
    result = await read(`${workerRoute}/versions?bindings_inherit=strict`, {
      method: "POST",
      body: multipart.bytes,
      headers: { "Content-Type": multipart.contentType },
    });
  } catch (error) {
    if (
      error instanceof ReleaseOperationError &&
      [400, 401, 403, 404, 422].includes(error.httpStatus)
    )
      await onUploadRejected();
    throw error;
  }
  if (typeof result?.id !== "string" || !candidateIdPattern.test(result.id))
    throw new Error("Version upload returned no candidate ID");
  // Persist the exact ID before a potentially lost candidate GET response.
  await onUploaded(result.id);
  log({
    event: "retained-version-uploaded",
    candidateVersionId: result.id,
    sourceSha: sha,
  });
  const candidate = await readUploadedCandidate(result.id, { read, wait });
  if (
    !(prepareRangeBrowser
      ? closedRangeCandidateConfiguration(active.version, candidate, {
          addEmailBinding,
          emailRecipient,
          sourceSha: sha,
          preserveMaintenance,
        })
      : candidateConfiguration(active.version, candidate, {
          addEmailBinding,
          emailRecipient,
          preserveMaintenance,
          forceDeepSeek: true,
        }).valid)
  )
    throw new Error("Uploaded candidate configuration did not read back");
  return result.id;
}
export async function selectVersion(id, config, run = wrangler) {
  if (!/^[a-f0-9-]{36}$/.test(id ?? ""))
    throw new Error("Invalid Worker version ID");
  await run(["versions", "deploy", `${id}@100%`, "--config", config, "--yes"]);
}
