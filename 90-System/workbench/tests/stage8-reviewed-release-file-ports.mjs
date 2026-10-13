import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  createReviewedReleaseFilePorts,
  reviewedReleaseFileJsonBytes,
} from "../scripts/reviewed-release-file-ports.mjs";
import {
  createReviewedReleaseLoader,
  loadReviewedReleaseVerifier,
} from "../scripts/reviewed-release-loader.mjs";
import {
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
  assertReviewedStagedBuildCurrent,
} from "../scripts/staged-build-provenance.mjs";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";

const execute = promisify(execFile),
  hash = (raw) => createHash("sha256").update(raw).digest("hex"),
  closed = /release closed/;
const signal = () => new AbortController().signal;
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "unnc-reviewed-files-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const repository = path.join(base, "repository"),
    artifacts = path.join(base, "artifacts"),
    dependencies = path.join(base, "dependencies"),
    catalogRoot = path.join(base, "approval-catalog");
  await Promise.all(
    [repository, artifacts, dependencies, catalogRoot].map((name) =>
      fs.mkdir(name),
    ),
  );
  await Promise.all(
    [
      path.join(repository, "cloud"),
      path.join(repository, "scripts"),
      path.join(dependencies, "esbuild"),
      path.join(dependencies, "@esbuild/linux-x64/bin"),
    ].map((name) => fs.mkdir(name, { recursive: true })),
  );
  const existing = stagedBuildFixture({
    createVerifier: createReviewedStagedBuildVerifier,
    digest: stagedEvidenceDigest,
    version: "1.0",
  });
  const source = {
    ".gitignore": Buffer.from(
      "cloud/ignored.ts\nlib/ignored-schema.json\nlib/@extra.ts\n",
    ),
    "cloud/worker.ts": existing.bytes,
    "scripts/build.mjs": Buffer.from(
      'import fs from "node:fs"; import path from "node:path"; const target = path.join(process.env.STAGE8_TEST_ARTIFACT_ROOT, "modules"); fs.mkdirSync(target, { recursive:true }); fs.copyFileSync("cloud/worker.ts", path.join(target, "worker.mjs"));\n',
    ),
    "package.json": reviewedReleaseFileJsonBytes({
      name: "synthetic-reviewed-build",
      version: "1.0.0",
      private: true,
      scripts: { build: "node scripts/build.mjs" },
    }),
    "package-lock.json": reviewedReleaseFileJsonBytes({
      name: "synthetic-reviewed-build",
      lockfileVersion: 3,
      packages: {},
    }),
    "wrangler.json": reviewedReleaseFileJsonBytes({
      name: "unncstudy-workbench",
      main: "cloud/worker.ts",
    }),
  };
  for (const [name, raw] of Object.entries(source))
    await fs.writeFile(path.join(repository, name), raw);
  const gitEnv = {
    PATH: "/usr/bin:/bin",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Synthetic test",
    GIT_AUTHOR_EMAIL: "synthetic@example.invalid",
    GIT_COMMITTER_NAME: "Synthetic test",
    GIT_COMMITTER_EMAIL: "synthetic@example.invalid",
  };
  const git = async (...args) =>
    (
      await execute("/usr/bin/git", ["-C", repository, ...args], {
        env: gitEnv,
        timeout: 10000,
      })
    ).stdout.trim();
  await git("init", "-b", "main");
  await git("add", ".");
  await git("commit", "-m", "synthetic actual local build inputs");
  const sourceCommit = await git("rev-parse", "HEAD");
  const userNpmConfig = path.join(base, "empty-user-npmrc"),
    globalNpmConfig = path.join(base, "empty-global-npmrc");
  await fs.writeFile(userNpmConfig, "");
  await fs.writeFile(globalNpmConfig, "");
  const startedAt = Date.now();
  const build = await execute(
    path.join(path.dirname(process.execPath), "npm"),
    ["run", "build"],
    {
      cwd: repository,
      timeout: 10000,
      env: {
        PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
        STAGE8_TEST_ARTIFACT_ROOT: artifacts,
        npm_config_userconfig: userNpmConfig,
        npm_config_globalconfig: globalNpmConfig,
        npm_config_cache: path.join(base, "npm-cache"),
        npm_config_update_notifier: "false",
        npm_config_audit: "false",
        npm_config_fund: "false",
      },
    },
  );
  const buildRun = {
    command: ["npm", "run", "build"],
    exitCode: 0,
    signal: null,
    spawnError: null,
    timedOut: false,
    timeoutMs: 10000,
    startedAt,
    finishedAt: Date.now(),
  };
  assert.match(build.stdout, /node scripts\/build\.mjs/);
  assert.equal(
    await git("status", "--porcelain=v1", "--untracked-files=all"),
    "",
  );
  const packageBytes = reviewedReleaseFileJsonBytes({
      name: "esbuild",
      version: "0.0.0-synthetic",
    }),
    nativeBytes = Buffer.concat([
      Buffer.from([0x7f, 0x45, 0x4c, 0x46]),
      Buffer.from("synthetic native metadata only, never executed"),
    ]);
  await fs.writeFile(
    path.join(dependencies, "esbuild/package.json"),
    packageBytes,
  );
  await fs.writeFile(
    path.join(dependencies, "@esbuild/linux-x64/bin/esbuild"),
    nativeBytes,
    { mode: 0o755 },
  );
  const row = (name, raw) => ({ name, bytes: raw.length, sha256: hash(raw) });
  const sourceFiles = Object.entries(source).map(([name, raw]) =>
    row(name, raw),
  );
  const sourceManifest = {
    schemaVersion: "unnc-build-source-files-v1",
    files: sourceFiles.toSorted((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    ),
  };
  const toolchainFiles = [
    { ...row("esbuild/package.json", packageBytes), kind: "package-json" },
    {
      ...row("@esbuild/linux-x64/bin/esbuild", nativeBytes),
      kind: "native-binary",
    },
  ];
  const toolchainBytes = reviewedReleaseFileJsonBytes({
    schemaVersion: "unnc-installed-toolchain-files-v1",
    nodeVersion: process.version,
    files: toolchainFiles,
  });
  const evidence = structuredClone({
    approval: existing.params.approval,
    buildEvidence: existing.params.buildEvidence,
    uploadReceipt: existing.params.uploadReceipt,
    artifactManifest: existing.params.artifactManifest,
  });
  Object.assign(evidence.buildEvidence, {
    sourceCommit,
    sourceManifestSha256: stagedEvidenceDigest(sourceManifest),
    configSha256: hash(source["wrangler.json"]),
    lockSha256: hash(source["package-lock.json"]),
    toolchainSha256: hash(toolchainBytes),
    buildRun,
  });
  Object.assign(evidence.approval, {
    sourceCommit,
    buildEvidenceSha256: stagedEvidenceDigest(evidence.buildEvidence),
  });
  const anchor = {
    schemaVersion: "unnc-reviewed-release-anchor-v1",
    approvalSha256: stagedEvidenceDigest(evidence.approval),
    accountId: evidence.approval.accountId,
    workerName: evidence.approval.workerName,
    sourceCommit,
    version: evidence.approval.version,
    versionId: evidence.approval.versionId,
    sourceManifestSha256: evidence.buildEvidence.sourceManifestSha256,
    configSha256: evidence.buildEvidence.configSha256,
    lockSha256: evidence.buildEvidence.lockSha256,
    toolchainSha256: evidence.buildEvidence.toolchainSha256,
    expiresAt: evidence.approval.expiresAt,
  };
  const runBytes = reviewedReleaseFileJsonBytes(buildRun),
    evidenceBytes = reviewedReleaseFileJsonBytes(evidence);
  await fs.writeFile(path.join(artifacts, "build-run.json"), runBytes);
  await fs.writeFile(path.join(artifacts, "evidence.json"), evidenceBytes);
  const catalog = {
    schemaVersion: "unnc-reviewed-local-files-v1",
    anchor,
    sourceFiles,
    configFile: row("wrangler.json", source["wrangler.json"]),
    lockFile: row("package-lock.json", source["package-lock.json"]),
    toolchainFiles,
    evidenceFile: row("evidence.json", evidenceBytes),
    buildRunFile: row("build-run.json", runBytes),
    artifactManifest: evidence.artifactManifest,
  };
  let clock = 1000;
  const options = {
    approvalCatalog: { root: catalogRoot, name: "catalog.json", sha256: "" },
    repositoryRoot: repository,
    sourceRoot: repository,
    artifactRoot: artifacts,
    dependencyRoot: dependencies,
    now: () => clock,
  };
  const saveCatalog = async () => {
    const raw = reviewedReleaseFileJsonBytes(catalog);
    await fs.writeFile(path.join(catalogRoot, "catalog.json"), raw);
    options.approvalCatalog.sha256 = hash(raw);
  };
  await saveCatalog();
  let uploaded = Buffer.from(existing.bytes),
    uploads = 0;
  const uploadedVersionReader = {
    read: async (tuple) => {
      uploads++;
      assert.deepEqual(tuple, {
        accountId: anchor.accountId,
        workerName: anchor.workerName,
        versionId: anchor.versionId,
      });
      const boundary = "synthetic-file-ports",
        name = "worker.mjs";
      return new Response(
        Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}"\r\nContent-Type: application/javascript+module\r\n\r\n`,
          ),
          uploaded,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
        {
          headers: {
            "cf-entrypoint": name,
            "content-type": "multipart/form-data; boundary=" + boundary,
          },
        },
      );
    },
  };
  const scope = {
    expectedCommit: sourceCommit,
    expectedVersion: "1.0",
    stagedVersionId: anchor.versionId,
  };
  const make = (extra = {}) =>
    createReviewedReleaseFilePorts({ ...options, ...extra });
  const load = async (ports) =>
    loadReviewedReleaseVerifier(
      createReviewedReleaseLoader({
        ...(ports ?? (await make())),
        uploadedVersionReader,
        now: options.now,
      }),
      scope,
    );
  const verify = async (verifier) => {
    const binding = bindReviewedStagedBuild(verifier, scope);
    const proof = await verifyReviewedStagedBuild(
      binding,
      {
        ...existing.staged,
        candidateBuild: {
          ...existing.staged.candidateBuild,
          message: "Approved code-only 1.0 " + sourceCommit,
        },
      },
      { candidateVersionId: anchor.versionId },
    );
    assertReviewedStagedBuildCurrent(binding, proof, {
      candidateVersionId: anchor.versionId,
    });
    return proof;
  };
  return {
    base,
    repository,
    artifacts,
    dependencies,
    catalogRoot,
    source,
    nativeBytes,
    catalog,
    evidence,
    options,
    scope,
    buildRun,
    git,
    saveCatalog,
    make,
    load,
    verify,
    uploads: () => uploads,
    setClock: (value) => {
      clock = value;
    },
    changeUploaded: (raw) => {
      uploaded = raw;
    },
  };
}

