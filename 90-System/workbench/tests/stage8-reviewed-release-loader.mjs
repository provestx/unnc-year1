import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createReviewedReleaseLoader,
  loadReviewedReleaseVerifier,
  productionReviewedReleaseLoader,
} from "../scripts/reviewed-release-loader.mjs";
import {
  createReviewedStagedBuildVerifier,
  stagedEvidenceDigest,
  bindReviewedStagedBuild,
  verifyReviewedStagedBuild,
  assertReviewedStagedBuildCurrent,
} from "../scripts/staged-build-provenance.mjs";
import { stagedBuildFixture } from "./fixtures/staged-build-provenance.mjs";

const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const closed = /release closed/;
function fixture() {
  const existing = stagedBuildFixture({
    createVerifier: createReviewedStagedBuildVerifier,
    digest: stagedEvidenceDigest,
    version: "1.0",
  });
  const scope = {
    expectedCommit: existing.params.approval.sourceCommit,
    expectedVersion: existing.params.approval.version,
    stagedVersionId: existing.params.approval.versionId,
  };
  const snapshot = {
    sourceCommit: scope.expectedCommit,
    cleanCheckout: true,
    files: [
      { name: "cloud/worker.ts", bytes: Buffer.from("synthetic source only") },
    ],
    configBytes: Buffer.from('{"synthetic":"config"}'),
    lockBytes: Buffer.from('{"synthetic":"lock"}'),
    toolchainBytes: Buffer.from('{"synthetic":"installed toolchain"}'),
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
  const source = {
    schemaVersion: "unnc-build-source-files-v1",
    files: snapshot.files.map((row) => ({
      name: row.name,
      bytes: row.bytes.length,
      sha256: digestBytes(row.bytes),
    })),
  };
  const evidence = structuredClone({
    approval: existing.params.approval,
    buildEvidence: existing.params.buildEvidence,
    uploadReceipt: existing.params.uploadReceipt,
    artifactManifest: existing.params.artifactManifest,
  });
  Object.assign(evidence.buildEvidence, {
    sourceManifestSha256: stagedEvidenceDigest(source),
    configSha256: digestBytes(snapshot.configBytes),
    lockSha256: digestBytes(snapshot.lockBytes),
    toolchainSha256: digestBytes(snapshot.toolchainBytes),
    buildRun: structuredClone(snapshot.buildRun),
  });
  evidence.approval.buildEvidenceSha256 = stagedEvidenceDigest(
    evidence.buildEvidence,
  );
  const anchor = {
    schemaVersion: "unnc-reviewed-release-anchor-v1",
    approvalSha256: stagedEvidenceDigest(evidence.approval),
    accountId: evidence.approval.accountId,
    workerName: evidence.approval.workerName,
    sourceCommit: scope.expectedCommit,
    version: scope.expectedVersion,
    versionId: scope.stagedVersionId,
    sourceManifestSha256: evidence.buildEvidence.sourceManifestSha256,
    configSha256: evidence.buildEvidence.configSha256,
    lockSha256: evidence.buildEvidence.lockSha256,
    toolchainSha256: evidence.buildEvidence.toolchainSha256,
    expiresAt: evidence.approval.expiresAt,
  };
  const calls = { approval: 0, evidence: 0, source: 0, modules: 0, upload: 0 };
  // Complete synthetic wire bytes, independent of Node's lazily generated
  // FormData body. Cancellation tests target the loader/transport stream, not
  // the FormData producer's implementation or first-use initialization cost.
  function response({
    payload = existing.bytes,
    type = "application/javascript+module",
    name = "worker.mjs",
    missing = false,
    extra = false,
    duplicate = false,
    responseEntrypoint = "worker.mjs",
  } = {}) {
    const boundary = "synthetic-reviewed-release";
    const chunks = [];
    const append = (fileName, fileType, raw) => {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${fileName}"; filename="${fileName}"\r\nContent-Type: ${fileType}\r\n\r\n`,
        ),
        raw,
        Buffer.from("\r\n"),
      );
    };
    if (!missing) append(name, type, payload);
    if (duplicate) append(name, type, payload);
    if (extra) append("extra.txt", "text/plain", Buffer.from("extra"));
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    return new Response(Buffer.concat(chunks), {
      headers: {
        "cf-entrypoint": responseEntrypoint,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
    });
  }
  let clock = 1000;
  const ports = {
    // Explicit synthetic independent approval root, never a real approval.
    approvalRoot: {
      read: async (requested, { signal }) => {
        calls.approval++;
        assert.deepEqual(requested, scope);
        assert.equal(Object.isFrozen(requested), true);
        assert.equal(signal instanceof AbortSignal, true);
        return anchor;
      },
    },
    evidenceStore: {
      read: async (requested) => {
        calls.evidence++;
        assert.deepEqual(requested, {
          approvalSha256: anchor.approvalSha256,
          sourceCommit: scope.expectedCommit,
          versionId: scope.stagedVersionId,
        });
        assert.equal(Object.isFrozen(requested), true);
        return evidence;
      },
    },
    buildInputReader: {
      read: async () => {
        calls.source++;
        return snapshot;
      },
    },
    moduleReader: {
      read: async (requested) => {
        calls.modules++;
        assert.equal(Object.isFrozen(requested), true);
        assert.equal(requested.name, "worker.mjs");
        return existing.bytes;
      },
    },
    uploadedVersionReader: {
      read: async (tuple) => {
        calls.upload++;
        assert.deepEqual(tuple, {
          accountId: anchor.accountId,
          workerName: anchor.workerName,
          versionId: scope.stagedVersionId,
        });
        assert.equal(Object.isFrozen(tuple), true);
        return response();
      },
    },
    now: () => clock,
    transportTimeoutMs: 100,
  };
  const make = () => createReviewedReleaseLoader(ports);
  const load = (loader = make()) => loadReviewedReleaseVerifier(loader, scope);
  const verify = async (verifier) => {
    const binding = bindReviewedStagedBuild(verifier, scope);
    const proof = await verifyReviewedStagedBuild(binding, existing.staged, {
      candidateVersionId: scope.stagedVersionId,
    });
    assertReviewedStagedBuildCurrent(binding, proof, {
      candidateVersionId: scope.stagedVersionId,
    });
    return { binding, proof };
  };
  return {
    ...existing,
    response,
    scope,
    snapshot,
    evidence,
    anchor,
    calls,
    ports,
    make,
    load,
    verify,
    setClock: (value) => {
      clock = value;
    },
  };
}

