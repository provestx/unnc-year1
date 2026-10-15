// Stage only: collect actual child/readback evidence for independent review.
// This module creates no approval, selects no traffic, and installs no transport.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { prepareRetainedAssets } from "./retain-production-assets.mjs";
import { assertReviewedProductionMigrationExecution } from "./reviewed-migration-execution.mjs";
import { reviewedMigrationLeaseOwner } from "./reviewed-migration-lease.mjs";
import { reviewedReleaseFileJsonBytes } from "./reviewed-release-file-ports.mjs";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";
import { validStateVersion } from "./release-version.mjs";

const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
});
const hash = (value) => createHash("sha256").update(value).digest("hex");
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fixed = new Set([
  ".gitignore",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "eslint.config.mjs",
  "next-env.d.ts",
  "next.config.ts",
  "postcss.config.mjs",
  "components.json",
  "wrangler.json",
  "wrangler.jsonc",
]);
const dirs = new Set([
  "app",
  "build",
  "cloud",
  "components",
  "db",
  "hooks",
  "lib",
  "scripts",
  "types",
  "tests",
]);
const extension = /\.(?:[cm]?[jt]sx?|css|json|sql)$/;
const blocked =
  /^(?:\.env(?:\..*)?|\.aws|\.codex|\.ssh|\.git|\.npmrc|\.wrangler|\.sites-runtime|keys|credentials?(?:\..*)?|secrets?(?:\..*)?|data|study|learning-materials|course-materials|uploads)$/i;
