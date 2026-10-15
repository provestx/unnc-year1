// Trusted two-phase operator composition. Stage material grants no traffic.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validStateVersion } from "./release-version.mjs";
import {
  parseReviewedPublishCommandArgs,
  registerProductionReviewedPublishCommand,
  runReviewedPublishCommand,
} from "./reviewed-publish-command.mjs";
import {
  createReviewedReleaseFilePorts,
  reviewedGitBlob,
} from "./reviewed-release-file-ports.mjs";
import { createReviewedReleaseLoader } from "./reviewed-release-loader.mjs";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";
import { createReviewedVersionContentReader } from "./reviewed-version-content-reader.mjs";
import {
  createProductionResourceMetadataReader,
  createProductionBucketInventoryReader,
  readProductionResourceBindingObservation,
} from "./production-resource-metadata-reader.mjs";
import { registerReviewedResourceBindingDelta } from "./reviewed-resource-binding-delta.mjs";
import { loadReviewedMigrationExecution } from "./reviewed-migration-execution.mjs";
import { migrateStage2Schema } from "./migrate-cloud.mjs";
import { publishRetainedProduction } from "./remote-code-release.mjs";
import { patchConfig } from "./patch-production-config.mjs";
import { uploadRetainedVersion } from "./retained-version-upload.mjs";
import {
  readCurrentVersion,
  readBuildCommit,
} from "../build/version-plugin.mjs";
import { readProductionReleaseState } from "./production-release-state.mjs";
import { readProductionTaskState } from "./production-task-preflight.mjs";
import { verifyPublicRelease } from "./public-release-verification.mjs";
import {
  readProductionAssetUrls,
  verifyProductionEntrypoints,
} from "./production-entry-verification.mjs";

export const publishRepository = "provestx/unnc-year1";
export const publishApprovalRef = "refs/heads/claude/vigilant-johnson-ltcqu1";
const approvalTrackingRef = "refs/remotes/origin/unnc-reviewed-publish";
const repositoryRoot = path.resolve(
  fileURLToPath(new URL("../../..", import.meta.url)),
);
const app = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const publishSourceLocations = Object.freeze({
  repositoryRoot,
  sourceRoot: app,
});
const execute = promisify(execFile);
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const closed = () => {
  throw new Error("Reviewed publish execution unavailable; release closed");
};
const exact = (value, names) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...names].sort().join(",");
const files = Object.freeze({
  catalog: "catalog.json",
  action: "action.json",
  evidence: "evidence.json",
  proposal: "binding-proposal.json",
  candidate: "binding-approval-candidate.json",
  applied: "binding-approval-applied.json",
});

export function parsePublishExecutionArgs(args) {
  if (!Array.isArray(args) || args.some((value) => typeof value !== "string"))
    closed();
  const control = {},
    retained = [];
  for (const argument of args) {
    const name = argument.split("=", 1)[0];
    if (
      ["--release-phase", "--review-commit", "--review-sha256"].includes(name)
    ) {
      if (Object.hasOwn(control, name) || !argument.startsWith(name + "="))
        closed();
      control[name] = argument.slice(name.length + 1);
    } else retained.push(argument);
  }
  if (control["--release-phase"] === "select") {
    if (
      !exact(control, [
        "--release-phase",
        "--review-commit",
        "--review-sha256",
      ]) ||
      !commit.test(control["--review-commit"]) ||
      !sha.test(control["--review-sha256"])
    )
      closed();
    return Object.freeze({
      phase: "select",
      scope: parseReviewedPublishCommandArgs(retained),
      review: Object.freeze({
        revision: control["--review-commit"],
        sha256: control["--review-sha256"],
      }),
    });
  }
  if (
    !exact(control, ["--release-phase"]) ||
    control["--release-phase"] !== "stage"
  )
    closed();
  const values = {},
    flags = new Set(["--yes", "--code-only", "--retain-production-assets"]);
  for (const argument of retained) {
    const split = argument.indexOf("="),
      name = split < 0 ? argument : argument.slice(0, split);
    if (Object.hasOwn(values, name)) closed();
    if (flags.has(name) && split < 0) values[name] = true;
    else if (
      ["--expected-commit", "--expected-version"].includes(name) &&
      split >= 0
    )
      values[name] = argument.slice(split + 1);
    else closed();
  }
  if (
    Object.keys(values).length !== 5 ||
    [...flags].some((name) => values[name] !== true) ||
    !commit.test(values["--expected-commit"]) ||
    !validStateVersion(values["--expected-version"])
  )
    closed();
  return Object.freeze({
    phase: "stage",
    scope: Object.freeze({
      expectedCommit: values["--expected-commit"],
      expectedVersion: values["--expected-version"],
    }),
  });
}