test("independent synthetic root and actual local/upload bytes mint the original opaque verifier", async () => {
  const f = fixture();
  const verifier = await f.load();
  assert.equal(Object.isFrozen(verifier), true);
  assert.deepEqual(verifier, {});
  assert.deepEqual(f.calls, {
    approval: 7,
    evidence: 1,
    source: 6,
    modules: 3,
    upload: 1,
  });
  await f.verify(verifier);
  await f.verify(verifier);
  assert.equal(f.calls.upload, 3);
  assert.equal(f.calls.source, 14);
  assert.equal(f.calls.modules, 7);
});

test("production registry, cloned loader and request/environment JSON never grant loader capability", async () => {
  const f = fixture();
  for (const fake of [
    productionReviewedReleaseLoader,
    {},
    structuredClone(f.make()),
    f.evidence,
    {
      approved: true,
      approvedApprovalSha256: f.anchor.approvalSha256,
      CLOUDFLARE_API_TOKEN: "synthetic-private-token",
    },
  ]) {
    await assert.rejects(f.load(fake), (error) => {
      assert.match(error.message, closed);
      assert.equal(error.cause, undefined);
      assert.ok(!error.message.includes("private-token"));
      return true;
    });
  }
  assert.equal(f.calls.approval, 0);
  assert.equal(f.calls.upload, 0);
  assert.throws(() => createReviewedReleaseLoader(), closed);
  assert.throws(
    () =>
      createReviewedReleaseLoader({
        ...f.ports,
        approvalRoot: f.ports.evidenceStore,
      }),
    closed,
  );
  assert.throws(
    () =>
      createReviewedReleaseLoader({
        ...f.ports,
        approvalRoot: { read: f.ports.evidenceStore.read },
      }),
    closed,
  );
});

