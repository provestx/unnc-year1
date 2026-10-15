// Synthetic authority/files only. No production service or credential is used.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  readCurrentVersion,
  displayProductVersion,
} from "../build/version-plugin.mjs";
import {
  parsePublishExecutionArgs,
  readPinnedPublishRegistration,
  prepareReviewedPublishSelection,
  verifyReviewedStageFiles,
  createPublishCloudflareRequest,
  publishRepository,
  publishApprovalRef,
  publishSourceLocations,
} from "../scripts/reviewed-publish-execution.mjs";

const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const source = "a".repeat(40),
  review = "b".repeat(40),
  baseline = "c".repeat(64);
const versionId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const shared = ["--code-only", "--retain-production-assets", "--yes"];
const select = [
  ...shared,
  "--release-phase=select",
  "--deploy-retained-version",
  "--expected-commit=" + source,
  "--expected-version=1.0",
  "--staged-version-id=" + versionId,
  "--baseline-sha256=" + baseline,
  "--review-commit=" + review,
  "--review-sha256=" + "d".repeat(64),
];
const closed = /release closed/;

test("actual workflow stage/select commands supply the strict phase and full eight-field selection scope", async () => {
  const workflow = await fs.readFile(
    new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
    "utf8",
  );
  const commands = [
    ...workflow.matchAll(/^\s+run: node scripts\/publish-cloud\.mjs (.*)$/gm),
  ].map((match) => match[1]);
  assert.equal(commands.length, 2);
  const environment = {
    GITHUB_SHA: source,
    EXPECTED_VERSION: "1.0",
    STAGED_VERSION_ID: versionId,
    BASELINE_SHA256: baseline,
    REVIEW_COMMIT: review,
    REVIEW_SHA256: "d".repeat(64),
  };
  const parsed = commands.map((command) =>
    parsePublishExecutionArgs(
      command
        .replace(/"\$([A-Z0-9_]+)"/g, (_, name) => environment[name])
        .split(" "),
    ),
  );
  assert.equal(parsed[0].phase, "stage");
  assert.deepEqual(parsed[0].scope, {
    expectedCommit: source,
    expectedVersion: "1.0",
  });
  assert.deepEqual(parsed[1], parsePublishExecutionArgs(select));
  assert.match(workflow, /repository: provestx\/unnc-year1/);
  assert.match(
    workflow,
    /run-id: \$\{\{ steps\.review\.outputs\.stage_run_id \}\}/,
  );
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /include-hidden-files: true/);
  assert.doesNotMatch(
    workflow,
    /UNNC_LEASE_OWNER:|lease\.mjs (?:acquire|release)/,
  );
  assert.match(workflow, /timeout-minutes: 60/);
});

test("the real package and changelog expose the 1.0 workflow candidate version", async () => {
  const pkg = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(pkg.version, "1.0.0");
  assert.equal(displayProductVersion("v" + pkg.version), "1.0");
  assert.equal(readCurrentVersion(), "1.0");
  for (const root of Object.values(publishSourceLocations)) {
    assert.equal(path.resolve(root), root);
    assert.equal(root.endsWith(path.sep), false);
    assert.equal(await fs.realpath(root), root);
  }
});

test("phase parser refuses incomplete scopes, inference, duplicate control, shell-like versions and extra authority", () => {
  for (const args of [
    shared,
    [...shared, "--release-phase=stage"],
    select.filter((arg) => !arg.startsWith("--staged-version-id=")),
    select.filter((arg) => !arg.startsWith("--review-commit=")),
    [...select, "--release-phase=stage"],
    [...select, "--action-approved=true"],
    select.map((arg) =>
      arg === "--expected-version=1.0" ? "--expected-version=$(false)" : arg,
    ),
    [
      ...shared,
      "--release-phase=stage",
      "--expected-commit=" + source,
      "--expected-version=1.0",
      "--stage-only-upload",
    ],
  ])
    assert.throws(() => parsePublishExecutionArgs(args), closed);
});

function pinnedFixture() {
  const registration = {
    schemaVersion: "unnc-reviewed-publish-registration-v1",
    repository: publishRepository,
    sourceCommit: source,
    version: "1.0",
    versionId,
    baselineSha256: baseline,
    stageRunId: "1234567",
    stageArtifactName: "reviewed-release-stage-" + source,
    stageFilesSha256: "e".repeat(64),
    files: Object.fromEntries(
      ["catalog", "action", "evidence", "proposal", "candidate", "applied"].map(
        (name) => [name, "f".repeat(64)],
      ),
    ),
  };
  const calls = [];
  let current = review,
    origin = "https://github.com/" + publishRepository;
  const ports = {
    repositoryRoot: "/synthetic/repository",
    execute: async (program, args, options) => {
      calls.push([program, args]);
      assert.equal(options.env.GIT_TERMINAL_PROMPT, "0");
      assert.equal(Object.hasOwn(options.env, "CLOUDFLARE_API_TOKEN"), false);
      assert.equal(program, "/usr/bin/git");
      if (args.includes("get-url")) return { stdout: origin };
      if (args.includes("rev-parse")) return { stdout: current };
      assert.deepEqual(
        args.slice(-4),
        [
          "fetch",
          "--no-tags",
          "origin",
          publishApprovalRef + ":refs/remotes/origin/unnc-reviewed-publish",
        ].slice(-4),
      );
      return { stdout: "" };
    },
    readBlob: async (root, revision, name, sha256) => {
      calls.push(["blob", root, revision, name, sha256]);
      assert.equal(root, "/synthetic/repository");
      assert.equal(revision, review);
      assert.ok(
        name.startsWith(
          "90-System/workbench/docs/release-approvals/" + source + "/",
        ),
      );
      return Buffer.from(
        JSON.stringify(
          name.endsWith("registration.json")
            ? registration
            : { reviewed: name },
        ),
      );
    },
  };
  return {
    registration,
    ports,
    calls,
    current(value) {
      current = value;
    },
    origin(value) {
      origin = value;
    },
  };
}