test("real temporary files, clean Git, actual child record and independent catalog load the original verifier", async (t) => {
  const f = await fixture(t),
    ports = await f.make();
  assert.equal(Object.isFrozen(ports), true);
  assert.equal(Object.isFrozen(ports.fileSnapshot), true);
  assert.deepEqual(ports.fileSnapshot.buildRun, f.buildRun);
  assert.equal(ports.fileSnapshot.sourceCommit, f.scope.expectedCommit);
  const verifier = await f.load(ports);
  await f.verify(verifier);
  await f.verify(verifier);
  assert.equal(f.uploads(), 3);
});

test("self-reported catalog hash, evidence JSON and absent approval catalog cannot grant trust", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.make({
      approvalCatalog: { ...f.options.approvalCatalog, sha256: "0".repeat(64) },
    }),
    closed,
  );
  await assert.rejects(
    createReviewedReleaseFilePorts({
      ...f.options,
      approvalCatalog: f.evidence,
    }),
    closed,
  );
  await assert.rejects(f.make({ approvalCatalog: null }), closed);
  assert.equal(f.uploads(), 0);
});

test("candidate/evidence-controlled catalog location and symlink root are rejected", async (t) => {
  const f = await fixture(t),
    inside = path.join(f.artifacts, "approval"),
    linked = path.join(f.base, "linked-approval");
  await fs.mkdir(inside);
  await fs.copyFile(
    path.join(f.catalogRoot, "catalog.json"),
    path.join(inside, "catalog.json"),
  );
  await assert.rejects(
    f.make({ approvalCatalog: { ...f.options.approvalCatalog, root: inside } }),
    closed,
  );
  await fs.symlink(f.catalogRoot, linked);
  await assert.rejects(
    f.make({ approvalCatalog: { ...f.options.approvalCatalog, root: linked } }),
    closed,
  );
});