test("self-reported replacement approval and all matching evidence hashes fail against independent anchor", async () => {
  const f = fixture();
  f.evidence.buildEvidence.sourceCommit = "c".repeat(40);
  f.evidence.approval.sourceCommit = f.evidence.buildEvidence.sourceCommit;
  f.evidence.approval.buildEvidenceSha256 = stagedEvidenceDigest(
    f.evidence.buildEvidence,
  );
  assert.notEqual(
    stagedEvidenceDigest(f.evidence.approval),
    f.anchor.approvalSha256,
  );
  await assert.rejects(f.load(), closed);
  assert.equal(f.calls.upload, 0);
});

test("exact scope and fixed account/Worker reject mismatches without uploaded transport", async () => {
  for (const changed of [
    { expectedCommit: "c".repeat(40) },
    { expectedVersion: "v1.0.0" },
    { stagedVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa" },
    { approved: true },
  ]) {
    const f = fixture();
    await assert.rejects(
      loadReviewedReleaseVerifier(f.make(), { ...f.scope, ...changed }),
      closed,
    );
    assert.equal(f.calls.upload, 0);
  }
  for (const field of ["accountId", "workerName"]) {
    const f = fixture();
    f.anchor[field] = "different-target";
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  }
});

for (const field of [
  "sourceManifestSha256",
  "configSha256",
  "lockSha256",
  "toolchainSha256",
  "approvalSha256",
]) {
  test(`independent ${field} mismatch rejects without upload read`, async () => {
    const f = fixture();
    f.anchor[field] = "0".repeat(64);
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  });
}

for (const [index, change] of [
  (f) => {
    f.snapshot.sourceCommit = "c".repeat(40);
  },
  (f) => {
    f.snapshot.cleanCheckout = false;
  },
  (f) => {
    f.snapshot.files[0].bytes = Buffer.from("changed source bytes");
  },
  (f) => {
    f.snapshot.files = [];
  },
  (f) => {
    f.snapshot.files.push(f.snapshot.files[0]);
  },
  (f) => {
    f.snapshot.files[0].name = "../outside.ts";
  },
  (f) => {
    f.snapshot.configBytes = Buffer.from("changed config");
  },
  (f) => {
    f.snapshot.lockBytes = Buffer.from("changed lock");
  },
  (f) => {
    f.snapshot.toolchainBytes = Buffer.from("changed toolchain");
  },
].entries()) {
  const label = [
    "source commit",
    "dirty source",
    "source bytes",
    "missing source",
    "duplicate source",
    "unsafe source path",
    "configuration bytes",
    "lock bytes",
    "toolchain bytes",
  ][index];
  test(`actual ${label} drift fails before verifier mint/readback`, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  });
}

