import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  parseReviewedPublishCommandArgs,
  registerReviewedPublishCommand,
  registerProductionReviewedPublishCommand,
  productionReviewedPublishCommand,
  runReviewedPublishCommand,
} from "../scripts/reviewed-publish-command.mjs";
import { createReviewedVersionContentReader } from "../scripts/reviewed-version-content-reader.mjs";
import { createReviewedReleaseLoader } from "../scripts/reviewed-release-loader.mjs";
import {
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
  assertReviewedStagedBuildCurrent,
} from "../scripts/staged-build-provenance.mjs";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";

const closed = /release closed/;
const bytesDigest = (raw) => createHash("sha256").update(raw).digest("hex");
function fixture() {
  let clock = 1000;
  const original = stagedBuildFixture({
    createVerifier: createReviewedStagedBuildVerifier,
    digest: stagedEvidenceDigest,
    version: "1.0",
    now: () => clock,
  });
  const calls = { action: 0, build: 0, content: 0, execute: 0 };
  const baseline = {
    accountId: original.staged.accountId,
    workerName: original.staged.workerName,
    databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    activeVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    latestVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    bindings: [{ name: "DB", type: "d1" }],
    settingsBindings: [{ name: "DB", type: "d1" }],
    snapshotSha256: "c".repeat(64),
    fileAssetsCount: 0,
    previewAssetsCount: 0,
    publicVersion: "v0.5.13",
    publicCommit: "cd".repeat(20),
    assetsRoutingMetadataAvailable: false,
    protectedTaskState: {
      syntheticOnly: true,
      tables: { site_tasks: { count: 0 } },
    },
  };
  const scope = {
    action: "select-existing-version",
    expectedCommit: original.params.approval.sourceCommit,
    expectedVersion: original.params.approval.version,
    stagedVersionId: original.params.approval.versionId,
    baselineSha256: stagedEvidenceDigest(baseline),
  };
  const action = {
    schemaVersion: "unnc-reviewed-publish-action-v1",
    action: scope.action,
    accountId: baseline.accountId,
    workerName: baseline.workerName,
    sourceCommit: scope.expectedCommit,
    version: scope.expectedVersion,
    versionId: scope.stagedVersionId,
    baselineSha256: scope.baselineSha256,
    expiresAt: 100000,
    evidence: {
      fullCiSha256: "a".repeat(64),
      independentSecurityAuditSha256: "b".repeat(64),
      resourceVerificationSha256: "c".repeat(64),
      backupSha256: "d".repeat(64),
      rollbackSha256: "e".repeat(64),
    },
    stagedBaseline: baseline,
  };
  const input = {
    sourceCommit: scope.expectedCommit,
    cleanCheckout: true,
    files: [
      { name: "cloud/worker.ts", bytes: Buffer.from("synthetic source only") },
    ],
    configBytes: Buffer.from("synthetic config"),
    lockBytes: Buffer.from("synthetic lock"),
    toolchainBytes: Buffer.from("synthetic installed toolchain"),
    buildRun: {
      command: ["npm", "run", "build"],
      exitCode: 0,
      signal: null,
      spawnError: null,
      timedOut: false,
      timeoutMs: 1000,
      startedAt: 1,
      finishedAt: 101,
    },
  };
  const evidence = structuredClone({
    approval: original.params.approval,
    buildEvidence: original.params.buildEvidence,
    uploadReceipt: original.params.uploadReceipt,
    artifactManifest: original.params.artifactManifest,
  });
  Object.assign(evidence.buildEvidence, {
    sourceManifestSha256: stagedEvidenceDigest({
      schemaVersion: "unnc-build-source-files-v1",
      files: input.files.map((file) => ({
        name: file.name,
        bytes: file.bytes.length,
        sha256: bytesDigest(file.bytes),
      })),
    }),
    configSha256: bytesDigest(input.configBytes),
    lockSha256: bytesDigest(input.lockBytes),
    toolchainSha256: bytesDigest(input.toolchainBytes),
    buildRun: structuredClone(input.buildRun),
  });
  evidence.approval.buildEvidenceSha256 = stagedEvidenceDigest(
    evidence.buildEvidence,
  );
  const anchor = {
    schemaVersion: "unnc-reviewed-release-anchor-v1",
    approvalSha256: stagedEvidenceDigest(evidence.approval),
    accountId: action.accountId,
    workerName: action.workerName,
    sourceCommit: scope.expectedCommit,
    version: scope.expectedVersion,
    versionId: scope.stagedVersionId,
    sourceManifestSha256: evidence.buildEvidence.sourceManifestSha256,
    configSha256: evidence.buildEvidence.configSha256,
    lockSha256: evidence.buildEvidence.lockSha256,
    toolchainSha256: evidence.buildEvidence.toolchainSha256,
    expiresAt: evidence.approval.expiresAt,
  };
  const response = () => {
    const boundary = "synthetic-stage10-wire";
    return new Response(
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="worker.mjs"; filename="worker.mjs"\r\nContent-Type: application/javascript+module\r\n\r\n`,
        ),
        original.bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
      {
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "cf-entrypoint": "worker.mjs",
        },
      },
    );
  };
  const loaderPorts = {
    approvalRoot: {
      read: async () => {
        calls.build++;
        return anchor;
      },
    },
    evidenceStore: { read: async () => evidence },
    buildInputReader: { read: async () => input },
    moduleReader: { read: async () => original.bytes },
    uploadedVersionReader: createReviewedVersionContentReader({
      request: async (url, options) => {
        calls.content++;
        assert.equal(
          url,
          `https://api.cloudflare.com/client/v4/accounts/${action.accountId}/workers/scripts/${action.workerName}/content/v2?version=${scope.stagedVersionId}`,
        );
        assert.equal(options.method, "GET");
        assert.equal(options.redirect, "error");
        return response();
      },
    }),
    now: () => clock,
    transportTimeoutMs: 1000,
  };
  const verifierScope = {
    expectedCommit: scope.expectedCommit,
    expectedVersion: scope.expectedVersion,
    stagedVersionId: scope.stagedVersionId,
  };
  let received;
  const ports = {
    actionApprovalRoot: {
      read: async (query, { signal }) => {
        calls.action++;
        assert.deepEqual(query, scope);
        assert.equal(Object.isFrozen(query), true);
        assert.equal(signal instanceof AbortSignal, true);
        return action;
      },
    },
    releaseLoader: createReviewedReleaseLoader(loaderPorts),
    execute: async (options) => {
      calls.execute++;
      received = options;
      assert.equal(calls.action, 2);
      assert.equal(Object.isFrozen(options), true);
      assert.equal(
        Object.isFrozen(
          options.stagedBaseline.protectedTaskState.tables.site_tasks,
        ),
        true,
      );
      assert.deepEqual(options.stagedBaseline, baseline);
      assert.notEqual(options.stagedBaseline, baseline);
      assert.equal(
        stagedEvidenceDigest(options.stagedBaseline),
        scope.baselineSha256,
      );
      assert.throws(
        () =>
          bindReviewedStagedBuild(
            structuredClone(options.reviewedBuildVerifier),
            verifierScope,
          ),
        closed,
      );
      const binding = bindReviewedStagedBuild(
        options.reviewedBuildVerifier,
        verifierScope,
      );
      const proof = await verifyReviewedStagedBuild(binding, original.staged, {
        candidateVersionId: scope.stagedVersionId,
      });
      assertReviewedStagedBuildCurrent(binding, proof, {
        candidateVersionId: scope.stagedVersionId,
      });
      return "synthetic execute result";
    },
    now: () => clock,
    approvalTimeoutMs: 1000,
  };
  const make = () => registerReviewedPublishCommand(ports);
  const run = (command = make(), requested = scope) =>
    runReviewedPublishCommand(command, requested);
  return {
    original,
    calls,
    scope,
    baseline,
    action,
    anchor,
    input,
    evidence,
    ports,
    loaderPorts,
    make,
    run,
    received: () => received,
    setClock: (value) => {
      clock = value;
    },
  };
}
function args(scope) {
  return [
    "--yes",
    "--code-only",
    "--retain-production-assets",
    "--deploy-retained-version",
    `--expected-commit=${scope.expectedCommit}`,
    `--expected-version=${scope.expectedVersion}`,
    `--staged-version-id=${scope.stagedVersionId}`,
    `--baseline-sha256=${scope.baselineSha256}`,
  ];
}

