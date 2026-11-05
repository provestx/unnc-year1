// Actual local SQLite Durable Object RPC and R2; no mock service, old suites or production handles.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPhase13,
  nativeFixture,
  hash,
  id,
} from "./phase13-native-backup-guard-helper.mjs";

const built = await buildPhase13({ after });
const key = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
assert.equal(key.extractable, false);
const fixture = (t, options = {}) =>
  nativeFixture(t, built, { key, ...options });
const code =
  (expected, api = built.api) =>
  (error) => {
    assert.ok(error instanceof api.ProductionBackupError);
    assert.equal(error.code, expected);
    return true;
  };
const writes = (f) => ({
  seal: f.counters.seal,
  target: f.counters.targetPuts,
  journal: f.counters.journalPuts,
  artifact: f.counters.artifactPuts,
});
const findRecord = (records, key) =>
  records.find((row) => row.key === key)?.value;
const byPrefix = (records, prefix) =>
  records.filter((row) => row.key.startsWith(prefix)).map((row) => row.value);

test(
  "guarded D1 and R2 bindings retain a ticket even when a write error is caught",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const resources = f.resources.filter((r) =>
      ["source-originals", "source-clean", "source-database"].includes(r.role),
    );
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources,
      epoch: open,
    };
    const protectedBindings = f.api.createBackupGuardedBindings({
      guard: f.service,
      db: f.sourceDb(),
      originals: f.sourceBucket(),
      clean: f.targetBucket(),
    });
    assert.throws(
      () => protectedBindings.db.prepare("SELECT 1").first(),
      /guarded execution unavailable/,
    );
    await f.api.runBackupGuardedExecution(
      { guard: f.service, admission },
      async () => {
        assert.throws(
          () => protectedBindings.db.batch([f.sourceDb().prepare("SELECT 1")]),
          /statement scope unavailable/,
        );
        const statement = protectedBindings.db
          .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
          .bind(admission.requestId);
        await protectedBindings.db.batch([statement]);
        await protectedBindings.originals.put(
          "synthetic/" + admission.requestId,
          Uint8Array.of(1, 2, 3),
        );
      },
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const uncertain = { ...admission, requestId: id() };
    await assert.rejects(
      f.api.runBackupGuardedExecution(
        { guard: f.service, admission: uncertain },
        async () => {
          await protectedBindings.db
            .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
            .bind(uncertain.requestId)
            .run();
          try {
            await protectedBindings.db
              .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
              .bind(uncertain.requestId)
              .run();
          } catch {}
        },
      ),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${uncertain.requestId}`).state,
      "pending",
    );
  },
);

test(
  "an error response never confirms a potentially dispatched writer",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const pending = [],
      ctx = {
        waitUntil(promise) {
          pending.push(promise);
          promise.catch(() => {});
        },
      };
    const response = await f.api.runBackupGuardedRequest(
      { guard: f.service, admission },
      ctx,
      async () => new Response("unavailable", { status: 503 }),
    );
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "unavailable");
    await assert.rejects(pending[0]);
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "pending",
    );
  },
);

test(
  "fully guarded error responses release only after writes complete without an unconfirmed failure",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const resources = f.resources.filter((r) =>
      ["source-originals", "source-clean", "source-database"].includes(r.role),
    );
    const bindings = f.api.createBackupGuardedBindings({
      guard: f.service,
      db: f.sourceDb(),
      originals: f.sourceBucket(),
      clean: f.targetBucket(),
    });
    const run = async (fail) => {
      const admission = {
        writerId: f.config.writerIds[0],
        requestId: id(),
        resources,
        epoch: open,
      };
      const pending = [];
      const ctx = {
        waitUntil(promise) {
          pending.push(promise);
          promise.catch(() => {});
        },
      };
      const response = await f.api.runBackupGuardedRequest(
        { guard: f.service, admission, confirmedGuardedBindings: true },
        ctx,
        async () => {
          await bindings.db
            .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
            .bind(admission.requestId)
            .run();
          if (fail) {
            try {
              await bindings.db
                .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
                .bind(admission.requestId)
                .run();
            } catch {}
          }
          return new Response("error", { status: 400 });
        },
      );
      assert.equal(response.status, 400);
      await response.text();
      if (fail) await assert.rejects(pending[0]);
      else await pending[0];
      return findRecord(await f.inspect(), `writer:${admission.requestId}`)
        .state;
    };
    assert.equal(await run(false), "complete");
    assert.equal(await run(true), "pending");
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources,
      epoch: open,
    };
    const rawDb = f.sourceDb();
    const failedDb = new Proxy(rawDb, {
      get(target, key) {
        if (key === "batch") return async () => [{ success: false }];
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const failedBindings = f.api.createBackupGuardedBindings({
      guard: f.service,
      db: failedDb,
      originals: f.sourceBucket(),
      clean: f.targetBucket(),
    });
    await assert.rejects(
      f.api.runBackupGuardedExecution(
        { guard: f.service, admission },
        async () => {
          try {
            await failedBindings.db.batch([
              failedBindings.db.prepare("SELECT 1"),
            ]);
          } catch {}
        },
      ),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "pending",
    );
  },
);

test(
  "legacy raw bindings remain writable during a guard lease and separate resources isolate them",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const acquired = await f.rpc("acquire", {
      acquireId: id(),
      scope: f.scope,
      scopeHash: f.scopeHash,
    });
    assert.ok(acquired.leaseId);
    const key = `synthetic/legacy-${id()}`;
    const row = `legacy-${id()}`;
    await f.sourceBucket().put(key, Uint8Array.of(1, 2, 3));
    await f
      .sourceDb()
      .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
      .bind(row)
      .run();
    assert.ok(await f.sourceBucket().get(key));
    assert.equal(await f.targetBucket().get(key), null);
    assert.equal(
      (
        await f
          .sourceDb()
          .prepare("SELECT COUNT(*) AS n FROM synthetic_only WHERE id=?")
          .bind(row)
          .first()
      ).n,
      1,
    );
    assert.equal(
      (
        await f
          .targetDb()
          .prepare("SELECT COUNT(*) AS n FROM synthetic_only WHERE id=?")
          .bind(row)
          .first()
      ).n,
      0,
    );
    assert.equal((await f.rpc("readRelease", acquired.leaseId)).state, "held");
  },
);

test(
  "entrypoint ticket covers D1 and delayed R2 work throughout backup drain",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const running = f.rpc("syntheticEntrypointWriter", {
      admission,
      delayMs: 600,
      fail: false,
    });
    let observed = false;
    for (let i = 0; i < 50; i++) {
      if (
        findRecord(await f.inspect(), `writer:${admission.requestId}`)
          ?.state === "pending"
      ) {
        observed = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(observed, true);
    await f.setEpoch(f.epoch);
    const acquire = { acquireId: id(), scope: f.scope, scopeHash: f.scopeHash };
    await assert.rejects(f.rpc("acquire", acquire), code("CAPTURE_INCOMPLETE"));
    await assert.rejects(
      f.rpc("syntheticEntrypointWriter", {
        admission: { ...admission, requestId: id() },
        delayMs: 0,
        fail: false,
      }),
    );
    assert.equal(await running, "done");
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const lease = await f.rpc("acquire", acquire);
    assert.ok(lease.leaseId);
  },
);

test(
  "streamed request retains the real backup ticket until body and waitUntil complete",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const pending = [],
      ctx = {
        waitUntil(promise) {
          pending.push(promise);
        },
      };
    let finishBody, releaseBackground;
    const background = new Promise((resolve) => {
      releaseBackground = resolve;
    });
    const response = await f.api.runBackupGuardedRequest(
      { guard: f.service, admission },
      ctx,
      async (scoped) => {
        await f
          .sourceDb()
          .prepare("INSERT INTO synthetic_only(id) VALUES(?)")
          .bind(admission.requestId)
          .run();
        scoped.waitUntil(
          background.then(() =>
            f
              .sourceBucket()
              .put("synthetic/" + admission.requestId, Uint8Array.of(7)),
          ),
        );
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("ok"));
              finishBody = () => controller.close();
            },
          }),
        );
      },
    );
    assert.equal(response.status, 200);
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "pending",
    );
    await f.setEpoch(f.epoch);
    const acquire = { acquireId: id(), scope: f.scope, scopeHash: f.scopeHash };
    await assert.rejects(f.rpc("acquire", acquire), code("CAPTURE_INCOMPLETE"));
    finishBody();
    assert.equal(await response.text(), "ok");
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "pending",
    );
    releaseBackground();
    await Promise.all(pending);
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    assert.ok((await f.rpc("acquire", acquire)).leaseId);
  },
);

test(
  "nested large upload reuses the same real ticket without a second admission",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const session = {
      ownerId: id(),
      operationId: id(),
      attemptId: id(),
      byteLength: 3,
      originalSha256: hash(Uint8Array.of(1, 2, 3)),
    };
    assert.equal(
      (
        await f.rpc("syntheticGuardedDispatch", {
          admission,
          session,
          nested: true,
        })
      ).state,
      "starting",
    );
    const records = (await f.inspect()).filter((row) =>
      row.key.startsWith("writer:"),
    );
    assert.equal(records.length, 1);
    assert.equal(records[0].value.state, "complete");
  },
);

test(
  "cancelled guarded response leaves its actual writer ticket pending",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    await assert.rejects(
      f.api.runBackupGuardedRequest(
        { guard: f.service, admission },
        {
          waitUntil() {
            throw Error("synthetic registration failure");
          },
        },
        async () => {
          throw Error("must not dispatch");
        },
      ),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`),
      undefined,
    );
    const pending = [],
      ctx = {
        waitUntil(promise) {
          pending.push(promise);
          promise.catch(() => {});
        },
      };
    const response = await f.api.runBackupGuardedRequest(
      { guard: f.service, admission },
      ctx,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(Uint8Array.of(1));
            },
          }),
        ),
    );
    await response.body.cancel();
    await assert.rejects(pending[0]);
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "pending",
    );
    await f.setEpoch(f.epoch);
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
  },
);