for (const [index, change] of [
  (run) => {
    run.exitCode = 1;
  },
  (run) => {
    run.signal = "SIGTERM";
  },
  (run) => {
    run.spawnError = "synthetic-private-failure";
  },
  (run) => {
    run.timedOut = true;
  },
  (run) => {
    run.finishedAt = 1002;
  },
  (run) => {
    run.command = ["npm run build"];
  },
].entries()) {
  const label = [
    "exit failure",
    "signal",
    "spawn error",
    "timeout",
    "elapsed bound",
    "wrong command",
  ][index];
  test(`actual child ${label} closes the loader`, async () => {
    const f = fixture();
    change(f.snapshot.buildRun);
    // Even independently consistent evidence must describe a successful child.
    f.evidence.buildEvidence.buildRun = structuredClone(f.snapshot.buildRun);
    f.evidence.approval.buildEvidenceSha256 = stagedEvidenceDigest(
      f.evidence.buildEvidence,
    );
    f.anchor.approvalSha256 = stagedEvidenceDigest(f.evidence.approval);
    await assert.rejects(f.load(), (error) => {
      assert.match(error.message, closed);
      assert.ok(!error.message.includes("private-failure"));
      return true;
    });
    assert.equal(f.calls.upload, 0);
  });
}

for (const [index, payload] of [
  null,
  Buffer.from("changed module"),
  { sha256: "a".repeat(64) },
].entries()) {
  const label = ["missing", "changed", "hash-only"][index];
  test(`${label} local module cannot replace actual approved bytes`, async () => {
    const f = fixture();
    f.ports.moduleReader.read = async () => payload;
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  });
}

for (const [index, change] of [
  (f) => {
    f.evidence.uploadReceipt.accepted = false;
  },
  (f) => {
    f.evidence.uploadReceipt.versionId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  },
].entries()) {
  test(`matching approval digests cannot authorize ${index === 0 ? "rejected" : "different-version"} upload receipt`, async () => {
    const f = fixture();
    change(f);
    f.evidence.approval.uploadReceiptSha256 = stagedEvidenceDigest(
      f.evidence.uploadReceipt,
    );
    f.anchor.approvalSha256 = stagedEvidenceDigest(f.evidence.approval);
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  });
}

for (const [index, mutation] of [
  { payload: Buffer.from("wrong uploaded bytes") },
  { missing: true },
  { extra: true },
  { duplicate: true },
  { type: "application/wasm" },
  { responseEntrypoint: "other.mjs" },
].entries()) {
  const label = [
    "changed bytes",
    "missing",
    "extra",
    "duplicate",
    "wrong type",
    "wrong entrypoint",
  ][index];
  test(`loader's first exact-version readback rejects ${label} via original complete-byte verifier`, async () => {
    const f = fixture();
    f.ports.uploadedVersionReader.read = async () => f.response(mutation);
    await assert.rejects(f.load(), closed);
  });
}

test("matching tag and JSON transport without real Response bytes cannot grant proof", async () => {
  const f = fixture();
  f.ports.uploadedVersionReader.read = async () => ({
    ok: true,
    tag: "1.0",
    sha256: f.evidence.approval.artifactManifestSha256,
  });
  await assert.rejects(f.load(), closed);
});

test("invalid headers or HTTP failure at a later read cancel the raw body before locking", async () => {
  for (const changed of [
    {
      headers: {
        "cf-entrypoint": "wrong.mjs",
        "content-type": "multipart/form-data; boundary=synthetic",
      },
    },
    {
      headers: {
        "cf-entrypoint": "worker.mjs",
        "content-type": "application/json",
      },
    },
    {
      status: 500,
      headers: {
        "cf-entrypoint": "worker.mjs",
        "content-type": "multipart/form-data; boundary=synthetic",
      },
    },
  ]) {
    const f = fixture();
    let reads = 0;
    let cancelled = false;
    f.ports.uploadedVersionReader.read = async () =>
      ++reads === 1
        ? f.response()
        : new Response(
            new ReadableStream({
              cancel() {
                cancelled = true;
              },
            }),
            changed,
          );
    const verifier = await f.load();
    await assert.rejects(f.verify(verifier), closed);
    assert.equal(cancelled, true);
    assert.equal(reads, 2);
  }
});