test("production defaults closed; JSON, cloned command and a build verifier cannot register an action", async () => {
  const f = fixture();
  const genuine = f.make();
  for (const fake of [
    productionReviewedPublishCommand,
    {},
    structuredClone(genuine),
    JSON.parse(JSON.stringify(genuine)),
    f.original.verifier,
    f.action,
  ])
    await assert.rejects(f.run(fake), closed);
  assert.deepEqual(f.calls, { action: 0, build: 0, content: 0, execute: 0 });
});

test("strict explicit CLI scope accepts only all eight white-listed arguments", () => {
  const f = fixture();
  const scope = parseReviewedPublishCommandArgs(args(f.scope).reverse());
  assert.deepEqual(scope, f.scope);
  assert.equal(Object.isFrozen(scope), true);
});
for (const [name, mutate] of [
  ["missing approval flag", (a) => a.slice(1)],
  [
    "missing commit",
    (a) => a.filter((x) => !x.startsWith("--expected-commit=")),
  ],
  ["duplicate", (a) => [...a, a[0]]],
  ["unknown", (a) => [...a, "--wait-for-main"]],
  ["flag value", (a) => a.map((x) => (x === "--yes" ? "--yes=true" : x))],
  [
    "split values",
    (a) =>
      a.flatMap((x) =>
        x.startsWith("--expected-version=")
          ? ["--expected-version", "1.0"]
          : [x],
      ),
  ],
  [
    "bad commit",
    (a) =>
      a.map((x) =>
        x.startsWith("--expected-commit=") ? "--expected-commit=main" : x,
      ),
  ],
  [
    "latest",
    (a) =>
      a.map((x) =>
        x.startsWith("--staged-version-id=") ? "--staged-version-id=latest" : x,
      ),
  ],
  ["environment path", (a) => [...a, "--provider=/tmp/approval.mjs"]],
])
  test(`CLI ${name} cannot infer authorization or scope`, () => {
    const f = fixture();
    assert.throws(
      () => parseReviewedPublishCommandArgs(mutate(args(f.scope))),
      closed,
    );
  });