for (const field of [
  "configFile",
  "lockFile",
  "evidenceFile",
  "buildRunFile",
]) {
  test(`catalog ${field} cannot name traversal, credentials or unknown files`, async (t) => {
    const f = await fixture(t);
    f.catalog[field].name = "../synthetic-private-credential";
    await f.saveCatalog();
    await assert.rejects(f.make(), (error) => {
      assert.match(error.message, closed);
      assert.ok(!error.message.includes("private-credential"));
      return true;
    });
  });
}

test("source and toolchain allowlists reject key/data/learning paths and unknown native files", async (t) => {
  const f = await fixture(t);
  for (const name of [
    ".env",
    "app/keys/private.ts",
    "data/private.ts",
    "01-收到的文件/lecture.ts",
    "lib/../worker.ts",
  ]) {
    f.catalog.sourceFiles[1].name = name;
    await f.saveCatalog();
    await assert.rejects(f.make(), closed);
  }
  f.catalog.sourceFiles[1].name = "cloud/worker.ts";
  f.catalog.toolchainFiles[1].name = "esbuild/private-token";
  await f.saveCatalog();
  await assert.rejects(f.make(), closed);
});

test("catalog cannot omit a real source member or overlook newly ignored source code", async (t) => {
  const f = await fixture(t),
    saved = structuredClone(f.catalog.sourceFiles);
  f.catalog.sourceFiles = f.catalog.sourceFiles.filter(
    (row) => row.name !== "scripts/build.mjs",
  );
  await f.saveCatalog();
  await assert.rejects(f.make(), closed);
  f.catalog.sourceFiles = saved;
  await f.saveCatalog();
  await fs.writeFile(
    path.join(f.repository, "cloud/ignored.ts"),
    "synthetic newly ignored source\n",
  );
  assert.equal(
    await f.git("status", "--porcelain=v1", "--untracked-files=all"),
    "",
  );
  await assert.rejects(f.make(), closed);
  await fs.unlink(path.join(f.repository, "cloud/ignored.ts"));
  await fs.mkdir(path.join(f.repository, "lib"));
  await fs.writeFile(
    path.join(f.repository, "lib/ignored-schema.json"),
    '{"syntheticSchema":true}\n',
  );
  assert.equal(
    await f.git("status", "--porcelain=v1", "--untracked-files=all"),
    "",
  );
  await assert.rejects(f.make(), closed);
  await fs.unlink(path.join(f.repository, "lib/ignored-schema.json"));
  await fs.writeFile(
    path.join(f.repository, "lib/@extra.ts"),
    "export const synthetic = true;\n",
  );
  assert.equal(
    await f.git("status", "--porcelain=v1", "--untracked-files=all"),
    "",
  );
  await assert.rejects(f.make(), closed);
});