test("replacement port functions and mutable evidence cannot redirect a loaded verifier", async () => {
  const f = fixture();
  const loader = f.make();
  f.ports.uploadedVersionReader.read = async () => {
    throw new Error("replacement should never run");
  };
  const verifier = await f.load(loader);
  f.evidence.approval.sourceCommit = "c".repeat(40);
  f.evidence.artifactManifest.modules[0].sha256 = "0".repeat(64);
  await f.verify(verifier);
});

test("source changes between initial local read and first uploaded read are rejected", async () => {
  const f = fixture();
  const read = f.ports.buildInputReader.read;
  f.ports.buildInputReader.read = async (...args) => {
    if (f.calls.source === 1)
      f.snapshot.files[0].bytes = Buffer.from("concurrent source change");
    return read(...args);
  };
  await assert.rejects(f.load(), closed);
  assert.equal(f.calls.upload, 0);
});

test("a later source change rejects the original verifier before another uploaded read", async () => {
  const f = fixture();
  const verifier = await f.load();
  f.snapshot.files[0].bytes = Buffer.from("later source change");
  await assert.rejects(f.verify(verifier), closed);
  assert.equal(f.calls.upload, 1);
});

test("source changes while Response bytes arrive are rejected before proof exists", async () => {
  const f = fixture();
  f.ports.uploadedVersionReader.read = async () => {
    f.snapshot.configBytes = Buffer.from("concurrent config change");
    return f.response();
  };
  await assert.rejects(f.load(), closed);
});

test("source or approval changed during the final asynchronous module read cannot mint a verifier", async () => {
  for (const changed of [
    (f) => {
      f.snapshot.files[0].bytes = Buffer.from("last-await source change");
    },
    (f) => {
      f.snapshot.configBytes = Buffer.from("last-await config change");
    },
    (f) => {
      f.snapshot.lockBytes = Buffer.from("last-await lock change");
    },
    (f) => {
      f.snapshot.toolchainBytes = Buffer.from("last-await toolchain change");
    },
    (f) => {
      f.anchor.approvalSha256 = "0".repeat(64);
    },
  ]) {
    const f = fixture();
    const read = f.ports.moduleReader.read;
    f.ports.moduleReader.read = async (...args) => {
      const result = await read(...args);
      if (f.calls.modules === 3) changed(f);
      return result;
    };
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 1);
  }
});

test("source or approval changed in a subsequent final module await cannot mint an original verifier proof", async () => {
  for (const changed of [
    (f) => {
      f.snapshot.files[0].bytes = Buffer.from("later last-await source change");
    },
    (f) => {
      f.anchor.approvalSha256 = "0".repeat(64);
    },
  ]) {
    const f = fixture();
    const read = f.ports.moduleReader.read;
    f.ports.moduleReader.read = async (...args) => {
      const result = await read(...args);
      if (f.calls.modules === 5) changed(f);
      return result;
    };
    const verifier = await f.load();
    await assert.rejects(f.verify(verifier), closed);
    assert.equal(f.calls.upload, 2);
  }
});

test("first accepted readback cannot authorize changed bytes at the second version read", async () => {
  const f = fixture();
  let reads = 0;
  f.ports.uploadedVersionReader.read = async () =>
    f.response(
      ++reads === 1 ? {} : { payload: Buffer.from("second read changed") },
    );
  const verifier = await f.load();
  await assert.rejects(f.verify(verifier), closed);
  assert.equal(reads, 2);
});

test("missing/revoked independent root and expiry during asynchronous reads reject", async () => {
  const missing = fixture();
  missing.ports.approvalRoot.read = async () => null;
  await assert.rejects(missing.load(), closed);
  assert.equal(missing.calls.evidence, 0);
  const revoked = fixture();
  const verifier = await revoked.load();
  revoked.anchor.approvalSha256 = "0".repeat(64);
  await assert.rejects(revoked.verify(verifier), closed);
  const f = fixture();
  f.ports.uploadedVersionReader.read = async () => {
    f.setClock(f.anchor.expiresAt);
    return f.response();
  };
  await assert.rejects(f.load(), closed);
  const expired = fixture();
  expired.setClock(expired.anchor.expiresAt);
  await assert.rejects(expired.load(), closed);
  assert.equal(expired.calls.evidence, 0);
});

