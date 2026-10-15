// Server-owned stage transport only. The child compiles locally with dry-run;
// the sole network mutation uploads one undeployed version at the fixed target.
// API acceptance is not independent approval or proof of a content readback.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";
import { validStateVersion } from "./release-version.mjs";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "./reviewed-resource-binding-delta.mjs";

const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
});
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/" +
  target.accountId +
  "/workers/scripts/" +
  target.workerName +
  "/versions?bindings_inherit=strict";
const types = new Set([
  "application/javascript+module",
  "application/javascript",
  "application/wasm",
  "text/plain",
  "application/octet-stream",
]);
const metadataFields = new Set([
  "main_module",
  "bindings",
  "compatibility_date",
  "compatibility_flags",
  "keep_bindings",
  "annotations",
  "keep_assets",
  "assets",
  "placement",
  "limits",
  "cache_options",
]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fail = () => {
  throw new Error("Retained version upload unavailable; release closed");
};
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) =>
  record(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const name = (value) =>
  typeof value === "string" &&
  value.length <= 240 &&
  /^[A-Za-z0-9_./-]+$/.test(value) &&
  !value.startsWith("/") &&
  value.split("/").every((part) => part && part !== "." && part !== "..");
const additions = [...materialR2Additions, ...stage2VariableAdditions];
function baselineBindings(before) {
  if (
    !record(before) ||
    before.accountId !== target.accountId ||
    before.workerName !== target.workerName ||
    !uuid.test(before.activeVersionId ?? "") ||
    before.activeVersionId !== before.latestVersionId ||
    !Array.isArray(before.bindings) ||
    !before.bindings.length ||
    before.bindings.length > 4096
  )
    fail();
  const names = new Set();
  for (const binding of before.bindings) {
    if (
      !record(binding) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(binding.name ?? "") ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(binding.type ?? "") ||
      names.has(binding.name) ||
      additions.some((item) => item.name === binding.name) ||
      (binding.type === "secret_text"
        ? !exact(binding, ["name", "type"])
        : !/^[a-f0-9]{64}$/.test(binding.fingerprint ?? ""))
    )
      fail();
    names.add(binding.name);
  }
  if (
    !before.bindings.some(
      (item) =>
        item.name === "DB" &&
        item.type === "d1" &&
        item.database_id === "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    ) ||
    !before.bindings.some(
      (item) => item.name === "ASSETS" && item.type === "assets",
    ) ||
    ![
      "SESSION_SECRET",
      "LOGIN_PASSWORD_HASH",
      "REGISTRATION_PASSWORD_HASH",
    ].every((required) =>
      before.bindings.some(
        (item) => item.name === required && item.type === "secret_text",
      ),
    )
  )
    fail();
  return new Map(
    before.bindings.map((binding) => [
      binding.name,
      Object.freeze({ ...binding }),
    ]),
  );
}
function checkedFile(filename, maximum) {
  if (fs.lstatSync(filename).isSymbolicLink()) fail();
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size > maximum) fail();
  const raw = fs.readFileSync(filename);
  if (raw.length !== stat.size) fail();
  return raw;
}
function checkMetadata(metadata, sourceCommit, expectedVersion) {
  if (
    !record(metadata) ||
    Object.keys(metadata).some((key) => !metadataFields.has(key)) ||
    !name(metadata.main_module) ||
    metadata.keep_assets !== true ||
    !exact(metadata.assets, ["config"]) ||
    !exact(metadata.assets.config, ["run_worker_first"]) ||
    metadata.assets.config.run_worker_first !== true ||
    !/^\d{4}-\d{2}-\d{2}$/.test(metadata.compatibility_date ?? "") ||
    (metadata.compatibility_flags !== undefined &&
      (!Array.isArray(metadata.compatibility_flags) ||
        metadata.compatibility_flags.some(
          (flag) => typeof flag !== "string",
        ))) ||
    !Array.isArray(metadata.keep_bindings) ||
    [...metadata.keep_bindings].sort().join(",") !==
      "json,plain_text,secret_key,secret_text" ||
    !exact(metadata.annotations, ["workers/message", "workers/tag"]) ||
    metadata.annotations["workers/tag"] !== expectedVersion ||
    metadata.annotations["workers/message"] !==
      "Approved code-only " + expectedVersion + " " + sourceCommit ||
    !Array.isArray(metadata.bindings) ||
    !metadata.bindings.length
  )
    fail();
  const names = new Set();
  for (const binding of metadata.bindings) {
    if (
      !record(binding) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(binding.name ?? "") ||
      typeof binding.type !== "string" ||
      names.has(binding.name) ||
      ["secret_text", "secret_key"].includes(binding.type)
    )
      fail();
    if (
      binding.type === "inherit" &&
      (!Object.keys(binding).every((key) =>
        ["name", "type", "version_id"].includes(key),
      ) ||
        (binding.version_id !== undefined && binding.version_id !== "latest"))
    )
      fail();
    names.add(binding.name);
  }
  if (
    !metadata.bindings.some(
      (binding) =>
        binding.name === "ASSETS" &&
        ["assets", "inherit"].includes(binding.type),
    )
  )
    fail();
}
function retainedMetadata(metadata, baseline) {
  for (const binding of metadata.bindings) {
    const addition = additions.find((item) => item.name === binding.name);
    if (addition) {
      if (stagedEvidenceDigest(binding) !== stagedEvidenceDigest(addition))
        fail();
      continue;
    }
    const before = baseline.get(binding.name);
    if (!before) fail();
    if (binding.type === "inherit") continue;
    // A source/config change cannot replace any pre-existing binding value.
    const fingerprint = { ...binding };
    if (binding.type === "d1") {
      fingerprint.database_id = binding.database_id ?? binding.id;
      delete fingerprint.id;
    }
    if (
      before.type !== binding.type ||
      stagedEvidenceDigest(fingerprint) !== before.fingerprint
    )
      fail();
  }
  if (
    !additions.every((expected) =>
      metadata.bindings.some(
        (binding) =>
          stagedEvidenceDigest(binding) === stagedEvidenceDigest(expected),
      ),
    )
  )
    fail();
  return {
    ...metadata,
    // Inherit from the freshly checked latest upload without ever copying
    // private values. Only the four independently checked 1.0 additions differ.
    bindings: [...baseline.keys()]
      .sort()
      .map((binding) => ({ name: binding, type: "inherit" }))
      .concat(additions),
  };
}
async function localUpload(raw, sourceCommit, expectedVersion) {
  // Wrangler 4.92 --outfile serializes its FormData without a separate header.
  // Read the leading delimiter, then let the standard multipart parser decode it.
  const firstLine = raw
    .subarray(0, 160)
    .toString("latin1")
    .match(/^--([A-Za-z0-9'()+_,.\/:=?-]{1,70})\r\n/);
  if (!firstLine) fail();
  const contentType = "multipart/form-data; boundary=" + firstLine[1];
  const form = await new Response(raw, {
    headers: { "content-type": contentType },
  }).formData();
  let metadata;
  const seen = new Set(),
    modules = [];
  let total = 0;
  for (const [part, file] of form) {
    if (seen.has(part)) fail();
    seen.add(part);
    if (part === "metadata") {
      if (typeof file !== "string" || Buffer.byteLength(file) > 4 * 1024 * 1024)
        fail();
      metadata = JSON.parse(file);
      continue;
    }
    if (
      !name(part) ||
      !(file instanceof File) ||
      file.name !== part ||
      !types.has(file.type) ||
      file.size > 64 * 1024 * 1024 ||
      modules.length >= 4096
    )
      fail();
    const bytes = Buffer.from(await file.arrayBuffer());
    total += bytes.length;
    if (total > 128 * 1024 * 1024) fail();
    modules.push({ name: part, type: file.type, bytes });
  }
  checkMetadata(metadata, sourceCommit, expectedVersion);
  if (
    !modules.some(
      (file) =>
        file.name === metadata.main_module &&
        file.type === "application/javascript+module",
    )
  )
    fail();
  modules.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const artifactManifest = {
    schemaVersion: "unnc-worker-modules-v1",
    entrypoint: metadata.main_module,
    modules: modules.map((file) => ({
      name: file.name,
      type: file.type,
      bytes: file.bytes.length,
      sha256: hash(file.bytes),
    })),
  };
  return { metadata, artifactManifest, modules };
}
async function within(action, signal) {
  if (signal.aborted) fail();
  let aborted;
  try {
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise((_, reject) => {
        aborted = () => reject(new Error("Upload timed out"));
        signal.addEventListener("abort", aborted, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", aborted);
  }
}
async function accepted(response, signal) {
  if (
    !(response instanceof Response) ||
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== endpoint) ||
    !response.body ||
    !/^application\/json(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    )
  )
    fail();
  const reader = response.body.getReader(),
    chunks = [];
  let total = 0;
  try {
    for (;;) {
      const part = await within(() => reader.read(), signal);
      if (part.done) break;
      total += part.value.byteLength;
      if (total > 1024 * 1024) fail();
      chunks.push(part.value);
    }
    const raw = Buffer.concat(chunks, total),
      data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (
      signal.aborted ||
      data?.success !== true ||
      !record(data.result) ||
      !uuid.test(data.result.id ?? "") ||
      (data.errors !== undefined &&
        (!Array.isArray(data.errors) || data.errors.length !== 0))
    )
      fail();
    return { versionId: data.result.id, responseBodySha256: hash(raw) };
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function uploadRetainedVersion({
  configPath,
  sourceCommit,
  expectedVersion,
  execute,
  request,
  beforeUpload,
  beforeState,
  now = Date.now,
} = {}) {
  let temporary, response;
  try {
    if (
      !/^[a-f0-9]{40}$/.test(sourceCommit ?? "") ||
      !validStateVersion(expectedVersion) ||
      expectedVersion.length > 100 ||
      [execute, request, beforeUpload, now].some(
        (port) => typeof port !== "function",
      )
    )
      fail();
    const baseline = baselineBindings(beforeState);
    const root = fs.realpathSync(process.cwd());
    if (
      typeof configPath !== "string" ||
      path.resolve(configPath) !== path.join(root, "dist/server/wrangler.json")
    )
      fail();
    for (const directory of ["dist", "dist/server"])
      if (fs.lstatSync(path.join(root, directory)).isSymbolicLink()) fail();
    const configBytes = checkedFile(configPath, 4 * 1024 * 1024),
      config = JSON.parse(configBytes);
    if (
      config.name !== target.workerName ||
      config.account_id !== target.accountId ||
      config.assets ||
      config.site ||
      config.build?.command ||
      config.containers?.length ||
      config.unsafe?.capnp ||
      config.keep_vars !== true
    )
      fail();
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-retained-dryrun-"));
    fs.chmodSync(temporary, 0o700);
    const outfile = path.join(temporary, "upload.multipart");
    const args = [
      "node_modules/wrangler/bin/wrangler.js",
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
      "--message",
      "Approved code-only " + expectedVersion + " " + sourceCommit,
      "--tag",
      expectedVersion,
    ];
    const startedAt = now();
    const child = await execute(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 300000,
      maxBuffer: 4 * 1024 * 1024,
      // No parent credentials, NODE_OPTIONS, alternate API URL, dotenv values,
      // metrics or global Wrangler auth/config is available to this dry run.
      env: {
        HOME: temporary,
        TMPDIR: temporary,
        PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
        CI: "true",
        WRANGLER_HIDE_BANNER: "true",
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_SEND_ERROR_REPORTS: "false",
      },
    });
    const finishedAt = now();
    if (
      !record(child) ||
      child.error ||
      (child.code !== undefined && child.code !== 0) ||
      (child.status !== undefined && child.status !== 0) ||
      (child.signal !== undefined && child.signal !== null) ||
      typeof child.stdout !== "string" ||
      typeof child.stderr !== "string" ||
      !Number.isSafeInteger(startedAt) ||
      !Number.isSafeInteger(finishedAt) ||
      finishedAt < startedAt ||
      finishedAt - startedAt > 300000
    )
      fail();
    const raw = checkedFile(outfile, 136 * 1024 * 1024);
    const local = await localUpload(raw, sourceCommit, expectedVersion);
    const metadata = retainedMetadata(local.metadata, baseline);
    const uploadForm = new FormData();
    uploadForm.set("metadata", JSON.stringify(metadata));
    for (const file of local.modules)
      uploadForm.set(
        file.name,
        new File([file.bytes], file.name, { type: file.type }),
      );
    const serialized = new Response(uploadForm),
      contentType = serialized.headers.get("content-type");
    const uploadBytes = Buffer.from(await serialized.arrayBuffer()),
      requestBodySha256 = hash(uploadBytes);
    if (
      !contentType ||
      hash(checkedFile(configPath, 4 * 1024 * 1024)) !== hash(configBytes)
    )
      fail();
    // The owner reasserts the lease and fresh active/latest/task/binding state
    // after compilation. An unresolvable latest inherit must fail, never drop.
    await beforeUpload();
    const signal = AbortSignal.timeout(30000);
    const pending = Promise.resolve().then(() =>
      request(endpoint, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "Content-Type": contentType },
        body: new Blob([uploadBytes], { type: contentType }),
      }),
    );
    pending.then(
      (late) => {
        if (signal.aborted && late instanceof Response)
          late.body?.cancel().catch(() => {});
      },
      () => {},
    );
    response = await within(() => pending, signal);
    const acknowledgement = await accepted(response, signal);
    return {
      versionId: acknowledgement.versionId,
      artifactManifest: local.artifactManifest,
      modules: local.modules,
      uploadReceipt: {
        schemaVersion: "unnc-accepted-upload-v1",
        accepted: true,
        ...target,
        versionId: acknowledgement.versionId,
        artifactManifestSha256: stagedEvidenceDigest(local.artifactManifest),
        requestBodySha256,
        responseBodySha256: acknowledgement.responseBodySha256,
        httpStatus: 200,
        dryRun: {
          command: [process.execPath, ...args],
          exitCode: 0,
          signal: null,
          startedAt,
          finishedAt,
          multipartSha256: hash(raw),
          stdoutSha256: hash(child.stdout),
          stderrSha256: hash(child.stderr),
        },
      },
    };
  } catch {
    fail();
  } finally {
    if (response instanceof Response) response.body?.cancel().catch(() => {});
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}