test(
  "inherited upload gate cannot cross guard identity or resource scope",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const both = f.resources.filter((r) =>
      ["source-originals", "source-database"].includes(r.role),
    );
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: both,
      epoch: open,
    };
    await f.api.runBackupGuardedExecution(
      { guard: f.service, admission },
      async () => {
        assert.ok(f.api.currentBackupExecutionGate(f.service));
        assert.equal(f.api.currentBackupExecutionGate({ ...f.service }), null);
      },
    );
    await f.api.runBackupGuardedExecution(
      {
        guard: f.service,
        admission: {
          ...admission,
          requestId: id(),
          resources: both.filter((r) => r.role === "source-database"),
        },
      },
      async () => {
        assert.equal(f.api.currentBackupExecutionGate(f.service), null);
      },
    );
  },
);

test(
  "tracked no-write failure closes the durable ticket but dispatched failure remains pending",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    await assert.rejects(
      f.rpc("syntheticNoWriteFailure", { admission, dispatched: false }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const unknown = { ...admission, requestId: id() };
    await assert.rejects(
      f.rpc("syntheticNoWriteFailure", {
        admission: unknown,
        dispatched: true,
      }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${unknown.requestId}`).state,
      "pending",
    );
    await assert.rejects(
      f.rpc("syntheticNoWriteFailure", {
        admission: unknown,
        dispatched: true,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
  },
);

test(
  "native writer tickets cover actual R2 multipart and keep interrupted writes pending",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const session = {
      ownerId: id(),
      operationId: id(),
      attemptId: id(),
      byteLength: 3,
      originalSha256: hash(Uint8Array.of(1, 2, 3)),
    };
    assert.equal(
      await f.rpc("syntheticMultipartWriter", {
        admission,
        session,
        interrupt: false,
      }),
      "verified",
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const uncertain = { ...admission, requestId: id() };
    await assert.rejects(
      f.rpc("syntheticMultipartWriter", {
        admission: uncertain,
        session: { ...session, attemptId: id() },
        interrupt: true,
      }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${uncertain.requestId}`).state,
      "pending",
    );
    await assert.rejects(
      f.rpc("syntheticMultipartWriter", {
        admission: uncertain,
        session,
        interrupt: false,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      (
        await f
          .sourceDb()
          .prepare("SELECT count(*) AS n FROM synthetic_only WHERE id=?")
          .bind(uncertain.requestId)
          .first()
      ).n,
      1,
    );
    await f.setEpoch(f.epoch);
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
  },
);

test(
  "guarded large-upload dispatch holds a durable ticket across D1 and R2",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: f.resources.filter((r) =>
        ["source-originals", "source-database"].includes(r.role),
      ),
      epoch: open,
    };
    const session = {
      ownerId: id(),
      operationId: id(),
      attemptId: id(),
      byteLength: 3,
      originalSha256: hash(Uint8Array.of(1, 2, 3)),
    };
    const rejected = { ...admission, requestId: id() };
    await assert.rejects(
      f.rpc("syntheticGuardedDispatch", {
        admission: rejected,
        session,
        failFactory: true,
      }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${rejected.requestId}`),
      undefined,
    );
    assert.equal(
      (
        await f.rpc("syntheticGuardedDispatch", {
          admission,
          session,
          interrupt: false,
        })
      ).state,
      "starting",
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const interrupted = { ...admission, requestId: id() };
    await assert.rejects(
      f.rpc("syntheticGuardedDispatch", {
        admission: interrupted,
        session: { ...session, attemptId: id() },
        interrupt: true,
      }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${interrupted.requestId}`).state,
      "pending",
    );
    await assert.rejects(
      f.rpc("syntheticGuardedDispatch", {
        admission: interrupted,
        session,
        interrupt: false,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    const missing = {
      ...admission,
      requestId: id(),
      resources: admission.resources.filter(
        (r) => r.role !== "source-database",
      ),
    };
    await assert.rejects(
      f.rpc("syntheticGuardedDispatch", {
        admission: missing,
        session,
        interrupt: false,
      }),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${missing.requestId}`),
      undefined,
    );
  },
);

async function assertArchive(f, instance, result) {
  assert.deepEqual(result.manifest.entries, f.entries);
  assert.equal(result.manifest.revision, f.sourceVersion);
  assert.equal(result.artifactRef, f.artifactRef);
  for (const entry of f.objects) {
    const source = await f.sourceBucket().get(entry.key),
      target = await f.targetBucket().get("assets/" + entry.key);
    assert.ok(source);
    assert.ok(target);
    const sourceBytes = new Uint8Array(await source.arrayBuffer()),
      targetBytes = new Uint8Array(await target.arrayBuffer());
    assert.deepEqual(sourceBytes, entry.bytes);
    assert.deepEqual(targetBytes, entry.bytes);
    assert.equal(hash(sourceBytes), hash(targetBytes));
  }
  const journal = await instance.persistence.read(f.operationId),
    owner = await instance.persistence.readArtifactOwner(f.artifactRef),
    artifact = await instance.repository.read(f.artifactRef);
  assert.equal(f.decode(journal).phase, "complete");
  assert.equal(f.decode(owner).phase, "complete");
  assert.equal(f.decode(owner).scopeHash, f.scopeHash);
  assert.equal(f.decode(owner).operationId, f.operationId);
  assert.deepEqual(f.decode(journal).artifact, artifact.metadata);
  assert.equal(hash(artifact.ciphertext), artifact.metadata.ciphertextSha256);
  const scope = await built.api.legacyAssetArtifactScope({
    snapshotSha256: f.request.snapshotSha256,
    manifest: result.manifest,
    sourceVersion: f.sourceVersion,
    targetVersion: f.targetVersion,
    epoch: f.epoch,
    repositoryResourceId: f.scope.repository.resourceId,
    artifactRef: f.artifactRef,
    sourceNamespace: f.namespaces.source,
    targetNamespace: f.namespaces.target,
    repositoryNamespace: f.namespaces.repository,
  });
  const encryption = built.api.createWebCryptoBackupSealer({
    key: key,
    limits: {
      maxPlaintextBytes: 32768,
      maxCiphertextBytes: 65536,
      maxAadBytes: 16384,
    },
  });
  const plaintext = await encryption.open(artifact.ciphertext, f.encode(scope));
  assert.equal(hash(plaintext), artifact.metadata.plaintextSha256);
  const graph = f.decode(plaintext);
  assert.equal(graph.format, "unnc-legacy-assets-protected-v1");
  assert.deepEqual(graph.manifest, result.manifest);
  assert.deepEqual(
    graph.objects,
    f.objects.map((entry) => ({ key: entry.key, bytes: [...entry.bytes] })),
  );
  return { journal, owner, artifact };
}

test(
  "actual producer completes fixed journal/artifact/target writes under the real SQLite Durable Object guard",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      instance = f.createProducer(),
      result = await f.capture(instance);
    await assertArchive(f, instance, result);
    const records = await f.inspect(),
      leases = byPrefix(records, "lease:"),
      mutations = byPrefix(records, "mutation:");
    assert.equal(leases.length, 1);
    assert.equal(leases[0].state, "released");
    assert.equal(leases[0].sequence, 8);
    assert.deepEqual(leases[0].scope.resources, f.config.resources);
    assert.equal(mutations.length, 8);
    assert.equal(
      mutations.every(
        (mutation) =>
          mutation.state === "terminal" &&
          mutation.receipt.outcome === "applied" &&
          mutation.effect.kind === "r2",
      ),
      true,
    );
    assert.equal(byPrefix(records, "pending:").length, 0);
    assert.equal(findRecord(records, "group").mode, "open");
    assert.equal(f.counters.seal, 1);
    assert.equal(f.counters.artifactPuts, 1);
    assert.equal(f.counters.targetPuts, f.objects.length);
    assert.equal(f.counters.journalPuts, 5);
  },
);

test(
  "cold restart retains released lookup and reopens complete ciphertext without any physical rewrite or lease resurrection",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      initial = f.createProducer(),
      result = await f.capture(initial),
      persisted = await assertArchive(f, initial, result);
    const prior = byPrefix(await f.inspect(), "lease:")[0],
      before = writes(f);
    await f.restart();
    const release = await f.rpc("readRelease", prior.leaseId);
    assert.equal(release.state, "released");
    assert.equal(release.sequence, prior.sequence);
    await assert.rejects(
      f.rpc("readAcquisition", {
        acquireId: prior.acquireId,
        scopeHash: f.scopeHash,
      }),
      code("GATE_REVOKED"),
    );
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: prior.acquireId,
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      code("GATE_REVOKED"),
    );
    const reopened = f.createProducer();
    assert.deepEqual(await f.capture(reopened), result);
    assert.deepEqual(await assertArchive(f, reopened, result), persisted);
    assert.deepEqual(writes(f), before);
    const records = await f.inspect();
    assert.equal(byPrefix(records, "lease:").length, 2);
    assert.equal(
      byPrefix(records, "lease:").every((lease) => lease.state === "released"),
      true,
    );
    assert.equal(byPrefix(records, "mutation:").length, 8);
    assert.equal(
      findRecord(records, `lease:${prior.leaseId}`).sequence,
      prior.sequence,
    );
  },
);

test(
  "lost final RPC receipt is read independently from durable state and never repeats a target or artifact write",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    f.flags.lostFinalReceipt = true;
    const instance = f.createProducer(),
      result = await f.capture(instance);
    await assertArchive(f, instance, result);
    assert.equal(f.counters.lostFinalReceipts, 1);
    assert.ok(f.counters.receipts >= 1);
    assert.ok(f.counters.reconciles >= 1);
    assert.equal(f.counters.artifactPuts, 1);
    assert.equal(f.counters.targetPuts, f.objects.length);
    const mutations = byPrefix(await f.inspect(), "mutation:");
    assert.equal(
      mutations.filter(
        (mutation) => mutation.write.writeId === "owner:complete",
      ).length,
      1,
    );
    assert.equal(
      mutations.every((mutation) => mutation.state === "terminal"),
      true,
    );
  },
);

test(
  "completed target corruption is rejected without resealing, repairing, or changing complete journals",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      instance = f.createProducer(),
      result = await f.capture(instance),
      persisted = await assertArchive(f, instance, result);
    const bad = f.encode("synthetic corrupted completed target"),
      targetKey = "assets/" + f.objects[0].key;
    await f.targetBucket().put(targetKey, bad, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
    const before = writes(f),
      reopened = f.createProducer();
    await assert.rejects(f.capture(reopened), code("TARGET_NOT_EMPTY"));
    assert.deepEqual(writes(f), before);
    assert.deepEqual(
      await reopened.persistence.read(f.operationId),
      persisted.journal,
    );
    assert.deepEqual(
      await reopened.persistence.readArtifactOwner(f.artifactRef),
      persisted.owner,
    );
    assert.deepEqual(
      await reopened.repository.read(f.artifactRef),
      persisted.artifact,
    );
    assert.deepEqual(
      new Uint8Array(
        await (await f.targetBucket().get(targetKey)).arrayBuffer(),
      ),
      bad,
    );
    assert.equal(byPrefix(await f.inspect(), "pending:").length, 0);
  },
);

test(
  "actual corrupt in-flight target stays pending across restart and blocks release or a second producer",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    f.flags.corruptTarget = true;
    const instance = f.createProducer();
    await assert.rejects(f.capture(instance), code("CAPTURE_INCOMPLETE"));
    const records = await f.inspect(),
      lease = byPrefix(records, "lease:")[0],
      pending = byPrefix(records, "mutation:").find(
        (mutation) => mutation.state === "pending",
      );
    assert.equal(lease.state, "held");
    assert.equal(findRecord(records, "group").mode, "held");
    assert.ok(pending.write.writeId.startsWith("target:"));
    assert.equal(pending.effect.kind, "r2");
    assert.equal(pending.receipt, null);
    assert.equal(
      f.decode(await instance.persistence.read(f.operationId)).phase,
      "artifact_persisted",
    );
    const before = writes(f),
      bad = new Uint8Array(
        await (
          await f.targetBucket().get(pending.effect.value.key)
        ).arrayBuffer(),
      );
    await assert.rejects(
      f.rpc("release", lease.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("reconcileMutation", {
        leaseId: lease.leaseId,
        mutationId: pending.mutationId,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      await f.rpc("readMutation", {
        leaseId: lease.leaseId,
        write: pending.write,
      }),
      null,
    );
    await f.restart();
    assert.equal((await f.rpc("readRelease", lease.leaseId)).state, "held");
    assert.deepEqual(
      await f.rpc("readMutationStatus", {
        leaseId: lease.leaseId,
        mutationId: pending.mutationId,
      }),
      { state: "pending", receipt: null, effectKind: "r2" },
    );
    await assert.rejects(
      f.capture(f.createProducer()),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("release", lease.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(writes(f), before);
    assert.deepEqual(
      new Uint8Array(
        await (
          await f.targetBucket().get(pending.effect.value.key)
        ).arrayBuffer(),
      ),
      bad,
    );
  },
);

test(
  "undispatched R2 effect stays pending until exact actual storage verification and concurrent commits persist one receipt",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      acquired = await f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      });
    const source = f.entries[0],
      key = "assets/" + source.key,
      request = { ...source, key };
    const write = {
      writeId: `target:${hash(new TextEncoder().encode(key))}`,
      resourceId: f.scope.target.resourceId,
      namespace: f.namespaces.target,
      requestHash: hash(f.encode(request)),
      condition: "create-only",
    };
    const begun = await f.rpc("beginMutation", {
      leaseId: acquired.leaseId,
      write,
      expectedSequence: 0,
    });
    const effect = {
      format: "unnc-native-r2-effect-v1",
      resourceId: write.resourceId,
      namespace: write.namespace,
      key,
      condition: "create-only",
      previousSha256: null,
      before: null,
      request,
      after: {
        sha256: source.sha256,
        bytes: source.bytes,
        metadataSha256: hash(
          f.encode({
            customMetadata: {},
            httpMetadata: { cacheControl: "private, no-store" },
          }),
        ),
      },
    };
    await f.rpc("registerEffect", {
      leaseId: acquired.leaseId,
      mutationId: begun.mutationId,
      effect,
      effectSha256: hash(f.encode(effect)),
    });
    assert.equal(await f.targetBucket().head(key), null);
    await assert.rejects(
      f.rpc("commitMutation", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      await f.rpc("readMutation", { leaseId: acquired.leaseId, write }),
      null,
    );
    await assert.rejects(
      f.rpc("release", acquired.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    await f.restart();
    assert.deepEqual(
      await f.rpc("readMutationStatus", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      { state: "pending", receipt: null, effectKind: "r2" },
    );
    await assert.rejects(
      f.rpc("reconcileMutation", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal((await f.rpc("readRelease", acquired.leaseId)).state, "held");
    assert.equal(await f.targetBucket().head(key), null);
    // Explicitly finish the already registered synthetic physical operation.
    // Neither expiry nor a client "applied" flag supplies this independent proof.
    const bytes = new Uint8Array(
      await (await f.sourceBucket().get(source.key)).arrayBuffer(),
    );
    await f.targetBucket().put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { cacheControl: "private, no-store" },
    });
    const argument = {
      leaseId: acquired.leaseId,
      mutationId: begun.mutationId,
    };
    const [first, second] = await Promise.all([
      f.rpc("commitMutation", argument),
      f.rpc("commitMutation", argument),
    ]);
    assert.deepEqual(first, second);
    assert.equal(first.receipt.outcome, "applied");
    assert.equal(first.receipt.beforeSequence, 0);
    assert.equal(first.receipt.afterSequence, 1);
    assert.equal((await f.rpc("readRelease", acquired.leaseId)).sequence, 1);
    assert.deepEqual(
      await f.rpc("readMutation", { leaseId: acquired.leaseId, write }),
      first.receipt,
    );
    await f.rpc("release", acquired.leaseId);
  },
);

test(
  "unsupported source/target D1 mutation is rejected before dispatch and real RPC normalizes its security error",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      acquireId = id(),
      acquired = await f.rpc("acquire", {
        acquireId,
        scope: f.scope,
        scopeHash: f.scopeHash,
      });
    let dispatches = 0;
    for (const role of ["source-database", "target-database"]) {
      const resource = f.resources.find((entry) => entry.role === role),
        requestHash = hash(f.encode([role, "synthetic unverified D1"]));
      await assert.rejects(
        (async () => {
          await f.rpc("beginMutation", {
            leaseId: acquired.leaseId,
            expectedSequence: 0,
            write: {
              writeId: `restore-database:${requestHash}`,
              resourceId: resource.resourceId,
              namespace: null,
              condition: "create-only",
              requestHash,
            },
          });
          dispatches++;
        })(),
        code("INVALID_PORT"),
      );
    }
    assert.equal(dispatches, 0);
    assert.ok(
      f.counters.normalizedErrors >= 2,
      "real guard DTO client must reconstruct ProductionBackupError inside the Worker",
    );
    const raw = await f.rpc("rawRpc", {
      method: "set",
      argument: { key: "group", value: { mode: "open" } },
    });
    assert.equal(raw.ok, false);
    assert.equal(raw.error.format, "unnc-backup-guard-error-v1");
    assert.equal(byPrefix(await f.inspect(), "mutation:").length, 0);
    await f.rpc("release", acquired.leaseId);
    assert.equal(
      (await f.rpc("readRelease", acquired.leaseId)).state,
      "released",
    );
  },
);

test(
  "ordinary writer tickets drain before the same acquisition resumes, and draining denies new writers",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open" },
      resource = f.resources.find((entry) => entry.role === "target-originals");
    await f.setEpoch(open);
    const ticket = await f.rpc("admitWriter", {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: [resource],
      epoch: open,
    });
    let duplicateDispatches = 0;
    await assert.rejects(
      (async () => {
        await f.rpc("admitWriter", {
          writerId: ticket.writerId,
          requestId: ticket.requestId,
          resources: [resource],
          epoch: open,
        });
        duplicateDispatches++;
      })(),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(duplicateDispatches, 0);
    const acquireId = id(),
      acquire = { acquireId, scope: f.scope, scopeHash: f.scopeHash };
    await f.setEpoch(f.epoch);
    await assert.rejects(f.rpc("acquire", acquire), code("CAPTURE_INCOMPLETE"));
    assert.equal(findRecord(await f.inspect(), "group").mode, "draining");
    await f.setEpoch(open);
    await assert.rejects(
      f.rpc("admitWriter", {
        writerId: f.config.writerIds[0],
        requestId: id(),
        resources: [resource],
        epoch: open,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    await f.rpc("checkWriter", ticket);
    const bytes = f.encode("synthetic already-admitted ordinary write");
    await f.targetBucket().put("original/writer.bin", bytes, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
    assert.deepEqual(
      new Uint8Array(
        await (await f.targetBucket().get("original/writer.bin")).arrayBuffer(),
      ),
      bytes,
    );
    await f.rpc("finishWriter", ticket);
    await assert.rejects(f.rpc("checkWriter", ticket), code("GATE_REVOKED"));
    await f.setEpoch(f.epoch);
    const held = await f.rpc("acquire", acquire);
    assert.equal(held.acquireId, acquireId);
    assert.equal(findRecord(await f.inspect(), "group").generation, 1);
    await f.rpc("release", held.leaseId);
    assert.equal((await f.rpc("readRelease", held.leaseId)).state, "released");
  },
);

test(
  "unknown writer completion survives cold restart, has no TTL, and fixed server role/namespace scope cannot be replaced by a caller",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open" },
      resource = f.resources.find((entry) => entry.role === "target-assets");
    await f.setEpoch(open);
    const ticket = await f.rpc("admitWriter", {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: [resource],
      epoch: open,
    });
    await f.restart();
    await f.rpc("checkWriter", ticket);
    const writer = findRecord(await f.inspect(), `writer:${ticket.requestId}`);
    assert.equal(writer.state, "pending");
    assert.equal(Object.hasOwn(writer, "expiresAt"), false);
    await f.setEpoch(f.epoch);
    const acquireId = id();
    await assert.rejects(
      f.rpc("acquire", { acquireId, scope: f.scope, scopeHash: f.scopeHash }),
      code("CAPTURE_INCOMPLETE"),
    );
    await f.restart();
    await assert.rejects(
      f.rpc("acquire", { acquireId, scope: f.scope, scopeHash: f.scopeHash }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${ticket.requestId}`).state,
      "pending",
    );
    const foreign = {
      ...f.scope,
      resources: f.scope.resources.map((entry) =>
        entry.role === "target-assets"
          ? { ...entry, namespace: { ...entry.namespace, prefix: "other/" } }
          : entry,
      ),
    };
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: foreign,
        scopeHash: hash(f.encode(foreign)),
      }),
      code("ARTIFACT_MISMATCH"),
    );
    const role = {
      ...f.scope,
      resources: f.scope.resources.filter(
        (entry) => entry.role !== "source-database",
      ),
    };
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: role,
        scopeHash: hash(f.encode(role)),
      }),
      code("ARTIFACT_MISMATCH"),
    );
    const alias = {
      ...f.scope,
      source: { ...f.scope.source, resourceId: f.scope.target.resourceId },
    };
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: alias,
        scopeHash: hash(f.encode(alias)),
      }),
      code("ARTIFACT_MISMATCH"),
    );
    assert.equal(byPrefix(await f.inspect(), "lease:").length, 0);
    assert.equal(findRecord(await f.inspect(), "group").mode, "draining");
  },
);