// A pinned commit must remain the exact current head of the independently
// controlled approval branch. A newer review, revocation or STOP invalidates it.
export async function readPinnedPublishRegistration(request, ports = {}) {
  const run = ports.execute ?? execute;
  const root = ports.repositoryRoot ?? repositoryRoot;
  const readBlob = ports.readBlob ?? reviewedGitBlob;
  const { scope, review } = request;
  if (
    !commit.test(scope?.expectedCommit ?? "") ||
    !validStateVersion(scope?.expectedVersion) ||
    !commit.test(review?.revision ?? "") ||
    !sha.test(review?.sha256 ?? "")
  )
    closed();
  const git = async (...args) => {
    const result = await run("/usr/bin/git", ["-C", root, ...args], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 30000,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    return String(result.stdout).trim();
  };
  const origin = await git("remote", "get-url", "origin");
  if (
    ![
      "https://github.com/" + publishRepository + ".git",
      "https://github.com/" + publishRepository,
      "git@github.com:" + publishRepository + ".git",
      "git@github.com:" + publishRepository,
    ].includes(origin)
  )
    closed();
  await git(
    "fetch",
    "--no-tags",
    "origin",
    publishApprovalRef + ":" + approvalTrackingRef,
  );
  if (
    (await git("rev-parse", "--verify", approvalTrackingRef)) !==
    review.revision
  )
    closed();
  const prefix =
    "90-System/workbench/docs/release-approvals/" + scope.expectedCommit + "/";
  const raw = await readBlob(
    root,
    review.revision,
    prefix + "registration.json",
    review.sha256,
  );
  const registration = JSON.parse(raw.toString("utf8"));
  if (
    !exact(registration, [
      "schemaVersion",
      "repository",
      "sourceCommit",
      "version",
      "versionId",
      "baselineSha256",
      "stageRunId",
      "stageArtifactName",
      "stageFilesSha256",
      "files",
    ]) ||
    registration.schemaVersion !== "unnc-reviewed-publish-registration-v1" ||
    registration.repository !== publishRepository ||
    registration.sourceCommit !== scope.expectedCommit ||
    registration.version !== scope.expectedVersion ||
    registration.versionId !== scope.stagedVersionId ||
    registration.baselineSha256 !== scope.baselineSha256 ||
    !/^[1-9][0-9]{0,19}$/.test(registration.stageRunId) ||
    registration.stageArtifactName !==
      "reviewed-release-stage-" + scope.expectedCommit ||
    !sha.test(registration.stageFilesSha256) ||
    !exact(registration.files, Object.keys(files)) ||
    Object.values(registration.files).some((value) => !sha.test(value))
  )
    closed();
  const read = async (kind) => {
    if (!Object.hasOwn(files, kind)) closed();
    // Refresh the independently controlled pin before every authority read.
    await git(
      "fetch",
      "--no-tags",
      "origin",
      publishApprovalRef + ":" + approvalTrackingRef,
    );
    if (
      (await git("rev-parse", "--verify", approvalTrackingRef)) !==
      review.revision
    )
      closed();
    return readBlob(
      root,
      review.revision,
      prefix + files[kind],
      registration.files[kind],
    );
  };
  return Object.freeze({ registration: Object.freeze(registration), read });
}

export async function verifyReviewedStageFiles(root, expectedHash) {
  if (!sha.test(expectedHash)) closed();
  root = await fs.realpath(root);
  const manifestRaw = await fs.readFile(path.join(root, "stage-files.json"));
  if (hash(manifestRaw) !== expectedHash) closed();
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  if (
    !exact(manifest, ["schemaVersion", "files"]) ||
    manifest.schemaVersion !== "unnc-reviewed-stage-files-v1" ||
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.files.length > 8192
  )
    closed();
  const names = new Set();
  let total = 0;
  for (const row of manifest.files) {
    if (
      !exact(row, ["name", "bytes", "sha256"]) ||
      !/^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(row.name) ||
      row.name
        .split("/")
        .some(
          (part, index) =>
            part === "." ||
            part === ".." ||
            (part.startsWith(".") &&
              !(
                index === 1 &&
                part === ".retained-frontend" &&
                row.name.startsWith("modules/.retained-frontend/")
              )),
        ) ||
      names.has(row.name) ||
      row.name === "stage-files.json" ||
      !sha.test(row.sha256) ||
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 0 ||
      row.bytes > 128 * 1024 * 1024
    )
      closed();
    names.add(row.name);
    total += row.bytes;
    if (total > 256 * 1024 * 1024) closed();
    let current = root;
    for (const part of row.name.split("/")) {
      current = path.join(current, part);
      if ((await fs.lstat(current)).isSymbolicLink()) closed();
    }
    const value = await fs.readFile(current);
    if (value.length !== row.bytes || hash(value) !== row.sha256) closed();
  }
  const observed = [];
  const walk = async (relative = "") => {
    for (const name of await fs.readdir(path.join(root, relative))) {
      const child = path.join(relative, name),
        stat = await fs.lstat(path.join(root, child));
      if (stat.isSymbolicLink()) closed();
      if (stat.isDirectory()) await walk(child);
      else if (stat.isFile()) observed.push(child.split(path.sep).join("/"));
      else closed();
    }
  };
  await walk();
  if (
    JSON.stringify(observed.sort()) !==
    JSON.stringify([...names, "stage-files.json"].sort())
  )
    closed();
  return root;
}

// Only fixed-account, read-only metadata/content endpoints and the single
// undeployed-version POST are available to this server composition.
export function createPublishCloudflareRequest({
  env = process.env,
  request = fetch,
} = {}) {
  const root =
    "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50";
  return async (url, options) => {
    const read =
      options?.method === "GET" &&
      typeof url === "string" &&
      url.startsWith(root + "/") &&
      /^(?:\/workers\/(?:scripts\/unncstudy-workbench\/(?:versions(?:\/[a-f0-9-]{36})?|deployments|settings|schedules|content\/v2\?version=[a-f0-9-]{36})|services\/unncstudy-workbench\/environments\/production\/(?:routes\?show_zonename=true|subdomain)|domains\?service=unncstudy-workbench&environment=production)|\/r2\/buckets\/unncstudy-private-(?:originals|clean)(?:\/domains\/(?:managed|custom))?)$/.test(
        url.slice(root.length),
      );
    const upload =
      options?.method === "POST" &&
      url ===
        root +
          "/workers/scripts/unncstudy-workbench/versions?bindings_inherit=strict";
    if (
      (!read && !upload) ||
      options.redirect !== "error" ||
      !(options.signal instanceof AbortSignal) ||
      options.signal.aborted ||
      typeof env.CLOUDFLARE_API_TOKEN !== "string" ||
      !env.CLOUDFLARE_API_TOKEN.trim()
    )
      closed();
    return request(url, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
      },
    });
  };
}