test("stage-only upload is explicitly unsupported in CLI and broker", async () => {
  const f = fixture();
  assert.throws(
    () =>
      parseReviewedPublishCommandArgs([
        ...args(f.scope),
        "--stage-retained-version",
      ]),
    /stage-only upload is not implemented/,
  );
  await assert.rejects(
    f.run(f.make(), { ...f.scope, action: "stage-only-upload" }),
    /stage-only upload is not implemented/,
  );
  assert.deepEqual(f.calls, { action: 0, build: 0, content: 0, execute: 0 });
});

test("separate synthetic action approval plus actual multipart loader pass a genuine verifier to execute", async () => {
  const f = fixture();
  assert.equal(await f.run(), "synthetic execute result");
  assert.equal(f.calls.action, 2);
  assert.equal(f.calls.build > 0, true);
  assert.equal(f.calls.content, 2);
  assert.equal(f.calls.execute, 1);
});

for (const [name, mutate] of [
  [
    "target account",
    (a) => {
      a.accountId = "a".repeat(32);
    },
  ],
  [
    "target worker",
    (a) => {
      a.workerName = "other-worker";
    },
  ],
  [
    "action",
    (a) => {
      a.action = "upload";
    },
  ],
  [
    "source",
    (a) => {
      a.sourceCommit = "cd".repeat(20);
    },
  ],
  [
    "version",
    (a) => {
      a.version = "v0.5.12";
    },
  ],
  [
    "UUID",
    (a) => {
      a.versionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    },
  ],
  [
    "baseline scope",
    (a) => {
      a.baselineSha256 = "f".repeat(64);
    },
  ],
  [
    "baseline bytes",
    (a) => {
      a.stagedBaseline.fileAssetsCount++;
    },
  ],
  [
    "baseline account",
    (a) => {
      a.stagedBaseline.accountId = "a".repeat(32);
    },
  ],
  [
    "missing baseline",
    (a) => {
      delete a.stagedBaseline;
    },
  ],
  [
    "missing protected state",
    (a) => {
      delete a.stagedBaseline.protectedTaskState;
    },
  ],
  [
    "unrelated extra authority",
    (a) => {
      a.approved = true;
    },
  ],
  [
    "expired",
    (a) => {
      a.expiresAt = 1000;
    },
  ],
  [
    "invalid expiry",
    (a) => {
      a.expiresAt = Infinity;
    },
  ],
])
  test(`wrong ${name} rejects before loader or executor`, async () => {
    const f = fixture();
    mutate(f.action);
    await assert.rejects(f.run(), closed);
    assert.deepEqual(f.calls, { action: 1, build: 0, content: 0, execute: 0 });
  });