function heldD1Gate(f, leaseId) {
  return {
    async run(work) {
      await f.rpc("readFence", leaseId);
      const value = await work();
      await f.rpc("readFence", leaseId);
      return value;
    },
  };
}
async function beginD1(f) {
  const acquired = await f.rpc("acquire", {
    acquireId: id(),
    scope: f.scope,
    scopeHash: f.scopeHash,
  });
  const target = f.resources.find(
    (resource) => resource.role === "target-database",
  );
  const write = {
    writeId: `restore-database:${f.sourceWireHash}`,
    resourceId: target.resourceId,
    namespace: null,
    condition: "create-only",
    requestHash: f.sourceWireHash,
  };
  const begun = await f.rpc("beginMutation", {
    leaseId: acquired.leaseId,
    write,
    expectedSequence: 0,
  });
  const prepared = await f.rpc("prepareD1Restore", {
    leaseId: acquired.leaseId,
    mutationId: begun.mutationId,
  });
  assert.equal(prepared.intentSha256, hash(f.encode(prepared.intent)));
  assert.equal(prepared.intent.scopeHash, f.scopeHash);
  assert.equal(prepared.intent.snapshotSha256, f.request.snapshotSha256);
  assert.equal(prepared.intent.requestHash, f.sourceWireHash);
  const persisted = findRecord(
    await f.inspect(),
    `mutation:${begun.mutationId}`,
  );
  assert.equal(persisted.state, "pending");
  assert.equal(persisted.effect.kind, "d1");
  assert.deepEqual(persisted.effect.value, prepared.intent);
  assert.equal(persisted.receipt, null);
  assert.equal(
    (await f.createD1Port("target").capture()).tables.length,
    0,
    "durable intent must precede the actual target restore",
  );
  return {
    acquired,
    write,
    begun,
    prepared,
    gate: heldD1Gate(f, acquired.leaseId),
  };
}
function wireImage(image) {
  return {
    ...image,
    schemaBytes: [...image.schemaBytes],
    tables: image.tables.map((table) => ({
      ...table,
      rowsBytes: [...table.rowsBytes],
    })),
  };
}