test("module set rejects missing, extra and unsafe members before local approval is usable", async (t) => {
  const f = await fixture(t),
    moduleFile = path.join(f.artifacts, "modules/worker.mjs"),
    raw = await fs.readFile(moduleFile);
  await fs.unlink(moduleFile);
  await assert.rejects(f.make(), closed);
  await fs.writeFile(moduleFile, raw);
  await fs.writeFile(
    path.join(f.artifacts, "modules/extra.mjs"),
    "synthetic extra",
  );
  await assert.rejects(f.make(), closed);
  await fs.unlink(path.join(f.artifacts, "modules/extra.mjs"));
  await fs.writeFile(
    path.join(f.artifacts, "modules/.env"),
    "synthetic-private-never-read",
  );
  await assert.rejects(f.make(), closed);
});

test("symlink and hardlink module bytes never get read as trusted regular artifacts", async (t) => {
  const f = await fixture(t),
    moduleFile = path.join(f.artifacts, "modules/worker.mjs"),
    outside = path.join(f.base, "outside-module.mjs"),
    raw = await fs.readFile(moduleFile);
  await fs.writeFile(outside, raw);
  await fs.unlink(moduleFile);
  await fs.symlink(outside, moduleFile);
  await assert.rejects(f.make(), closed);
  await fs.unlink(moduleFile);
  await fs.link(outside, moduleFile);
  await assert.rejects(f.make(), closed);
});