for (const gate of [
  "fullCiSha256",
  "independentSecurityAuditSha256",
  "resourceVerificationSha256",
  "backupSha256",
  "rollbackSha256",
])
  test(`absent ${gate} closes the action before build verification`, async () => {
    for (const value of [undefined, "", "0".repeat(64), "self-attested"]) {
      const f = fixture();
      if (value === undefined) delete f.action.evidence[gate];
      else f.action.evidence[gate] = value;
      await assert.rejects(f.run(), closed);
      assert.deepEqual(f.calls, {
        action: 1,
        build: 0,
        content: 0,
        execute: 0,
      });
    }
  });

test("build anchor alone does not authorize traffic even with a genuine loader", async () => {
  const f = fixture();
  f.ports.actionApprovalRoot.read = async () => f.anchor;
  await assert.rejects(f.run(), closed);
  assert.equal(f.calls.build, 0);
  assert.equal(f.calls.execute, 0);
});

for (const [name, mutate] of [
  [
    "evidence",
    (a) => {
      a.evidence.independentSecurityAuditSha256 = "f".repeat(64);
    },
  ],
  [
    "expiry extension",
    (a) => {
      a.expiresAt++;
    },
  ],
  [
    "revocation",
    (a) => {
      delete a.evidence.rollbackSha256;
    },
  ],
  [
    "baseline",
    (a) => {
      a.stagedBaseline.protectedTaskState.tables.site_tasks.count++;
    },
  ],
])
  test(`approval ${name} drift during loader readback prevents execute`, async () => {
    const f = fixture();
    const original = f.loaderPorts.uploadedVersionReader;
    f.loaderPorts.uploadedVersionReader = {
      read: async (...arguments_) => {
        const wire = await original.read(...arguments_);
        mutate(f.action);
        return wire;
      },
    };
    f.ports.releaseLoader = createReviewedReleaseLoader(f.loaderPorts);
    await assert.rejects(f.run(), closed);
    assert.equal(f.calls.action, 2);
    assert.equal(f.calls.content, 1);
    assert.equal(f.calls.execute, 0);
  });

test("action expiry during genuine multipart loading prevents execute", async () => {
  const f = fixture();
  const original = f.loaderPorts.uploadedVersionReader;
  f.loaderPorts.uploadedVersionReader = {
    read: async (...arguments_) => {
      const wire = await original.read(...arguments_);
      f.setClock(2000);
      return wire;
    },
  };
  f.ports.releaseLoader = createReviewedReleaseLoader(f.loaderPorts);
  f.action.expiresAt = 1500;
  await assert.rejects(f.run(), closed);
  assert.equal(f.calls.execute, 0);
  assert.equal(f.calls.action, 2);
});

test("copied loader and dishonest multipart bytes cannot reach execute", async () => {
  for (const corrupt of [false, true]) {
    const f = fixture();
    if (corrupt) {
      f.loaderPorts.uploadedVersionReader = {
        read: async () =>
          new Response("wrong bytes", {
            headers: {
              "content-type": "multipart/form-data; boundary=synthetic",
              "cf-entrypoint": "worker.mjs",
            },
          }),
      };
      f.ports.releaseLoader = createReviewedReleaseLoader(f.loaderPorts);
    } else f.ports.releaseLoader = structuredClone(f.ports.releaseLoader);
    await assert.rejects(f.run(), closed);
    assert.equal(f.calls.execute, 0);
  }
});

test("registration captures read and execute; later port replacement cannot redirect them", async () => {
  const f = fixture();
  const command = f.make();
  f.ports.actionApprovalRoot.read = () => {
    throw new Error("replacement");
  };
  f.ports.execute = () => {
    throw new Error("replacement");
  };
  assert.equal(await f.run(command), "synthetic execute result");
});

test("request snapshot survives mutation during action reads and execute receives a private frozen baseline", async () => {
  const f = fixture();
  const requested = { ...f.scope };
  const read = f.ports.actionApprovalRoot.read;
  f.ports.actionApprovalRoot.read = (...arguments_) => {
    requested.expectedCommit = "cd".repeat(20);
    return read(...arguments_);
  };
  const execute = f.ports.execute;
  f.ports.execute = async (options) => {
    const result = await execute(options);
    f.baseline.protectedTaskState.tables.site_tasks.count = 10;
    assert.equal(
      options.stagedBaseline.protectedTaskState.tables.site_tasks.count,
      0,
    );
    assert.throws(() => {
      options.stagedBaseline.fileAssetsCount = 99;
    }, TypeError);
    return result;
  };
  assert.equal(await f.run(f.make(), requested), "synthetic execute result");
});