const types = new Set([
  "application/javascript+module",
  "application/javascript",
  "application/wasm",
  "text/plain",
  "application/octet-stream",
]);
const fail = () => {
  throw new Error("Reviewed production stage unavailable; release closed");
};
const row = (name, raw) => ({ name, bytes: raw.length, sha256: hash(raw) });
const equal = (a, b) => stagedEvidenceDigest(a) === stagedEvidenceDigest(b);
function relative(value) {
  return (
    typeof value === "string" &&
    value.length <= 240 &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    !value.startsWith("/") &&
    value
      .split("/")
      .every(
        (part) => part && part !== "." && part !== ".." && !blocked.test(part),
      )
  );
}
function read(root, name, maximum = 64 * 1024 * 1024) {
  if (!relative(name)) fail();
  let current = root;
  for (const segment of name.split("/")) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) fail();
  }
  const stat = fs.statSync(current);
  if (!stat.isFile() || stat.size > maximum) fail();
  const raw = fs.readFileSync(current);
  if (raw.length !== stat.size) fail();
  return raw;
}
function sources(root) {
  const result = [];
  function walk(prefix) {
    for (const entry of fs
      .readdirSync(path.join(root, prefix), { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix ? prefix + "/" + entry.name : entry.name;
      if (!prefix && !fixed.has(name) && !dirs.has(name)) continue;
      if (!relative(name) || name.includes("@") || entry.isSymbolicLink())
        fail();
      if (entry.isDirectory()) walk(name);
      else if (!entry.isFile()) fail();
      else if (
        fixed.has(name) ||
        (dirs.has(name.split("/")[0]) && extension.test(name))
      )
        result.push(row(name, read(root, name)));
      if (result.length > 4096) fail();
    }
  }
  walk("");
  result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (
    !result.length ||
    result.reduce((sum, item) => sum + item.bytes, 0) > 128 * 1024 * 1024
  )
    fail();
  return { schemaVersion: "unnc-build-source-files-v1", files: result };
}
function toolchain(root, dependencyRoot, lock) {
  const require = createRequire(path.join(root, "package.json"));
  const files = [];
  for (const name of [
    "wrangler",
    "vite",
    "vinext",
    "@cloudflare/vite-plugin",
    "@vitejs/plugin-react",
    "@vitejs/plugin-rsc",
    "typescript",
    "esbuild",
    "workerd",
  ]) {
    let resolved;
    try {
      resolved = require.resolve(name + "/package.json");
    } catch {
      let directory = path.dirname(require.resolve(name));
      for (;;) {
        const candidate = path.join(directory, "package.json");
        if (
          fs.existsSync(candidate) &&
          JSON.parse(fs.readFileSync(candidate, "utf8")).name === name
        ) {
          resolved = candidate;
          break;
        }
        const parent = path.dirname(directory);
        if (parent === directory) fail();
        directory = parent;
      }
    }
    const relativeName = path
      .relative(dependencyRoot, resolved)
      .split(path.sep)
      .join("/");
    const raw = read(dependencyRoot, relativeName, 2 * 1024 * 1024);
    const metadata = JSON.parse(raw);
    if (
      metadata.name !== name ||
      metadata.version !==
        lock.packages?.[
          "node_modules/" + relativeName.slice(0, -"/package.json".length)
        ]?.version
    )
      fail();
    files.push({ ...row(relativeName, raw), kind: "package-json" });
  }
  // Same supported native file contract as createReviewedReleaseFilePorts.
  for (const name of [
    "@esbuild/linux-x64/bin/esbuild",
    "@cloudflare/workerd-linux-64/bin/workerd",
  ]) {
    const raw = read(dependencyRoot, name, 512 * 1024 * 1024);
    if (raw.subarray(0, 4).toString("hex") !== "7f454c46") fail();
    files.push({ ...row(name, raw), kind: "native-binary" });
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    schemaVersion: "unnc-installed-toolchain-files-v1",
    nodeVersion: process.version,
    files,
  };
}
async function checkout(execute, root, sourceCommit) {
  const options = {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    env: {
      PATH: "/usr/bin:/bin",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  };
  const git = async (...args) =>
    (
      await execute(
        "/usr/bin/git",
        [
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        options,
      )
    ).stdout.trim();
  const repositoryRoot = await git("rev-parse", "--show-toplevel");
  if (
    (await git("rev-parse", "--verify", "HEAD")) !== sourceCommit ||
    (await git("status", "--porcelain=v1", "--untracked-files=all")) !== ""
  )
    fail();
  if (
    root !== repositoryRoot &&
    root !== path.join(repositoryRoot, "90-System/workbench")
  )
    fail();
  return repositoryRoot;
}
function retained(before, after, versionId) {
  for (const state of [before, after])
    if (
      state?.accountId !== target.accountId ||
      state.workerName !== target.workerName ||
      !uuid.test(state.activeVersionId ?? "") ||
      !uuid.test(state.latestVersionId ?? "")
    )
      fail();
  if (
    before.activeVersionId !== before.latestVersionId ||
    after.activeVersionId !== before.activeVersionId ||
    after.latestVersionId !== versionId ||
    versionId === before.activeVersionId
  )
    fail();
  for (const key of [
    "databaseId",
    "bindings",
    "settingsBindings",
    "snapshotSha256",
    "fileAssetsCount",
    "previewAssetsCount",
    "publicVersion",
    "publicCommit",
    "protectedTaskState",
  ])
    if (!Object.hasOwn(before, key) || !equal(before[key], after[key])) fail();
}
async function modules(response, signal) {
  if (
    !(response instanceof Response) ||
    !response.ok ||
    !response.body ||
    !/^multipart\/form-data;\s*boundary=/.test(
      response.headers.get("content-type") ?? "",
    )
  )
    fail();
  const entrypoint = response.headers.get("cf-entrypoint");
  if (!relative(entrypoint) || entrypoint.includes("@")) fail();
  const chunks = [],
    reader = response.body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) fail();
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > 128 * 1024 * 1024 + 4096 * 2048 + 65536) fail();
      chunks.push(next.value);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
  }
  if (signal.aborted) fail();
  const form = await new Response(Buffer.concat(chunks), {
    headers: { "content-type": response.headers.get("content-type") },
  }).formData();
  const seen = new Set(),
    files = [];
  total = 0;
  for (const [name, file] of form) {
    if (
      !relative(name) ||
      name.includes("@") ||
      seen.has(name) ||
      !(file instanceof File) ||
      file.name !== name ||
      !types.has(file.type) ||
      file.size > 64 * 1024 * 1024 ||
      files.length >= 4096
    )
      fail();
    seen.add(name);
    const raw = Buffer.from(await file.arrayBuffer());
    total += raw.length;
    if (total > 128 * 1024 * 1024) fail();
    files.push({ ...row(name, raw), type: file.type, raw });
  }
  if (
    !files.some(
      (file) =>
        file.name === entrypoint &&
        file.type === "application/javascript+module",
    )
  )
    fail();
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    manifest: {
      schemaVersion: "unnc-worker-modules-v1",
      entrypoint,
      modules: files.map(({ name, type, bytes, sha256 }) => ({
        name,
        type,
        bytes,
        sha256,
      })),
    },
    files,
  };
}
function save(root, name, value, files) {
  const raw = Buffer.isBuffer(value)
    ? value
    : reviewedReleaseFileJsonBytes(value);
  const destination = path.join(root, name);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  fs.writeFileSync(destination, raw, { mode: 0o600, flag: "wx" });
  files.push(row(name, raw));
  return files.at(-1);
}

