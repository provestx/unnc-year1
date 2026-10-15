import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { stageReviewedProduction as productionStage } from "../scripts/reviewed-stage-execution.mjs";
import { STATIC_FILES } from "../lib/app-routes.mjs";
import { stagedEvidenceDigest } from "../scripts/staged-build-provenance.mjs";

const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const sha = "ab".repeat(20),
  versionId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const source = fs
  .readFileSync(
    new URL("../scripts/reviewed-stage-execution.mjs", import.meta.url),
    "utf8",
  )
  .replace(
    /import \{ assertReviewedProductionMigrationExecution \} from "\.\/reviewed-migration-execution.mjs";/,
    'const assertReviewedProductionMigrationExecution = async (ports, {sourceCommit}) => { if (ports.syntheticAuthority !== "local-only" || sourceCommit !== "' +
      sha +
      '") throw new Error("closed"); };',
  )
  .replace(
    /from "\.\/([^\"]+)"/g,
    (_match, name) =>
      'from "' + new URL("../scripts/" + name, import.meta.url).href + '"',
  );
// Explicit synthetic server composition; the actual exported production brand
// is separately tested below and never registers these fixtures.
const { stageReviewedProduction } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

function fixture(t, options = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage10-synthetic-")),
  );
  const cwd = process.cwd();
  const originalEnvironment = process.env;
  process.env = {
    PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
    TMPDIR: os.tmpdir(),
  };
  t.after(() => {
    process.chdir(cwd);
    process.env = originalEnvironment;
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.chdir(root);
  const write = (name, bytes) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), bytes);
  };
  write(".gitignore", ".sites-runtime/\nnode_modules/\ndist/\n");
  write(
    "package.json",
    JSON.stringify({ name: "synthetic-stage", type: "module" }),
  );
  write("vite.config.ts", "export default {};\n");
  write("cloud/worker.ts", "export default {};\n");
  const packages = {};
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
    write(
      "node_modules/" + name + "/package.json",
      JSON.stringify({ name, version: "1.0.0" }),
    );
    packages["node_modules/" + name] = { version: "1.0.0" };
  }
  for (const name of [
    "@esbuild/linux-x64/bin/esbuild",
    "@cloudflare/workerd-linux-64/bin/workerd",
  ])
    write("node_modules/" + name, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1]));
  write("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages }));
  const events = [],
    moduleBytes = Buffer.from(
      "export default {fetch(){return new Response('synthetic')}}",
    );
  const baseline = {
    accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
    workerName: "unncstudy-workbench",
    databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    activeVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    latestVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    bindings: [],
    settingsBindings: [],
    snapshotSha256: "c".repeat(64),
    fileAssetsCount: 0,
    previewAssetsCount: 0,
    publicVersion: "v0.5.13",
    publicCommit: "c".repeat(40),
    protectedTaskState: { synthetic: "tasks-unchanged" },
  };
  const reviewedStage2 = {
    syntheticAuthority: "local-only",
    approvalId: "synthetic-approval",
    leaseOwner: "production-migration:synthetic-approval",
    lease: async (action, owner) => {
      assert.equal(owner, reviewedStage2.leaseOwner);
      events.push(action);
    },
    assertLease: async () => {
      events.push("assert");
    },
  };
  let clock = 1000;
  const execute = async (command, args, childOptions) => {
    if (command === "/usr/bin/git") {
      const sub = args.slice(4).join(" ");
      if (sub === "rev-parse --show-toplevel") return { stdout: root + "\n" };
      if (sub === "rev-parse --verify HEAD") return { stdout: sha + "\n" };
      if (sub === "status --porcelain=v1 --untracked-files=all")
        return { stdout: options.dirty ? " M cloud/worker.ts\n" : "" };
      assert.fail("unexpected git command");
    }
    if (command === "npm") {
      assert.equal(childOptions.env.CLOUDFLARE_DEPLOY, "1");
      assert.equal(childOptions.env.WRANGLER_SEND_METRICS, "false");
      assert.equal(childOptions.env.WRANGLER_WRITE_LOGS, "false");
      events.push("build");
      if (options.failBuild) throw new Error("synthetic build failed");
      write("dist/server/index.js", moduleBytes);
      write("dist/client/_next/static/page.js", "export default 1");
      for (const name of STATIC_FILES)
        write("dist/client" + name, "synthetic public asset");
      write(
        "dist/server/wrangler.json",
        JSON.stringify({
          main: "index.js",
          assets: {
            directory: "../client",
            binding: "ASSETS",
            run_worker_first: true,
          },
        }),
      );
      if (options.changeSource) write("cloud/worker.ts", "changed\n");
      return { stdout: "synthetic build\n", stderr: "" };
    }
    assert.fail(
      "No real Wrangler command is permitted by this synthetic fixture",
    );
  };
  const params = {
    sourceCommit: sha,
    expectedVersion: "1.0",
    reviewedStage2,
    execute,
    now: () => clock++,
    patchConfig: ({ approve1_0Bindings }) => {
      assert.equal(approve1_0Bindings, true);
      events.push("patch");
      const file = path.join(root, "dist/server/wrangler.json"),
        config = JSON.parse(fs.readFileSync(file));
      Object.assign(config, {
        account_id: baseline.accountId,
        name: baseline.workerName,
        d1_databases: [
          {
            binding: "DB",
            database_name: "unncstudy-personal",
            database_id: options.wrongDatabase
              ? "c8f74c6b-2225-4904-bb61-95cefe8f5e21"
              : baseline.databaseId,
          },
        ],
      });
      fs.writeFileSync(file, JSON.stringify(config));
    },
    readState: async ({ candidateVersionId } = {}) => {
      events.push(candidateVersionId ? "state-after" : "state-before");
      const value = structuredClone(baseline);
      if (!candidateVersionId) {
        if (options.preexistingCandidate) value.latestVersionId = versionId;
        return value;
      }
      return {
        ...value,
        latestVersionId: versionId,
        ...(options.changedTraffic ? { activeVersionId: versionId } : {}),
        ...(options.changedTasks
          ? { protectedTaskState: { synthetic: "changed" } }
          : {}),
        candidateBindings: [],
        candidateBuild: {
          versionId,
          tag: "1.0",
          message: "Approved code-only 1.0 " + sha,
        },
      };
    },
    readBindingMetadata: async (state) => ({
      accountId: state.accountId,
      workerName: state.workerName,
      bindings: state.bindings,
      settingsBindings: state.settingsBindings,
      preservedMetadata: Object.fromEntries(
        [
          "nonBindingSettingsSha256",
          "routesSha256",
          "cronSha256",
          "assetRetentionSha256",
          "authSecretMetadataSha256",
        ].map((key) => [
          key,
          options.changedSettings && state.candidateBuild
            ? "e".repeat(64)
            : "d".repeat(64),
        ]),
      ),
    }),
    readUploadedVersion: async (tuple) => {
      assert.equal(tuple.versionId, versionId);
      events.push("readback");
      const form = new FormData();
      form.append(
        "worker.mjs",
        new File([moduleBytes], "worker.mjs", {
          type: "application/javascript+module",
        }),
      );
      if (options.duplicate)
        form.append(
          "worker.mjs",
          new File([moduleBytes], "worker.mjs", {
            type: "application/javascript+module",
          }),
        );
      const response = new Response(form);
      response.headers.set(
        "cf-entrypoint",
        options.badEntrypoint ? "missing.mjs" : "worker.mjs",
      );
      return response;
    },
    uploadVersion: async ({ beforeUpload }) => {
      events.push("dry-run");
      if (!options.skipBaseline) await beforeUpload();
      if (options.failUpload) throw new Error("synthetic upload failed");
      events.push("upload");
      const artifactManifest = {
        schemaVersion: "unnc-worker-modules-v1",
        entrypoint: "worker.mjs",
        modules: [
          {
            name: "worker.mjs",
            type: "application/javascript+module",
            bytes: moduleBytes.length,
            sha256: hash(moduleBytes),
          },
        ],
      };
      return {
        versionId: options.noUuid ? "invalid" : versionId,
        artifactManifest,
        modules: [
          {
            name: "worker.mjs",
            type: "application/javascript+module",
            bytes: options.wrongLocalModule
              ? Buffer.from("different build")
              : moduleBytes,
          },
        ],
        uploadReceipt: {
          schemaVersion: "unnc-accepted-upload-v1",
          accountId: baseline.accountId,
          workerName: baseline.workerName,
          versionId,
          accepted: true,
          artifactManifestSha256: stagedEvidenceDigest(artifactManifest),
          synthetic: true,
        },
      };
    },
  };
  return { root, params, events, moduleBytes };
}