test("uncooperative action read times out with no loader or later execution", async () => {
  const f = fixture();
  let resolve;
  f.ports.actionApprovalRoot.read = () =>
    new Promise((done) => {
      resolve = done;
    });
  f.ports.approvalTimeoutMs = 10;
  await assert.rejects(f.run(), closed);
  resolve(f.action);
  await new Promise((done) => setImmediate(done));
  assert.equal(f.calls.build, 0);
  assert.equal(f.calls.execute, 0);
});

for (const [name, value] of [
  ["NaN", NaN],
  ["typed bytes", new Uint8Array([1])],
  ["date", new Date(0)],
  ["sparse array", Array(2)],
  [
    "custom array property",
    Object.assign(["valid"], { authority: "ignored by JSON" }),
  ],
  ["oversized string", "x".repeat(65537)],
  ["undefined", undefined],
])
  test(`non-JSON baseline ${name} cannot be hidden behind a canonical digest`, async () => {
    const f = fixture();
    f.baseline.extra = value;
    f.scope.baselineSha256 = stagedEvidenceDigest(f.baseline);
    f.action.baselineSha256 = f.scope.baselineSha256;
    await assert.rejects(f.run(), closed);
    assert.deepEqual(f.calls, { action: 1, build: 0, content: 0, execute: 0 });
  });

test("cyclic baseline and empty evidence close before loader", async () => {
  for (const corrupt of ["cycle", "no evidence"]) {
    const f = fixture();
    if (corrupt === "cycle") f.baseline.extra = f.baseline;
    else f.action.evidence = {};
    await assert.rejects(f.run(), closed);
    assert.deepEqual(f.calls, { action: 1, build: 0, content: 0, execute: 0 });
  }
});

test("expiry sampled immediately before execute closes the final await gap", async () => {
  const f = fixture();
  let samples = 0;
  f.ports.now = () => (++samples < 3 ? 1000 : 1500);
  f.action.expiresAt = 1500;
  await assert.rejects(f.run(), closed);
  assert.equal(f.calls.action, 2);
  assert.equal(f.calls.content, 1);
  assert.equal(f.calls.execute, 0);
});

test("extra request authority is rejected without invoking any registered port", async () => {
  const f = fixture();
  await assert.rejects(
    f.run(f.make(), { ...f.scope, reviewedBuildVerifier: f.original.verifier }),
    closed,
  );
  assert.deepEqual(f.calls, { action: 0, build: 0, content: 0, execute: 0 });
});

test("malformed registration and untrusted read errors are sanitized", async () => {
  assert.throws(() => registerReviewedPublishCommand(), closed);
  const f = fixture();
  for (const extra of [
    { execute: null },
    { now: null },
    { approvalTimeoutMs: 30001 },
    { approvalTimeoutMs: 0 },
    { actionApprovalRoot: f.ports.releaseLoader },
  ])
    assert.throws(
      () => registerReviewedPublishCommand({ ...f.ports, ...extra }),
      closed,
    );
  assert.throws(
    () =>
      registerReviewedPublishCommand({
        get actionApprovalRoot() {
          throw new Error("synthetic-private-token");
        },
      }),
    (error) => error.message.match(closed) && !error.message.includes("token"),
  );
  f.ports.actionApprovalRoot.read = () => {
    throw new Error("synthetic-private-token");
  };
  await assert.rejects(f.run(), (error) => {
    assert.match(error.message, closed);
    assert.equal(error.cause, undefined);
    assert.equal(error.message.includes("token"), false);
    return true;
  });
});

test("production registration is explicit server composition and cannot be replaced", async () => {
  const f = fixture();
  assert.equal(
    registerProductionReviewedPublishCommand(f.ports),
    productionReviewedPublishCommand,
  );
  assert.throws(
    () => registerProductionReviewedPublishCommand(f.ports),
    closed,
  );
  assert.equal(
    await f.run(productionReviewedPublishCommand),
    "synthetic execute result",
  );
});