test("FIFO artifact closes before blocking a worker thread or starting uploaded transport", async (t) => {
  const f = await fixture(t),
    moduleFile = path.join(f.artifacts, "build-run.json");
  await fs.unlink(moduleFile);
  await execute("/usr/bin/mkfifo", [moduleFile], { timeout: 1000 });
  await assert.rejects(f.make(), closed);
  assert.equal(f.uploads(), 0);
});

for (const name of ["cloud/worker.ts", "wrangler.json", "package-lock.json"]) {
  test(`clean-looking Git cannot hide actual ${name} byte drift`, async (t) => {
    const f = await fixture(t);
    await f.git("update-index", "--assume-unchanged", name);
    await fs.writeFile(
      path.join(f.repository, name),
      "synthetic modified bytes\n",
    );
    assert.equal(
      await f.git("status", "--porcelain=v1", "--untracked-files=all"),
      "",
    );
    await assert.rejects(f.make(), closed);
  });
}

test("installed package/native bytes and build-child failure cannot be accepted by matching labels", async (t) => {
  const f = await fixture(t),
    packageFile = path.join(f.dependencies, "esbuild/package.json");
  await fs.writeFile(
    packageFile,
    reviewedReleaseFileJsonBytes({ name: "esbuild", version: "drift" }),
  );
  await assert.rejects(f.make(), closed);
  await fs.writeFile(
    packageFile,
    reviewedReleaseFileJsonBytes({
      name: "esbuild",
      version: "0.0.0-synthetic",
    }),
  );
  await fs.writeFile(
    path.join(f.dependencies, "@esbuild/linux-x64/bin/esbuild"),
    "not an ELF",
    { mode: 0o755 },
  );
  await assert.rejects(f.make(), closed);
  await fs.writeFile(
    path.join(f.dependencies, "@esbuild/linux-x64/bin/esbuild"),
    f.nativeBytes,
    { mode: 0o755 },
  );
  const raw = reviewedReleaseFileJsonBytes({ ...f.buildRun, timedOut: true });
  await fs.writeFile(path.join(f.artifacts, "build-run.json"), raw);
  f.catalog.buildRunFile = {
    name: "build-run.json",
    bytes: raw.length,
    sha256: hash(raw),
  };
  await f.saveCatalog();
  await assert.rejects(f.make(), closed);
});

