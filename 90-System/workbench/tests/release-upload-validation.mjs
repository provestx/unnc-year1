import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  validateUpload,
  validationMessage,
} from "../scripts/release-upload-validation.mjs";
import { verifiedBuild } from "../scripts/release-ci-status.mjs";
import { releaseVariables } from "../scripts/release-retained-upload.mjs";
const sha = "1".repeat(40);
test("upload diagnostic rejects an unapproved branch before any GitHub read", async () => {
  await assert.rejects(
    verifiedBuild({
      repository: "provestx/unnc-year1",
      branch: "unreviewed-branch",
      request: () => {
        throw Error("must not read");
      },
    }),
    /Invalid release source/,
  );
});
function fixture({
  lost = false,
  changed = false,
  badFlag = false,
  missingFlags = false,
  dropBinding = false,
  badResource,
} = {}) {
  const version = (desired) => ({
    annotations: { "workers/message": validationMessage(sha) },
    resources: {
      bindings: [
        { name: "ASSETS", type: "assets" },
        {
          name: "DB",
          type: "d1",
          id: "SYNTHETIC_DB",
          database_id: "SYNTHETIC_DB",
        },
        {
          name: "MATERIAL_ORIGINALS",
          type: "r2_bucket",
          bucket_name: "SYNTHETIC_ORIGINAL",
        },
        {
          name: "MATERIAL_CLEAN",
          type: "r2_bucket",
          bucket_name: "SYNTHETIC_CLEAN",
        },
        { name: "SESSION_SECRET", type: "secret_text" },
        ...Object.entries(!desired && missingFlags ? {} : releaseVariables).map(
          ([name, value]) => ({
            name,
            type: "plain_text",
            text: desired ? value : "old",
          }),
        ),
      ],
      script_runtime: {
        assets: {
          raw_run_worker_first: true,
          serve_directly: false,
          headers: {},
        },
      },
    },
  });
  let reads = 0,
    publicReads = 0,
    report;
  return {
    get report() {
      return report;
    },
    get publicReads() {
      return publicReads;
    },
    options: {
      sha,
      readActive: async () => ({
        id: ++reads === 1 || !changed ? "live" : "unexpected",
        version: version(false),
      }),
      readPublic: async () => {
        publicReads++;
        return { version: "1.0", commit: "2".repeat(40) };
      },
      upload: async () => {
        if (lost) throw Error("lost upload response");
        return "candidate";
      },
      read: async (route) => {
        if (route.endsWith("/versions")) return { items: [{ id: "live" }] };
        const candidate = version(true);
        if (dropBinding) candidate.resources.bindings.shift();
        if (badResource) {
          const row = candidate.resources.bindings.find(
            (item) => item.name === badResource,
          );
          row[row.type === "d1" ? "database_id" : "bucket_name"] =
            "DIFFERENT_SYNTHETIC_RESOURCE";
        }
        if (badFlag)
          candidate.resources.bindings.find(
            (row) => row.name === "ACCOUNTS_ENABLED",
          ).text = "false";
        return candidate;
      },
      writeReport: async (value) => {
        report = value;
      },
    },
  };
}
test("only-upload reads candidate structure and required booleans while live traffic stays unchanged", async () => {
  const run = fixture();
  const report = await validateUpload(run.options);
  assert.equal(report.status, "uploaded-configuration-verified");
  assert.equal(report.activeVersionUnchanged, true);
  assert.equal(report.publicVersionUnchanged, true);
  assert.equal(report.requiredFlagsSatisfied, true);
  assert.equal(report.intentionalOverridden.length, 3);
  assert.equal(run.publicReads, 2);
  assert.equal(JSON.stringify(report).includes('"text"'), false);
  assert.equal(JSON.stringify(report).includes('"id"'), false);
});
test("old version without activation flags allows exactly three intentional plaintext additions", async () => {
  const run = fixture({ missingFlags: true });
  const report = await validateUpload(run.options);
  assert.equal(report.bindingNamesAndTypesPreserved, true);
  assert.equal(report.requiredFlagsSatisfied, true);
  assert.equal(report.intentionalAdded.length, 3);
  assert.equal(report.intentionalOverridden.length, 0);
  assert.ok(report.intentionalAdded.every((row) => row.type === "plain_text"));
});
test("lost upload response still checks and records unchanged active/public versions", async () => {
  const run = fixture({ lost: true });
  await assert.rejects(validateUpload(run.options), /lost upload/);
  assert.equal(run.report.activeVersionUnchanged, true);
  assert.equal(run.report.candidateUploaded, false);
  assert.equal(run.publicReads, 2);
});
test("failed final GET still saves an unconfirmed observation instead of claiming unchanged traffic", async () => {
  const run = fixture();
  const read = run.options.readActive;
  let calls = 0;
  run.options.readActive = () =>
    ++calls === 1 ? read() : Promise.reject(new Error("Lost GET response"));
  await assert.rejects(validateUpload(run.options), /verification unconfirmed/);
  assert.equal(run.report.liveReadback, "unconfirmed");
  assert.notEqual(run.report.activeVersionUnchanged, true);
});
test("unexpected live change or an incorrect activation flag cannot pass diagnostic", async () => {
  for (const options of [
    { changed: true },
    { badFlag: true },
    { dropBinding: true },
    { badResource: "DB" },
    { badResource: "MATERIAL_ORIGINALS" },
  ]) {
    const run = fixture(options);
    await assert.rejects(validateUpload(run.options));
    assert.ok(run.report);
  }
});
test("temporary upload workflow has only a user click and cannot call deployment or D1 operations", () => {
  const yaml = fs.readFileSync(
    new URL(
      "../../../.github/workflows/validate-release-upload.yml",
      import.meta.url,
    ),
    "utf8",
  );
  const runner = fs.readFileSync(
    new URL("../scripts/release-upload-validation.mjs", import.meta.url),
    "utf8",
  );
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /options: \[codex\/1\.1-integration\]/);
  assert.doesNotMatch(yaml, /\n  (push|pull_request|schedule):/);
  assert.doesNotMatch(
    yaml + runner,
    /versions.*deploy|selectVersion|lease\.mjs|d1 export|migrations apply/,
  );
  const offline = yaml.split("  serialize:")[1].split("  upload:")[0];
  const upload = yaml.split("  upload:")[1];
  assert.doesNotMatch(offline, /CLOUDFLARE_API_TOKEN|secrets\./);
  assert.match(offline, /npm ci --ignore-scripts/);
  assert.doesNotMatch(upload, /npm ci|candidate-source|--serialize/);
  assert.match(yaml, /--inspect/);
  assert.match(yaml, /--serialize/);
  assert.match(yaml, /--upload/);
  assert.doesNotMatch(yaml, /RELEASE_SOURCE_BRANCH/);
  assert.match(yaml, /main-sha: \$\{\{ steps\.ci\.outputs\.main-sha \}\}/);
  assert.match(upload, /RELEASE_PROMOTED_MAIN_SHA/);
  assert.match(yaml, /candidate-source/);
  assert.match(
    yaml,
    /\$GITHUB_WORKSPACE\/90-System\/workbench\/scripts\/release-upload-validation\.mjs/,
  );
});
