import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
  assertReviewedStagedBuildCurrent,
} from "../scripts/staged-build-provenance.mjs";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";
const fixture = (extra = {}) =>
  stagedBuildFixture({
    createVerifier: createReviewedStagedBuildVerifier,
    digest: stagedEvidenceDigest,
    ...extra,
  });
const scope = {
  expectedCommit: "ab".repeat(20),
  expectedVersion: "v0.5.12",
  stagedVersionId: "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
};
const options = { candidateVersionId: scope.stagedVersionId };
const bind = (f) => bindReviewedStagedBuild(f.verifier, scope);

test("the current product version 1.0 is accepted with its exact approved identity", async () => {
  const f = fixture({ version: "1.0" }),
    binding = bindReviewedStagedBuild(f.verifier, {
      ...scope,
      expectedVersion: "1.0",
    });
  const proof = await verifyReviewedStagedBuild(binding, f.staged, options);
  assertReviewedStagedBuildCurrent(binding, proof, options);
});

test("independently approved tuple verifies complete uploaded module bytes twice", async () => {
  let calls = 0;
  const f = fixture({
    readUploadedVersion: async (tuple) => {
      calls++;
      assert.deepEqual(tuple, {
        accountId: f.staged.accountId,
        workerName: f.staged.workerName,
        versionId: options.candidateVersionId,
      });
      assert.equal(Object.isFrozen(tuple), true);
      return f.response();
    },
  });
  const binding = bind(f);
  for (let i = 0; i < 2; i++) {
    const proof = await verifyReviewedStagedBuild(binding, f.staged, options);
    assertReviewedStagedBuildCurrent(binding, proof, options);
  }
  assert.equal(calls, 2);
});
test("JSON and cloned ports cannot authorize a release", () => {
  const f = fixture();
  for (const verifier of [
    null,
    {},
    structuredClone(f.verifier),
    f.params.approval,
  ])
    assert.throws(
      () => bindReviewedStagedBuild(verifier, scope),
      /release closed/,
    );
  for (const changed of [
    { expectedCommit: "0".repeat(40) },
    { expectedVersion: "v1.0.0" },
    { stagedVersionId: null },
  ])
    assert.throws(
      () => bindReviewedStagedBuild(f.verifier, { ...scope, ...changed }),
      /release closed/,
    );
});
test("approval and evidence inputs are frozen snapshots rather than mutable caller claims", async () => {
  const f = fixture(),
    binding = bind(f);
  f.params.approval.sourceCommit = "0".repeat(40);
  f.params.approval.expiresAt = 0;
  f.params.artifactManifest.modules[0].sha256 = "0".repeat(64);
  f.params.buildEvidence.exitCode = 1;
  const proof = await verifyReviewedStagedBuild(binding, f.staged, options);
  assertReviewedStagedBuildCurrent(binding, proof, options);
});
for (const change of [
  (p) => (p.approvedApprovalSha256 = "0".repeat(64)),
  (p) => (p.buildEvidence.sourceCommit = "0".repeat(40)),
  (p) => (p.buildEvidence.cleanCheckout = false),
  (p) => (p.buildEvidence.exitCode = 1),
  (p) => (p.buildEvidence.signal = "SIGTERM"),
  (p) => (p.uploadReceipt.versionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"),
  (p) => p.artifactManifest.modules.push(p.artifactManifest.modules[0]),
]) {
  test("unreviewed, unsuccessful or mismatched source/upload evidence closes the constructor", () => {
    const f = fixture();
    change(f.params);
    assert.throws(
      () => createReviewedStagedBuildVerifier(f.params),
      /release closed/,
    );
  });
}
for (const mutation of [
  { payload: Buffer.from("different same tag source") },
  { type: "application/wasm" },
  { duplicate: true },
  { extra: true },
  { missing: true },
  { name: "../worker.mjs" },
  { responseEntrypoint: "other.mjs" },
]) {
  test("matching annotations cannot authorize missing, extra, changed, duplicated or mistyped bytes", async () => {
    let f;
    f = fixture({ readUploadedVersion: async () => f.response(mutation) });
    await assert.rejects(
      verifyReviewedStagedBuild(bind(f), f.staged, options),
      /release closed/,
    );
  });
}
test("missing or wrong annotations reject before uploaded byte transport", async () => {
  let calls = 0;
  const f = fixture({
    readUploadedVersion: async () => {
      calls++;
      return f.response();
    },
  });
  for (const candidateBuild of [
    null,
    { ...f.staged.candidateBuild, tag: "v9.9.9" },
    { ...f.staged.candidateBuild, message: "private-response-never-log" },
  ])
    await assert.rejects(
      verifyReviewedStagedBuild(
        bind(f),
        { ...f.staged, candidateBuild },
        options,
      ),
      (error) => {
        assert.match(error.message, /release closed/);
        assert.equal(error.cause, undefined);
        assert.ok(!error.message.includes("private-response"));
        return true;
      },
    );
  assert.equal(calls, 0);
});
test("proof expiry and cross-binding reuse fail the synchronous final traffic gate", async () => {
  let clock = 1000;
  const f = fixture({ now: () => clock }),
    binding = bind(f),
    proof = await verifyReviewedStagedBuild(binding, f.staged, options);
  assert.throws(
    () => assertReviewedStagedBuildCurrent(bind(f), proof, options),
    /release closed/,
  );
  clock = 100000;
  assert.throws(
    () => assertReviewedStagedBuildCurrent(binding, proof, options),
    /release closed/,
  );
});
test("bounded multipart reads stop oversized streams without printing bytes", async () => {
  const f = fixture({
    readUploadedVersion: async () =>
      new Response("private-byte-".repeat(8000), {
        headers: {
          "cf-entrypoint": "worker.mjs",
          "content-type": "multipart/form-data; boundary=synthetic",
        },
      }),
  });
  await assert.rejects(
    verifyReviewedStagedBuild(bind(f), f.staged, options),
    (error) => {
      assert.match(error.message, /release closed/);
      assert.ok(!error.message.includes("private-byte"));
      return true;
    },
  );
});

test("nonresponding proof transport expires with a bounded sanitized failure", async () => {
  const f = fixture(),
    verifier = createReviewedStagedBuildVerifier({
      ...f.params,
      transportTimeoutMs: 5,
      readUploadedVersion: async (_, { signal }) => {
        assert.equal(signal instanceof AbortSignal, true);
        return new Promise(() => {});
      },
    });
  const binding = bindReviewedStagedBuild(verifier, scope);
  await assert.rejects(
    verifyReviewedStagedBuild(binding, f.staged, options),
    (error) => {
      assert.equal(error.cause, undefined);
      assert.match(error.message, /release closed/);
      return true;
    },
  );
});

test("retained publisher CLI without explicit operator opt-in closes before baseline or production configuration reads", () => {
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-publisher-closed-"),
  );
  try {
    const child = spawnSync(
      process.execPath,
      [
        path.resolve(import.meta.dirname, "../scripts/publish-cloud.mjs"),
        "--code-only",
        "--yes",
        "--retain-production-assets",
        "--deploy-retained-version",
      ],
      {
        cwd: temporary,
        encoding: "utf8",
        timeout: 5000,
        env: {
          PATH: process.env.PATH,
          UNNC_RETAINED_BASELINE: "private-invalid-json",
          CLOUDFLARE_API_TOKEN: "synthetic-token-never-log",
        },
      },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.signal, null);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.match(
      child.stderr,
      /1\.0 retained release requires the explicit binding opt-in and three operator flags/,
    );
    assert.ok(!child.stderr.includes("private-invalid-json"));
    assert.ok(!child.stderr.includes("synthetic-token"));
    assert.deepEqual(fs.readdirSync(temporary), []);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