test("opaque ports reject unknown module/source paths and copied mutable snapshot claims", async (t) => {
  const f = await fixture(t),
    ports = await f.make();
  await assert.rejects(
    ports.moduleReader.read(
      {
        sourceCommit: f.scope.expectedCommit,
        name: "../unknown.mjs",
        bytes: 1,
        sha256: "a".repeat(64),
      },
      { signal: signal() },
    ),
    closed,
  );
  await assert.rejects(
    ports.buildInputReader.read(
      { ...f.scope, name: ".env" },
      { signal: signal() },
    ),
    closed,
  );
  await assert.rejects(
    f.load({
      ...ports,
      approvalRoot: {
        read: async () => ({
          ...f.catalog.anchor,
          approvalSha256: "0".repeat(64),
        }),
      },
    }),
    closed,
  );
  assert.equal(f.uploads(), 0);
});

test("loaded verifier rejects local file, directory or independent catalog replacement at the same tuple", async (t) => {
  const f = await fixture(t),
    verifier = await f.load(),
    moduleFile = path.join(f.artifacts, "modules/worker.mjs"),
    raw = await fs.readFile(moduleFile);
  await fs.unlink(moduleFile);
  await fs.writeFile(moduleFile, raw); // Same hash, new inode.
  await assert.rejects(f.verify(verifier), closed);
  assert.equal(f.uploads(), 1);
});

test("loaded verifier rejects clean HEAD drift, catalog revocation and changed later uploaded bytes", async (t) => {
  const f = await fixture(t),
    verifier = await f.load();
  f.changeUploaded(Buffer.from("synthetic changed remote bytes"));
  await assert.rejects(f.verify(verifier), closed);
  f.changeUploaded(f.source["cloud/worker.ts"]);
  f.catalog.anchor.expiresAt += 1;
  await f.saveCatalog();
  await assert.rejects(f.verify(verifier), closed);
});

test("clean HEAD drift and intermediate directory replacement are rejected", async (t) => {
  const f = await fixture(t),
    ports = await f.make();
  await f.git("commit", "--allow-empty", "-m", "synthetic different HEAD");
  await assert.rejects(
    ports.buildInputReader.read(f.scope, { signal: signal() }),
    closed,
  );
  const g = await fixture(t),
    next = await g.make(),
    directory = path.join(g.dependencies, "esbuild"),
    moved = path.join(g.base, "old-esbuild");
  await fs.rename(directory, moved);
  await fs.mkdir(directory);
  await fs.copyFile(
    path.join(moved, "package.json"),
    path.join(directory, "package.json"),
  );
  await assert.rejects(
    next.buildInputReader.read(g.scope, { signal: signal() }),
    closed,
  );
  const h = await fixture(t),
    last = await h.make();
  await fs.chmod(path.join(h.dependencies, "esbuild"), 0o700);
  await assert.rejects(
    last.buildInputReader.read(h.scope, { signal: signal() }),
    closed,
  );
});

test("expiry, missing files and already-aborted reads reject without upload or private errors", async (t) => {
  const f = await fixture(t),
    ports = await f.make(),
    controller = new AbortController();
  controller.abort("synthetic-private-abort");
  await assert.rejects(f.make({ signal: controller.signal }), closed);
  await assert.rejects(
    ports.buildInputReader.read(f.scope, { signal: controller.signal }),
    (error) => {
      assert.match(error.message, closed);
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes("private-abort"));
      return true;
    },
  );
  f.setClock(f.catalog.anchor.expiresAt);
  await assert.rejects(f.load(ports), closed);
  f.setClock(1000);
  await fs.unlink(path.join(f.artifacts, "evidence.json"));
  await assert.rejects(f.load(ports), closed);
  assert.equal(f.uploads(), 0);
});

test("noncanonical duplicate JSON and caller snapshot mutations cannot establish new approval", async (t) => {
  const f = await fixture(t),
    ports = await f.make();
  assert.throws(() => {
    ports.fileSnapshot.buildRun.exitCode = 1;
  }, TypeError);
  const raw = Buffer.from('{"schemaVersion":"one","schemaVersion":"two"}\n');
  await fs.writeFile(path.join(f.catalogRoot, "catalog.json"), raw);
  await assert.rejects(
    f.make({
      approvalCatalog: { ...f.options.approvalCatalog, sha256: hash(raw) },
    }),
    closed,
  );
});