export async function stageReviewedProduction({
  sourceCommit,
  expectedVersion,
  reviewedStage2,
  build,
  patchConfig,
  execute = promisify(execFile),
  now = Date.now,
  artifactRoot,
  readState,
  readBindingMetadata,
  readUploadedVersion,
  uploadVersion,
} = {}) {
  // Brand is checked before filesystem, credential, DB or upload operations.
  await assertReviewedProductionMigrationExecution(reviewedStage2, {
    sourceCommit,
  });
  if (
    !commit.test(sourceCommit ?? "") ||
    !validStateVersion(expectedVersion) ||
    typeof execute !== "function" ||
    typeof patchConfig !== "function" ||
    typeof now !== "function" ||
    (build !== undefined && typeof build !== "function") ||
    [readState, readBindingMetadata, readUploadedVersion, uploadVersion].some(
      (port) => typeof port !== "function",
    )
  )
    fail();
  const sourceRoot = fs.realpathSync(process.cwd());
  const repositoryRoot = await checkout(execute, sourceRoot, sourceCommit);
  const dependencyRoot = fs.realpathSync(path.join(sourceRoot, "node_modules"));
  const sourceManifest = sources(sourceRoot);
  const configName = ["wrangler.json", "wrangler.jsonc", "vite.config.ts"].find(
    (name) => sourceManifest.files.some((item) => item.name === name),
  );
  if (!configName) fail();
  const configFile = row(
    configName,
    read(sourceRoot, configName, 4 * 1024 * 1024),
  );
  const lockRaw = read(sourceRoot, "package-lock.json", 4 * 1024 * 1024);
  const lockFile = row("package-lock.json", lockRaw);
  const tools = toolchain(sourceRoot, dependencyRoot, JSON.parse(lockRaw));
  const toolsRaw = reviewedReleaseFileJsonBytes(tools);
  const root =
    artifactRoot ??
    path.join(
      sourceRoot,
      ".sites-runtime",
      "reviewed-release-stage-" + sourceCommit,
    );
  if (
    !path.isAbsolute(root) ||
    path.resolve(root) !== root ||
    fs.existsSync(root)
  )
    fail();
  const owner = reviewedMigrationLeaseOwner(reviewedStage2.approvalId);
  if (reviewedStage2.leaseOwner !== owner) fail();
  const lease = reviewedStage2.lease.bind(reviewedStage2),
    assertLease = reviewedStage2.assertLease.bind(reviewedStage2);
  const before = structuredClone(await readState());
  if (
    before.accountId !== target.accountId ||
    before.workerName !== target.workerName ||
    !uuid.test(before.activeVersionId ?? "") ||
    before.activeVersionId !== before.latestVersionId
  )
    fail();
  if (!Object.hasOwn(before, "protectedTaskState")) fail();
  const bindingBefore = structuredClone(await readBindingMetadata(before));
  await lease("acquire", owner);
  let acquired = true;
  try {
    await assertLease();
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    let buildRun,
      invoked = false;
    const run = async () => {
      if (invoked) fail();
      invoked = true;
      const startedAt = now(),
        timeoutMs = 1800000;
      let result;
      try {
        result = await execute("npm", ["run", "build"], {
          cwd: sourceRoot,
          encoding: "utf8",
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          env: {
            ...process.env,
            CLOUDFLARE_DEPLOY: "1",
            WRANGLER_SEND_METRICS: "false",
            WRANGLER_WRITE_LOGS: "false",
          },
        });
      } catch {
        fail();
      }
      const finishedAt = now();
      if (
        !Number.isSafeInteger(startedAt) ||
        !Number.isSafeInteger(finishedAt) ||
        finishedAt < startedAt ||
        finishedAt - startedAt > timeoutMs ||
        (result.code !== undefined && result.code !== 0) ||
        (result.status !== undefined && result.status !== 0) ||
        result.error ||
        (result.signal !== undefined && result.signal !== null)
      )
        fail();
      buildRun = {
        command: ["npm", "run", "build"],
        exitCode: 0,
        signal: null,
        spawnError: null,
        timedOut: false,
        timeoutMs,
        startedAt,
        finishedAt,
      };
    };
    if (build) await build({ run });
    else await run();
    if (!invoked || !buildRun) fail();
    await patchConfig({ approve1_0Bindings: true });
    const configPath = path.join(sourceRoot, "dist/server/wrangler.json");
    const frontend = prepareRetainedAssets(configPath);
    const config = JSON.parse(
      read(sourceRoot, "dist/server/wrangler.json", 4 * 1024 * 1024),
    );
    if (
      config.account_id !== target.accountId ||
      config.name !== target.workerName ||
      !Array.isArray(config.d1_databases) ||
      config.d1_databases.length !== 1 ||
      config.d1_databases[0].binding !== "DB" ||
      config.d1_databases[0].database_name !== "unncstudy-personal" ||
      config.d1_databases[0].database_id !==
        "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6" ||
      config.assets ||
      config.unsafe?.metadata?.keep_assets !== true ||
      config.unsafe?.metadata?.assets?.config?.run_worker_first !== true ||
      Object.hasOwn(config.unsafe.metadata.assets, "jwt") ||
      !config.unsafe.bindings?.some(
        (binding) => binding.name === "ASSETS" && binding.type === "assets",
      )
    )
      fail();
    await checkout(execute, sourceRoot, sourceCommit);
    if (
      !equal(sources(sourceRoot), sourceManifest) ||
      !equal(toolchain(sourceRoot, dependencyRoot, JSON.parse(lockRaw)), tools)
    )
      fail();
    await assertLease();
    let baselineChecked = false;
    const result = structuredClone(
      await uploadVersion({
        configPath,
        beforeState: structuredClone(before),
        sourceCommit,
        expectedVersion,
        execute,
        now,
        beforeUpload: async () => {
          if (baselineChecked) fail();
          const fresh = structuredClone(await readState());
          const metadata = structuredClone(await readBindingMetadata(fresh));
          if (!equal(fresh, before) || !equal(metadata, bindingBefore)) fail();
          await checkout(execute, sourceRoot, sourceCommit);
          if (
            !equal(sources(sourceRoot), sourceManifest) ||
            !equal(
              toolchain(sourceRoot, dependencyRoot, JSON.parse(lockRaw)),
              tools,
            )
          )
            fail();
          await assertLease();
          baselineChecked = true;
        },
      }),
    );
    if (
      !baselineChecked ||
      !uuid.test(result?.versionId ?? "") ||
      !Array.isArray(result.modules) ||
      !result.artifactManifest
    )
      fail();
    const versionId = result.versionId,
      signal = AbortSignal.timeout(30000);
    const uploaded = await modules(
      await readUploadedVersion({ ...target, versionId }, { signal }),
      signal,
    );
    if (
      !equal(uploaded.manifest, result.artifactManifest) ||
      result.modules.length !== uploaded.files.length
    )
      fail();
    for (const file of uploaded.files) {
      const local = result.modules.filter((item) => item.name === file.name);
      if (
        local.length !== 1 ||
        local[0].type !== file.type ||
        !(local[0].bytes instanceof Uint8Array) ||
        !file.raw.equals(Buffer.from(local[0].bytes))
      )
        fail();
    }
    const after = structuredClone(
      await readState({ candidateVersionId: versionId }),
    );
    const bindingAfter = structuredClone(await readBindingMetadata(after));
    retained(before, after, versionId);
    for (const metadata of [bindingBefore, bindingAfter]) {
      if (
        metadata.accountId !== target.accountId ||
        metadata.workerName !== target.workerName ||
        !equal(metadata.bindings, before.bindings) ||
        !equal(metadata.settingsBindings, before.settingsBindings)
      )
        fail();
      for (const key of [
        "nonBindingSettingsSha256",
        "routesSha256",
        "cronSha256",
        "assetRetentionSha256",
        "authSecretMetadataSha256",
      ]) {
        if (
          !/^[a-f0-9]{64}$/.test(metadata.preservedMetadata?.[key] ?? "") ||
          metadata.preservedMetadata[key] !==
            bindingBefore.preservedMetadata[key]
        )
          fail();
      }
    }
    if (
      after.candidateBuild?.versionId !== versionId ||
      after.candidateBuild.tag !== expectedVersion ||
      after.candidateBuild.message !==
        "Approved code-only " + expectedVersion + " " + sourceCommit
    )
      fail();
    await checkout(execute, sourceRoot, sourceCommit);
    if (
      !equal(sources(sourceRoot), sourceManifest) ||
      !equal(toolchain(sourceRoot, dependencyRoot, JSON.parse(lockRaw)), tools)
    )
      fail();
    await assertLease();
    const artifactManifest = uploaded.manifest,
      artifactManifestSha256 = stagedEvidenceDigest(artifactManifest);
    const buildEvidence = {
      schemaVersion: "unnc-reviewed-build-v1",
      sourceCommit,
      version: expectedVersion,
      cleanCheckout: true,
      command: buildRun.command,
      exitCode: buildRun.exitCode,
      signal: buildRun.signal,
      sourceManifestSha256: stagedEvidenceDigest(sourceManifest),
      configSha256: configFile.sha256,
      lockSha256: lockFile.sha256,
      toolchainSha256: hash(toolsRaw),
      artifactManifestSha256,
      publicManifestSha256: frontend.publicManifestSha256,
      buildRun,
    };
    const uploadReceipt = structuredClone(result.uploadReceipt);
    if (
      uploadReceipt?.schemaVersion !== "unnc-accepted-upload-v1" ||
      uploadReceipt.accountId !== target.accountId ||
      uploadReceipt.workerName !== target.workerName ||
      uploadReceipt.versionId !== versionId ||
      uploadReceipt.accepted !== true ||
      uploadReceipt.artifactManifestSha256 !== artifactManifestSha256
    )
      fail();
    const files = [];
    const buildRunFile = save(root, "build-run.json", buildRun, files);
    save(root, "source-manifest.json", sourceManifest, files);
    save(root, "toolchain-manifest.json", tools, files);
    save(root, "artifact-manifest.json", artifactManifest, files);
    save(root, "retained-public-assets.json", frontend, files);
    save(
      root,
      "stage-config.json",
      read(sourceRoot, "dist/server/wrangler.json", 4 * 1024 * 1024),
      files,
    );
    save(root, "upload-receipt.json", uploadReceipt, files);
    save(
      root,
      "evidence-unapproved.json",
      { buildEvidence, uploadReceipt, artifactManifest },
      files,
    );
    save(root, "baseline-before.json", before, files);
    save(root, "baseline-after.json", after, files);
    save(root, "binding-metadata-before.json", bindingBefore, files);
    save(root, "binding-metadata-after.json", bindingAfter, files);
    for (const file of uploaded.files)
      save(root, "modules/" + file.name, file.raw, files);
    const catalogTemplate = {
      schemaVersion: "unnc-reviewed-local-files-v1",
      sourceFiles: sourceManifest.files,
      configFile,
      lockFile,
      toolchainFiles: tools.files,
      buildRunFile,
      artifactManifest,
    };
    save(root, "catalog-template.json", catalogTemplate, files);
    save(
      root,
      "stage-material.json",
      {
        schemaVersion: "unnc-production-stage-material-v1",
        status: "HOLD",
        ...target,
        sourceCommit,
        version: expectedVersion,
        versionId,
        repositoryRoot,
        sourceRoot,
        dependencyRoot,
        artifactRoot: root,
        leaseOwner: owner,
        trafficSelected: false,
      },
      files,
    );
    const stageFiles = {
      schemaVersion: "unnc-reviewed-stage-files-v1",
      files: files.sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      ),
    };
    const stageFilesSha256 = hash(reviewedReleaseFileJsonBytes(stageFiles));
    save(root, "stage-files.json", stageFiles, []);
    return {
      status: "HOLD",
      sourceCommit,
      expectedVersion,
      versionId,
      artifactRoot: root,
      repositoryRoot,
      sourceRoot,
      dependencyRoot,
      stageFilesSha256,
      catalogTemplate,
    };
  } finally {
    if (acquired) {
      acquired = false;
      await lease("release", owner);
    }
  }
}