test(
  "server-configured control namespace overlapping actual captured source is rejected before any physical write",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t, {
      config(c) {
        const overlap = {
          prefix: "original/journals/",
          evidenceRef: "synthetic:invalid-overlap",
        };
        c.r2.find((b) => b.role === "operation-store").namespace = overlap;
        c.resources.find((r) => r.role === "operation-store").namespace =
          overlap;
      },
    });
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      code("RESOURCE_ALIAS"),
    );
    assert.equal(f.counters.targetPuts, 0);
    assert.equal(f.counters.journalPuts, 0);
    assert.equal(f.counters.artifactPuts, 0);
    assert.equal(
      (await f.sourceBucket().list({ prefix: "original/journals/" })).objects
        .length,
      0,
    );
  },
);

test(
  "D1 joint: actual DO persists restore intent before actual D1 adapter restores rows/BLOB/FK and native commit verifies the cold image",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { enableD1: true }),
      { acquired, write, begun, prepared, gate } = await beginD1(f);
    assert.equal(f.sourceImage.foreignKeyViolations, 0);
    assert.equal(f.sourceImage.tables.length, 3);
    assert.deepEqual(f.sourceImage.objectReferences, [
      {
        store: "originals",
        key: f.entries[0].key,
        sha256: f.entries[0].sha256,
      },
    ]);
    assert.deepEqual(f.sourceImage.jobReferences, ["synthetic-job"]);
    let restoreDispatches = 0;
    restoreDispatches++;
    await f.createD1Port("target").restore(f.sourceImage, gate);
    assert.equal(restoreDispatches, 1);
    const targetImage = await f.createD1Port("target").capture(gate);
    assert.deepEqual(wireImage(targetImage), wireImage(f.sourceImage));
    const blob = await f
      .targetDb()
      .prepare("SELECT hex(payload) AS blob FROM synthetic_parent WHERE id=1")
      .first();
    assert.equal(blob.blob, "00FF8009");
    assert.equal(
      (await f.targetDb().prepare("PRAGMA foreign_key_check").all()).results
        .length,
      0,
    );
    const committed = await f.rpc("commitMutation", {
      leaseId: acquired.leaseId,
      mutationId: begun.mutationId,
    });
    assert.equal(committed.receipt.outcome, "applied");
    assert.equal(committed.receipt.beforeSequence, 0);
    assert.equal(committed.receipt.afterSequence, 1);
    assert.deepEqual(
      await f.rpc("readMutation", { leaseId: acquired.leaseId, write }),
      committed.receipt,
    );
    await f.restart();
    assert.deepEqual(
      wireImage(await f.createD1Port("target").capture()),
      wireImage(f.sourceImage),
    );
    const persisted = findRecord(
      await f.inspect(),
      `mutation:${begun.mutationId}`,
    );
    assert.equal(persisted.state, "terminal");
    assert.deepEqual(persisted.effect.value, prepared.intent);
    assert.deepEqual(persisted.receipt, committed.receipt);
    assert.deepEqual(
      await f.rpc("readMutation", { leaseId: acquired.leaseId, write }),
      committed.receipt,
    );
    await f.rpc("release", acquired.leaseId);
    assert.equal(
      (await f.rpc("readRelease", acquired.leaseId)).state,
      "released",
    );
  },
);

