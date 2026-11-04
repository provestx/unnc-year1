import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  incident,
  inspectIdentityIncident,
  reviewBindingStatus,
} from "../scripts/inspect-identity-incident.mjs";
import {
  candidateConfiguration,
  releaseVariables,
} from "../scripts/release-candidate-config.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const version = () => ({
  resources: {
    bindings: [
      { name: "MODEL_PROVIDER", type: "plain_text", text: "openai" },
      {
        name: "OPENAI_MODEL_REVIEW_ID",
        type: "plain_text",
        text: "SYNTHETIC_REVIEW",
      },
      {
        name: "OPENAI_REVIEW_SOURCE_REVISION",
        type: "plain_text",
        text: "a".repeat(40),
      },
    ],
  },
});
const fixture = () => {
  const calls = [];
  const options = {
    readActive: async () => {
      calls.push("active");
      return { id: incident.previous, version: version() };
    },
    readCandidate: async (id) => {
      calls.push("candidate");
      assert.equal(id, incident.candidate);
      return {
        ...version(),
        id: incident.candidate,
        annotations: { "workers/message": `UNNC Study 1.1 ${incident.source}` },
      };
    },
    readMaintenance: async () => {
      calls.push("maintenance");
      return true;
    },
    compareConfiguration: async () => {
      calls.push("config");
      return true;
    },
  };
  return { calls, options };
};

test("exact metadata inspection remains explicitly non-authorizing without original files", async () => {
  const f = fixture();
  const result = await inspectIdentityIncident(f.options);
  assert.deepEqual(f.calls, [
    "active",
    "candidate",
    "config",
    "maintenance",
    "active",
  ]);
  assert.equal(result.build, "not-available");
  assert.equal(result.reviewRevisionMatchesCandidateSource, false);
  assert.equal(result.candidateBytesToBuild, "not-independently-verified");
  assert.equal(result.trafficSelectionAuthorized, false);
});

test("original build files are checked against expected byte hashes, not their names", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "incident-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packageFile = path.join(dir, "build.tar.gz"),
    manifestFile = path.join(dir, "manifest.json");
  await writeFile(packageFile, "synthetic archive");
  const buildHashes = { "dist/server/index.js": digest("synthetic code") };
  const receipt = {
    archiveSha256: digest("synthetic archive"),
    actualCheckout: incident.source,
    gitTree: incident.tree,
    executionId: incident.execution,
    buildHashes,
    buildManifestSha256: digest(JSON.stringify(buildHashes)),
  };
  await writeFile(manifestFile, JSON.stringify(receipt));
  const f = fixture();
  f.options.expected = {
    ...incident,
    packageSha256: digest("synthetic archive"),
    manifestSha256: receipt.buildManifestSha256,
  };
  f.options.packageFile = packageFile;
  f.options.manifestFile = manifestFile;
  const result = await inspectIdentityIncident(f.options);
  assert.equal(result.build, "archive-and-receipt-match");
  assert.equal(result.trafficSelectionAuthorized, false);
  await writeFile(packageFile, "tampered archive");
  f.calls.length = 0;
  await assert.rejects(
    inspectIdentityIncident(f.options),
    /byte hashes differ/,
  );
  assert.deepEqual(f.calls, []);
  await assert.rejects(
    inspectIdentityIncident({ ...f.options, manifestFile: undefined }),
    /Both original build files/,
  );
});

test("candidate, traffic, configuration and maintenance mismatches fail closed", async () => {
  for (const changed of [
    { readActive: async () => ({ id: incident.candidate, version: {} }) },
    {
      readCandidate: async () => ({
        annotations: { "workers/message": "wrong" },
      }),
    },
    { compareConfiguration: async () => false },
    { readMaintenance: async () => false },
  ])
    await assert.rejects(
      inspectIdentityIncident({ ...fixture().options, ...changed }),
    );
  const f = fixture();
  let reads = 0;
  f.options.readActive = async () => ({
    id: ++reads === 1 ? incident.previous : incident.candidate,
    version: version(),
  });
  await assert.rejects(
    inspectIdentityIncident(f.options),
    /changed during inspection/,
  );
});

test("model bindings must be exact unique plain text and the source match is explicit", () => {
  const old = version(),
    candidate = version();
  assert.equal(
    reviewBindingStatus(old, candidate, incident.source)
      .reviewRevisionMatchesCandidateSource,
    false,
  );
  candidate.resources.bindings[2].text = incident.source;
  assert.throws(
    () => reviewBindingStatus(old, candidate, incident.source),
    /changed/,
  );
  old.resources.bindings[2].text = incident.source;
  assert.equal(
    reviewBindingStatus(old, candidate, incident.source)
      .reviewRevisionMatchesCandidateSource,
    true,
  );
  candidate.resources.bindings.push({ ...candidate.resources.bindings[0] });
  assert.throws(
    () => reviewBindingStatus(old, candidate, incident.source),
    /unconfirmed/,
  );
});

test("model binding checks catch changes that generic candidate configuration omits", () => {
  const old = version();
  old.resources.bindings.push(
    ...Object.entries(releaseVariables).map(([name, text]) => ({
      name,
      type: "plain_text",
      text,
    })),
  );
  old.resources.script_runtime = { assets: { run_worker_first: true } };
  const candidate = structuredClone(old);
  candidate.resources.bindings.find(
    (row) => row.name === "OPENAI_REVIEW_SOURCE_REVISION",
  ).text = incident.source;
  assert.equal(candidateConfiguration(old, candidate).valid, true);
  assert.throws(
    () => reviewBindingStatus(old, candidate, incident.source),
    /changed/,
  );
});
