import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  ORDERED_REVIEW_MIGRATIONS,
  REVIEW_INPUT_PATHS,
  reviewPackageFromBytes,
  stage6ProductionPackage,
} from "../../scripts/stage6-production-package.mjs";

const app = new URL("../..", import.meta.url);
const source = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: app,
  encoding: "utf8",
}).trim();
const bytes = () =>
  Object.fromEntries(
    REVIEW_INPUT_PATHS.map((relative) => [
      relative,
      fs.readFileSync(new URL(relative, app)),
    ]),
  );
const hash = (input) => createHash("sha256").update(input).digest("hex");
const template = "docs/templates/stage6-production-config.review.json";

test("exact fixed source CLI emits closed ordered review registration without changing inputs", () => {
  const before = Object.fromEntries(
    Object.entries(bytes()).map(([name, input]) => [name, hash(input)]),
  );
  const child = spawnSync(
    process.execPath,
    ["scripts/stage6-production-package.mjs", "--source", source],
    { cwd: app, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.equal(child.status, 75);
  assert.equal(child.stderr, "");
  const result = JSON.parse(child.stdout);
  assert.equal(result.sourceFilesVerified, true);
  assert.equal(result.sourceRevision, source);
  assert.equal(result.releaseReady, false);
  assert.equal(result.productionExecution, false);
  assert.equal(result.liveModelDispatch, false);
  assert.equal(result.productionObserved, false);
  assert.equal(result.metadataInspectorConnected, false);
  assert.equal(result.executableByCurrentMigrator, false);
  assert.equal(result.admission, "closed");
  assert.deepEqual(
    result.migrations.map((item) => [item.id, item.dependsOn]),
    [
      ["0006", "0005"],
      ["0007", "0006"],
      ["0008", "0007"],
      ["0009", "0008"],
      ["0010", "0009"],
      ["0011", "0010"],
      ["0012", "0011"],
    ],
  );
  assert.ok(
    result.migrations.every(
      (item) => !item.executable && item.registeredWithProductionMigrator,
    ),
  );
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(bytes()).map(([name, input]) => [name, hash(input)]),
    ),
    before,
  );
});

test("a modified SQL cannot replace the reviewed order, including baseline", () => {
  for (const path of [
    "cloud/migrations/0005-password-reset.sql",
    ...ORDERED_REVIEW_MIGRATIONS.map((item) => item.path),
  ]) {
    const altered = bytes();
    altered[path] = Buffer.concat([
      altered[path],
      Buffer.from("\n-- altered\n"),
    ]);
    assert.throws(
      () => reviewPackageFromBytes(source, altered),
      /migration drift/,
    );
  }
});

test("filled bindings, credentials, claimed evidence or enabled admission cannot activate the review template", () => {
  const mutations = [
    (value) => {
      value.admission = "open";
    },
    (value) => {
      value.deploymentEnabled = true;
    },
    (value) => {
      value.productionExecution = true;
    },
    (value) => {
      value.modelDispatch = "approved_live";
    },
    (value) => {
      value.resources.existingD1Reference = "resource-placeholder";
    },
    (value) => {
      value.resources.secret = "test-only-sentinel";
    },
    (value) => {
      value.evidence.productionSchemaReview = "claimed";
    },
  ];
  for (const mutate of mutations) {
    const input = bytes();
    const value = JSON.parse(input[template]);
    mutate(value);
    input[template] = Buffer.from(JSON.stringify(value));
    assert.throws(
      () => reviewPackageFromBytes(source, input),
      /cannot grant production admission/,
    );
  }
});

test("missing coverage, unknown source or credential path fails before any execution path", () => {
  const input = bytes();
  delete input[ORDERED_REVIEW_MIGRATIONS[0].path];
  assert.throws(() => reviewPackageFromBytes(source, input), /allowlisted/);
  const extra = bytes();
  extra[".env"] = Buffer.from("test-only-sentinel");
  assert.throws(() => reviewPackageFromBytes(source, extra), /allowlisted/);
  assert.throws(
    () => reviewPackageFromBytes("main", bytes()),
    /Exact source SHA/,
  );
  const child = spawnSync(
    process.execPath,
    ["scripts/stage6-production-package.mjs", "--source", "0".repeat(40)],
    { cwd: app, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.status, 2);
  assert.equal(child.stdout, "");
});

test("CLI cannot accept apply, deployment, SQL or resource configuration arguments", () => {
  for (const flag of [
    "--apply",
    "--execute",
    "--deploy",
    "--sql",
    "--config",
    "--read-production",
  ]) {
    const child = spawnSync(
      process.execPath,
      ["scripts/stage6-production-package.mjs", flag],
      { cwd: app, encoding: "utf8", timeout: 5000 },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.status, 2);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /^Usage:/);
  }
});

test("Git tree and blob OIDs cannot masquerade as exact source commits", () => {
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  const blob = execFileSync(
    "git",
    ["rev-parse", "HEAD:90-System/workbench/package.json"],
    { cwd: app, encoding: "utf8" },
  ).trim();
  for (const object of [tree, blob])
    assert.throws(
      () => stage6ProductionPackage(object),
      /must identify a commit object/,
    );
});