test(
  "ordinary writer helper performs real D1 dispatch and drains detached work without reopening a pending ticket",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t),
      open = { ...f.epoch, state: "open", manifestHash: null };
    await f.setEpoch(open);
    const resource = f.resources.find((r) => r.role === "source-database");
    const admission = {
      writerId: f.config.writerIds[0],
      requestId: id(),
      resources: [resource],
      epoch: open,
    };
    assert.equal(
      await f.rpc("syntheticWriterFlow", {
        admission,
        label: "awaited",
        detached: false,
      }),
      "applied",
    );
    assert.equal(
      (
        await f
          .sourceDb()
          .prepare(
            "SELECT COUNT(*) AS n FROM synthetic_only WHERE id='awaited'",
          )
          .first()
      ).n,
      1,
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${admission.requestId}`).state,
      "complete",
    );
    const unknown = { ...admission, requestId: id() };
    await assert.rejects(
      f.rpc("syntheticWriterFlow", {
        admission: unknown,
        label: "detached",
        detached: true,
      }),
      code("GATE_REVOKED"),
    );
    assert.equal(
      (
        await f
          .sourceDb()
          .prepare(
            "SELECT COUNT(*) AS n FROM synthetic_only WHERE id='detached'",
          )
          .first()
      ).n,
      0,
    );
    assert.equal(
      findRecord(await f.inspect(), `writer:${unknown.requestId}`).state,
      "pending",
    );
    await assert.rejects(
      f.rpc("syntheticWriterFlow", {
        admission: unknown,
        label: "replay",
        detached: false,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      (
        await f
          .sourceDb()
          .prepare("SELECT COUNT(*) AS n FROM synthetic_only WHERE id='replay'")
          .first()
      ).n,
      0,
    );
    await f.setEpoch(f.epoch);
    await assert.rejects(
      f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
  },
);

test(
  "D1 joint: actual partial adapter DDL/rows failure stays pending, refuses repeat preparation and never repairs or releases",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { enableD1: true }),
      { acquired, write, begun, gate } = await beginD1(f);
    let physicalBatches = 0,
      restoreDispatches = 0;
    const target = f.targetDb(),
      partialDb = {
        prepare: target.prepare.bind(target),
        async batch(statements) {
          physicalBatches++;
          // Execute a real prefix of the adapter's batch, then lose the remaining IO.
          await target.batch(statements.slice(0, 2));
          throw Error("Synthetic actual partial D1 row batch failed");
        },
      };
    restoreDispatches++;
    await assert.rejects(
      f.createD1Port("target", partialDb).restore(f.sourceImage, gate),
      /actual partial D1 row batch failed/,
    );
    assert.equal(restoreDispatches, 1);
    assert.equal(physicalBatches, 1);
    const partial = await f.createD1Port("target").capture();
    assert.equal(
      partial.tables.length,
      3,
      "actual DDL preceding the failed row batch persists",
    );
    assert.equal(
      partial.tables.reduce((sum, table) => sum + table.rowCount, 0),
      1,
      "actual subset of rows persists",
    );
    assert.notDeepEqual(wireImage(partial), wireImage(f.sourceImage));
    await assert.rejects(
      (async () => {
        await f.rpc("prepareD1Restore", {
          leaseId: acquired.leaseId,
          mutationId: begun.mutationId,
        });
        restoreDispatches++;
      })(),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("commitMutation", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.equal(
      await f.rpc("readMutation", { leaseId: acquired.leaseId, write }),
      null,
    );
    await assert.rejects(
      f.rpc("release", acquired.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    await f.restart();
    await assert.rejects(
      f.rpc("reconcileMutation", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(
      wireImage(await f.createD1Port("target").capture()),
      wireImage(partial),
    );
    assert.deepEqual(
      await f.rpc("readMutationStatus", {
        leaseId: acquired.leaseId,
        mutationId: begun.mutationId,
      }),
      { state: "pending", receipt: null, effectKind: "d1" },
    );
    assert.equal((await f.rpc("readRelease", acquired.leaseId)).state, "held");
    assert.equal(restoreDispatches, 1);
    assert.equal(physicalBatches, 1);
  },
);