export async function prepareReviewedPublishSelection(request, ports = {}) {
  const pinned = await readPinnedPublishRegistration(request, ports);
  return Object.freeze({
    stage_run_id: pinned.registration.stageRunId,
    artifact_name: pinned.registration.stageArtifactName,
  });
}

// The default production composition uses real read adapters. Tests may supply
// only a synthetic external fetch/credential environment at this boundary.
export function createReviewedPublishReadPorts({
  env = process.env,
  fetcher = fetch,
} = {}) {
  const cloudRequest = createPublishCloudflareRequest({
    env,
    request: fetcher,
  });
  const reader = createProductionResourceMetadataReader({
    request: cloudRequest,
  });
  return Object.freeze({
    readUploadedVersion: createReviewedVersionContentReader({
      request: cloudRequest,
    }).read,
    readState: async (options) => ({
      ...(await readProductionReleaseState({ ...options, env, fetcher })),
      protectedTaskState: await readProductionTaskState({
        env,
        fetchImpl: fetcher,
      }),
    }),
    readBindingMetadata: (state) =>
      readProductionResourceBindingObservation(reader, state),
    uploadVersion: (options) =>
      uploadRetainedVersion({ ...options, request: cloudRequest }),
  });
}

export async function runReviewedPublishExecution(request) {
  if (
    process.env.UNNC_APPROVE_1_0_BINDINGS !== "true" ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    process.env.GITHUB_REPOSITORY !== publishRepository ||
    process.env.GITHUB_SHA !== request.scope?.expectedCommit ||
    readBuildCommit({ required: true }) !== request.scope.expectedCommit ||
    readCurrentVersion() !== request.scope.expectedVersion
  )
    closed();
  const root = await fs.realpath(process.env.RUNNER_TEMP || os.tmpdir());
  const artifactRoot = path.join(root, "unnc-reviewed-stage");
  const cloudRequest = createPublishCloudflareRequest();
  const readUploadedVersion = createReviewedVersionContentReader({
    request: cloudRequest,
  }).read;
  if (request.phase === "stage") {
    // This is a fixed operator D1 selector, separate from browser-test builds.
    // The migration loader independently validates the exact account/name/UUID.
    const configPath = path.join(root, "unnc-reviewed-migration.json");
    await fs.writeFile(
      configPath,
      JSON.stringify({
        account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
        d1_databases: [
          {
            binding: "DB",
            database_name: "unncstudy-personal",
            database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
          },
        ],
      }),
      { flag: "wx", mode: 0o600 },
    );
    const reviewedStage2 = await loadReviewedMigrationExecution({
      configPath,
      production: true,
      review: { sourceRevision: request.scope.expectedCommit },
    });
    const { stageReviewedProduction } =
      await import("./reviewed-stage-execution.mjs");
    return stageReviewedProduction({
      sourceCommit: request.scope.expectedCommit,
      expectedVersion: request.scope.expectedVersion,
      reviewedStage2,
      patchConfig,
      artifactRoot,
      ...createReviewedPublishReadPorts(),
    });
  }
  if (request.phase !== "select") closed();
  const pinned = await readPinnedPublishRegistration(request);
  await verifyReviewedStageFiles(
    artifactRoot,
    pinned.registration.stageFilesSha256,
  );
  const catalogRoot = await fs.mkdtemp(
    path.join(root, "unnc-publish-approved-"),
  );
  const catalogRaw = await pinned.read("catalog");
  await fs.writeFile(path.join(catalogRoot, "catalog.json"), catalogRaw, {
    flag: "wx",
    mode: 0o600,
  });
  const evidenceRaw = await pinned.read("evidence");
  await fs.writeFile(path.join(artifactRoot, "evidence.json"), evidenceRaw, {
    flag: "wx",
    mode: 0o600,
  });
  const local = await createReviewedReleaseFilePorts({
    approvalCatalog: {
      root: catalogRoot,
      name: "catalog.json",
      sha256: pinned.registration.files.catalog,
    },
    repositoryRoot,
    sourceRoot: app,
    artifactRoot,
    dependencyRoot: path.join(app, "node_modules"),
  });
  const reviewedBindingDelta = {
    proposal: JSON.parse((await pinned.read("proposal")).toString("utf8")),
    reader: createProductionResourceMetadataReader({ request: cloudRequest }),
    authority: registerReviewedResourceBindingDelta({
      actionApprovalRoot: {
        read: async (scope) =>
          JSON.parse((await pinned.read(scope.phase)).toString("utf8")),
      },
      inventoryReader: createProductionBucketInventoryReader({
        request: cloudRequest,
      }),
    }),
  };
  let action;
  let actionDigest;
  const command = registerProductionReviewedPublishCommand({
    actionApprovalRoot: {
      read: async () => {
        action = JSON.parse((await pinned.read("action")).toString("utf8"));
        actionDigest = stagedEvidenceDigest(action);
        return action;
      },
    },
    releaseLoader: createReviewedReleaseLoader({
      ...local,
      uploadedVersionReader: { read: readUploadedVersion },
    }),
    execute: async (scope) => {
      const reviewedStage2 = await loadReviewedMigrationExecution({
        configPath: path.join(artifactRoot, "stage-config.json"),
        production: true,
        review: { sourceRevision: scope.expectedCommit },
      });
      await reviewedStage2.lease("acquire", reviewedStage2.leaseOwner);
      const previousOwner = process.env.UNNC_LEASE_OWNER;
      process.env.UNNC_LEASE_OWNER = reviewedStage2.leaseOwner;
      try {
        await reviewedStage2.assertLease();
        await migrateStage2Schema(reviewedStage2);
        return await publishRetainedProduction({
          ...scope,
          reviewedBindingDelta,
          refreshPublishAction: async () => {
            const current = JSON.parse(
              (await pinned.read("action")).toString("utf8"),
            );
            if (stagedEvidenceDigest(current) !== actionDigest) closed();
            action = current;
          },
          assertPublishAction: () => {
            if (
              !Number.isSafeInteger(action?.expiresAt) ||
              Date.now() >= action.expiresAt
            )
              closed();
          },
          verifyPublicRelease: async () => {
            await verifyPublicRelease({
              domain: "unncstudy.online",
              expectedVersion: scope.expectedVersion,
              expectedCommit: scope.expectedCommit,
            });
            await verifyProductionEntrypoints({
              domain: "unncstudy.online",
              expectedVersion: scope.expectedVersion,
              expectedCommit: scope.expectedCommit,
              privateAssetUrls: await readProductionAssetUrls(),
            });
          },
        });
      } finally {
        try {
          await reviewedStage2.lease("release", reviewedStage2.leaseOwner);
        } finally {
          if (previousOwner === undefined) delete process.env.UNNC_LEASE_OWNER;
          else process.env.UNNC_LEASE_OWNER = previousOwner;
        }
      }
    },
  });
  return runReviewedPublishCommand(command, request.scope);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.argv[2] !== "prepare-select") closed();
    const request = parsePublishExecutionArgs(process.argv.slice(3));
    if (request.phase !== "select" || !process.env.GITHUB_OUTPUT) closed();
    const outputs = await prepareReviewedPublishSelection(request);
    await fs.appendFile(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([name, value]) => name + "=" + value + "\n")
        .join(""),
    );
  } catch {
    process.stderr.write(
      "Reviewed publish execution unavailable; release closed\n",
    );
    process.exitCode = 1;
  }
}