test("reader results exceeding local byte/count bounds reject before uploaded transport", async () => {
  for (const change of [
    (f) => {
      f.snapshot.configBytes = new Uint8Array(4 * 1024 * 1024 + 1);
    },
    (f) => {
      f.snapshot.files = Array(4097).fill(f.snapshot.files[0]);
    },
    (f) => {
      f.ports.moduleReader.read = async () =>
        new Uint8Array(f.bytes.length + 1);
    },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.load(), closed);
    assert.equal(f.calls.upload, 0);
  }
});

test("missing ports and unbounded transport deadline never construct a loader", () => {
  const f = fixture();
  for (const field of [
    "approvalRoot",
    "evidenceStore",
    "buildInputReader",
    "moduleReader",
    "uploadedVersionReader",
  ]) {
    assert.throws(
      () => createReviewedReleaseLoader({ ...f.ports, [field]: null }),
      closed,
    );
  }
  for (const value of [0, 30001, Infinity, NaN]) {
    assert.throws(
      () =>
        createReviewedReleaseLoader({ ...f.ports, transportTimeoutMs: value }),
      closed,
    );
  }
});

test("never responding trusted read is bounded and receives cancellation", async () => {
  const f = fixture();
  let aborted = false;
  f.ports.transportTimeoutMs = 10;
  f.ports.approvalRoot.read = async (_, { signal }) => {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    return new Promise(() => {});
  };
  await assert.rejects(f.load(), closed);
  assert.equal(aborted, true);
});

test("late root and module results after timeout do not start more read ports", async () => {
  for (const blocked of ["approvalRoot", "moduleReader"]) {
    const f = fixture();
    f.ports.transportTimeoutMs = 10;
    const read = f.ports[blocked].read;
    let finish;
    const release = new Promise((resolve) => {
      finish = resolve;
    });
    f.ports[blocked].read = async (...args) => {
      const result = await read(...args);
      await release;
      return result;
    };
    await assert.rejects(f.load(), closed);
    const stopped = structuredClone(f.calls);
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(f.calls, stopped);
    assert.equal(f.calls.upload, 0);
  }
});

test("a late later-version Response after timeout is cancelled before locking", async () => {
  const f = fixture();
  f.ports.transportTimeoutMs = 30;
  let reads = 0;
  let finish;
  let lateResponse;
  let cancelled = false;
  const release = new Promise((resolve) => {
    finish = resolve;
  });
  f.ports.uploadedVersionReader.read = async () => {
    if (++reads === 1) return f.response();
    await release;
    lateResponse = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      {
        headers: {
          "cf-entrypoint": "worker.mjs",
          "content-type": "multipart/form-data; boundary=synthetic",
        },
      },
    );
    return lateResponse;
  };
  const verifier = await f.load();
  await assert.rejects(f.verify(verifier), closed);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
  assert.equal(lateResponse.body.locked, false);
});

test("a Response body that never completes is aborted without logging its bytes", async () => {
  const f = fixture();
  let cancelled = false;
  f.ports.transportTimeoutMs = 15;
  f.ports.uploadedVersionReader.read = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode("synthetic-private-body"),
          );
        },
        cancel() {
          cancelled = true;
        },
      }),
      {
        headers: {
          "cf-entrypoint": "worker.mjs",
          "content-type": "multipart/form-data; boundary=synthetic",
        },
      },
    );
  await assert.rejects(f.load(), (error) => {
    assert.match(error.message, closed);
    assert.equal(error.cause, undefined);
    assert.ok(!error.message.includes("private-body"));
    return true;
  });
  // Both the outer loader and original verifier have bounded clocks; wait for
  // their abort event, rather than assuming promise rejection cancels a body.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});