test("fixed independent Git pin supplies actual artifact locator and refreshes before authority reads", async () => {
  const f = pinnedFixture(),
    request = parsePublishExecutionArgs(select);
  const pinned = await readPinnedPublishRegistration(request, f.ports);
  assert.deepEqual(await prepareReviewedPublishSelection(request, f.ports), {
    stage_run_id: "1234567",
    artifact_name: "reviewed-release-stage-" + source,
  });
  assert.match((await pinned.read("action")).toString(), /action\.json/);
  f.current("c".repeat(40));
  await assert.rejects(pinned.read("action"), closed);
  assert.equal(
    f.calls.filter(
      (call) => call[0] === "blob" && call[3].endsWith("action.json"),
    ).length,
    1,
  );
});

test("wrong repository, moved review, mismatched candidate and incomplete independent files close before registration", async () => {
  const request = parsePublishExecutionArgs(select);
  for (const mutate of [
    (f) => f.origin("https://github.com/other/repo.git"),
    (f) => f.current("c".repeat(40)),
    (f) => (f.registration.sourceCommit = "c".repeat(40)),
    (f) => (f.registration.versionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"),
    (f) => (f.registration.stageArtifactName = "caller-selected-artifact"),
    (f) => delete f.registration.files.action,
    (f) => (f.registration.files.candidate = "invalid"),
  ]) {
    const f = pinnedFixture();
    mutate(f);
    await assert.rejects(
      readPinnedPublishRegistration(request, f.ports),
      closed,
    );
  }
});

test("stage manifest pins every raw byte and refuses extra files, replacement and symlinks", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "unnc-select-material-"),
  );
  try {
    const bytes = Buffer.from("synthetic worker module");
    await fs.mkdir(path.join(root, "modules"));
    await fs.mkdir(path.join(root, "modules/.retained-frontend"));
    await fs.writeFile(path.join(root, "modules/worker.mjs"), bytes);
    await fs.writeFile(
      path.join(root, "modules/.retained-frontend/0.frontend-data"),
      bytes,
    );
    const raw = Buffer.from(
      JSON.stringify({
        schemaVersion: "unnc-reviewed-stage-files-v1",
        files: [
          {
            name: "modules/worker.mjs",
            bytes: bytes.length,
            sha256: hash(bytes),
          },
          {
            name: "modules/.retained-frontend/0.frontend-data",
            bytes: bytes.length,
            sha256: hash(bytes),
          },
        ],
      }),
    );
    await fs.writeFile(path.join(root, "stage-files.json"), raw);
    assert.equal(
      await verifyReviewedStageFiles(root, hash(raw)),
      await fs.realpath(root),
    );
    await fs.writeFile(path.join(root, "extra.json"), "{}");
    await assert.rejects(verifyReviewedStageFiles(root, hash(raw)), closed);
    await fs.unlink(path.join(root, "extra.json"));
    await fs.writeFile(path.join(root, "modules/worker.mjs"), "replaced");
    await assert.rejects(verifyReviewedStageFiles(root, hash(raw)), closed);
    await fs.unlink(path.join(root, "modules/worker.mjs"));
    await fs.symlink(
      "../stage-files.json",
      path.join(root, "modules/worker.mjs"),
    );
    await assert.rejects(verifyReviewedStageFiles(root, hash(raw)), closed);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("fixed Cloudflare transport permits readback and only the undeployed-version POST", async () => {
  const calls = [],
    token = "synthetic-token";
  const request = createPublishCloudflareRequest({
    env: { CLOUDFLARE_API_TOKEN: token },
    request: async (url, options) => {
      calls.push({ url, options });
      return new Response("synthetic");
    },
  });
  const root =
    "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50";
  const options = { redirect: "error", signal: AbortSignal.timeout(1000) };
  await request(
    root +
      "/workers/scripts/unncstudy-workbench/content/v2?version=" +
      versionId,
    { ...options, method: "GET" },
  );
  await request(
    root +
      "/workers/scripts/unncstudy-workbench/versions?bindings_inherit=strict",
    { ...options, method: "POST", body: new FormData() },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + token);
  for (const [url, method] of [
    [root + "/workers/scripts/unncstudy-workbench/deployments", "POST"],
    [root + "/workers/scripts/unncstudy-workbench/settings", "PATCH"],
    [root + "/workers/scripts/unncstudy-workbench", "PUT"],
    [root + "/r2/buckets/unncstudy-private-originals", "POST"],
    [root + "/workers/scripts/unncstudy-workbench/secrets", "GET"],
    ["https://example.invalid/", "GET"],
  ])
    await assert.rejects(request(url, { ...options, method }), closed);
  assert.equal(calls.length, 2);
});

test("actual stage CLI without explicit opt-in stops before config, source or transport reads", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "unnc-publish-entry-"));
  try {
    const preload =
      "data:text/javascript," +
      encodeURIComponent(
        'globalThis.fetch=()=>{throw Error("NETWORK_FORBIDDEN")}',
      );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        preload,
        path.resolve(import.meta.dirname, "../scripts/publish-cloud.mjs"),
        ...shared,
        "--release-phase=stage",
        "--expected-commit=" + source,
        "--expected-version=1.0",
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", UNNC_APPROVE_1_0_BINDINGS: "false" },
      },
    );
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /Reviewed publish execution unavailable; release closed/,
    );
    assert.doesNotMatch(result.stderr, /NETWORK_FORBIDDEN|ENOENT/);
    assert.deepEqual(await fs.readdir(root), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