test("ordinary JSON authority is rejected before any stage side effect", async () => {
  let touched = false;
  await assert.rejects(
    productionStage({
      sourceCommit: sha,
      expectedVersion: "1.0",
      reviewedStage2: {
        approvalId: "fake",
        lease: () => {
          touched = true;
        },
      },
      execute: () => {
        touched = true;
      },
    }),
    /closed/,
  );
  assert.equal(touched, false);
});

test("synthetic stage writes byte-exact HOLD materials and releases the owned lease", async (t) => {
  const f = fixture(t),
    result = await stageReviewedProduction(f.params);
  assert.equal(result.status, "HOLD");
  assert.equal(result.versionId, versionId);
  assert.deepEqual(
    fs.readFileSync(path.join(result.artifactRoot, "modules/worker.mjs")),
    f.moduleBytes,
  );
  const raw = fs.readFileSync(
      path.join(result.artifactRoot, "stage-files.json"),
    ),
    manifest = JSON.parse(raw);
  assert.equal(hash(raw), result.stageFilesSha256);
  assert.equal(manifest.schemaVersion, "unnc-reviewed-stage-files-v1");
  for (const row of manifest.files) {
    const bytes = fs.readFileSync(path.join(result.artifactRoot, row.name));
    assert.equal(bytes.length, row.bytes);
    assert.equal(hash(bytes), row.sha256);
  }
  assert.equal(
    manifest.files.some((row) => row.name === "stage-files.json"),
    false,
  );
  const evidence = JSON.parse(
    fs.readFileSync(path.join(result.artifactRoot, "evidence-unapproved.json")),
  );
  assert.equal(Object.hasOwn(evidence, "approval"), false);
  assert.equal(Object.hasOwn(result.catalogTemplate, "anchor"), false);
  assert.equal(
    evidence.buildEvidence.buildRun.command.join(" "),
    "npm run build",
  );
  assert.equal(evidence.uploadReceipt.accepted, true);
  assert.deepEqual(
    f.events.filter((event) => ["acquire", "release"].includes(event)),
    ["acquire", "release"],
  );
  assert.equal(f.events.includes("deploy"), false);
});

for (const [name, options, touchedLease] of [
  ["dirty source", { dirty: true }, false],
  ["existing undeployed latest", { preexistingCandidate: true }, false],
  ["failed build", { failBuild: true }, true],
  ["source changed during build", { changeSource: true }, true],
  ["failed upload", { failUpload: true }, true],
  ["missing returned UUID", { noUuid: true }, true],
  ["duplicate readback module", { duplicate: true }, true],
  ["missing readback entrypoint", { badEntrypoint: true }, true],
  ["traffic changed while staging", { changedTraffic: true }, true],
  [
    "local upload module differs from readback",
    { wrongLocalModule: true },
    true,
  ],
  ["upload skipped fresh baseline check", { skipBaseline: true }, true],
  ["production tasks changed", { changedTasks: true }, true],
  [
    "patched configuration selects a different database",
    { wrongDatabase: true },
    true,
  ],
  [
    "non-versioned production settings changed",
    { changedSettings: true },
    true,
  ],
])
  test(
    "synthetic stage rejects " + name + " and never produces an approval",
    async (t) => {
      const f = fixture(t, options);
      await assert.rejects(stageReviewedProduction(f.params));
      assert.equal(f.events.includes("acquire"), touchedLease);
      assert.equal(f.events.includes("release"), touchedLease);
      assert.equal(
        fs.existsSync(
          path.join(
            f.root,
            ".sites-runtime/reviewed-release-stage-" + sha,
            "stage-files.json",
          ),
        ),
        false,
      );
    },
  );
