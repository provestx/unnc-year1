// Disposable real SQLite Durable Object/R2; no production installation or credentials.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPhase13,
  nativeFixture,
  hash,
  id,
} from "./phase13-native-backup-guard-helper.mjs";
const built = await buildPhase13({ after });
const api = built.api;
const protocol = api.productionBackupAggregateGuardProtocol;
const key = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
const limits = {
  maxObjects: 16,
  maxObjectBytes: 65536,
  maxTotalBytes: 131072,
  maxPages: 16,
  pageSize: 4,
};
const reject = (p, code) => assert.rejects(p, (e) => e.code === code);
async function fixture(t, options = {}) {
  const f = await nativeFixture(t, built, {
    key,
    config(c) {
      c.resources.push(
        {
          role: "aggregate-store",
          resourceId: c.source.resourceId,
          namespace: {
            prefix: "aggregate/",
            evidenceRef: "synthetic:aggregate",
          },
        },
        {
          role: "main-protected-repository",
          resourceId: c.source.resourceId,
          namespace: { prefix: "main-backups/", evidenceRef: "synthetic:main" },
        },
      );
      c.resources.sort((a, b) => a.role.localeCompare(b.role));
      c.r2.push(
        ...c.resources
          .filter((r) =>
            [
              "aggregate-store",
              "main-protected-repository",
              "target-originals",
              "target-clean",
            ].includes(r.role),
          )
          .map((r) => ({
            ...r,
            bucket: r.role.startsWith("target-") ? "TARGET" : "SOURCE",
            ...(r.role === "main-protected-repository"
              ? {
                  artifactRef: `main-backups/${c.artifactRef.split("/").at(-1)}`,
                }
              : {}),
          })),
      );
      c.aggregate = {
        protocol,
        sourceStorage: c.resources
          .filter((r) => ["source-originals", "source-clean"].includes(r.role))
          .map((r) => ({
            role: r.role,
            port: {
              bucket: "SOURCE",
              resourceId: r.resourceId,
              prefix: r.namespace.prefix,
              scope: "prefix",
              evidenceRef: r.namespace.evidenceRef,
              limits,
            },
          })),
      };
      options.config?.(c);
    },
  });
  const metadata = {
    http: {
      cacheControl: "private, no-store",
      contentType: "application/octet-stream",
      cacheExpiry: "2020-01-01T00:00:00.000Z",
    },
    custom: { fixture: "synthetic-provider-test" },
  };
  for (const entry of f.objects)
    await f.sourceBucket().put(entry.key, entry.bytes, {
      httpMetadata: {
        ...metadata.http,
        cacheExpiry: new Date(metadata.http.cacheExpiry),
      },
      customMetadata: metadata.custom,
    });
  const cleanBytes = f.encode("synthetic clean source");
  await f.sourceBucket().put("clean/one.txt", cleanBytes, {
    httpMetadata: { cacheControl: "private, no-store" },
    customMetadata: {},
  });
  const adapter = api.createGuardedLegacyAssetsConsistencyAdapter({
    service: f.service,
    resourceId: f.config.resourceId,
    maxEvidenceBytes: 8192,
    maxEffectBytes: 16384,
    protocol,
  });
  const binding = (role) => f.config.r2.find((r) => r.role === role);
  const store = api.createR2ProductionBackupAggregateStore({
    bucket: f.sourceBucket(),
    resourceId: binding("aggregate-store").resourceId,
    prefix: binding("aggregate-store").namespace.prefix,
    evidenceRef: binding("aggregate-store").namespace.evidenceRef,
    maxRecordBytes: 16384,
    writes: adapter.writes,
  });
  const storage = (role) =>
    api.createGuardedR2ProductionBackupStoragePort({
      bucket: f.targetBucket(),
      resourceId: binding(role).resourceId,
      prefix: binding(role).namespace.prefix,
      evidenceRef: binding(role).namespace.evidenceRef,
      scope: "prefix",
      limits,
      writes: adapter.writes,
    });
  const main = binding("main-protected-repository");
  const repository = api.createFixedR2LegacyArtifactRepository({
    bucket: f.sourceBucket(),
    resourceId: main.resourceId,
    prefix: main.namespace.prefix,
    evidenceRef: main.namespace.evidenceRef,
    artifactRef: main.artifactRef,
    requestField: "ref",
    limits: { maxArtifactBytes: 65536, maxPlaintextBytes: 32768 },
    writes: adapter.writes,
  });
  const ciphertext = f.encode("synthetic protected bytes"),
    artifact = {
      format: "unnc-protected-backup-v1",
      ciphertextSha256: hash(ciphertext),
      ciphertextBytes: ciphertext.byteLength,
      plaintextSha256: hash(f.encode("synthetic graph")),
      plaintextBytes: 32,
      aadSha256: hash(f.encode("synthetic aad")),
    };
  const core = {
    sourceRevision: "c".repeat(40),
    closedRevision: f.epoch.revision,
    manifestHash: f.epoch.manifestHash,
    deploymentRevision: f.epoch.deploymentRevision,
    contentSha256: hash(f.encode("synthetic graph")),
    proofSha256: hash(f.encode("synthetic summary")),
    sourceResourceIds: [
      ...new Set(
        f.resources
          .filter((r) =>
            ["source-database", "source-originals", "source-clean"].includes(
              r.role,
            ),
          )
          .map((r) => r.resourceId),
      ),
    ].sort(),
    targetResourceIds: [
      ...new Set(
        f.resources
          .filter((r) =>
            ["target-database", "target-originals", "target-clean"].includes(
              r.role,
            ),
          )
          .map((r) => r.resourceId),
      ),
    ].sort(),
    tableCount: 0,
    rowCount: 0,
    objectCount: 0,
    objectBytes: 0,
    jobCount: 0,
    jobMode: "durable-outbox",
    absentStores: [],
    actualIndependentReadback: true,
    protectedArtifactPersisted: true,
    protectedArtifact: {
      ...artifact,
      ref: main.artifactRef,
      repositoryResourceId: main.resourceId,
    },
    grantsProductionAdmission: false,
  };
  const coreBody = { ...core };
  delete coreBody.proofSha256;
  core.proofSha256 = hash(f.encode(coreBody));
  const base = {
    operationId: f.operationId,
    sourceRevision: core.sourceRevision,
    scopeHash: f.scopeHash,
    snapshotSha256: f.request.snapshotSha256,
    core,
    grantsProductionAdmission: false,
  };
  const preparedBody = {
    ...base,
    format: "unnc-production-backup-prepared-v1",
    phase: "core-prepared",
  };
  const prepared = f.encode({
    ...preparedBody,
    preparedSha256: hash(f.encode(preparedBody)),
  });
  const coverageEvidence = {
    sourceResourceId: f.scope.source.resourceId,
    sourceVersion: f.scope.source.version,
    targetResourceId: f.scope.target.resourceId,
    targetVersion: f.scope.target.version,
    snapshotSha256: base.snapshotSha256,
    manifestSha256: hash(f.encode(f.entries)),
    byteGraphSha256: hash(f.encode("synthetic byte graph")),
    closedRevision: f.epoch.revision,
    manifestHash: f.epoch.manifestHash,
    deploymentRevision: f.epoch.deploymentRevision,
    sourceNamespace: f.scope.source.namespace,
    targetNamespace: f.scope.target.namespace,
    repositoryNamespace: f.scope.repository.namespace,
    artifact: {
      ...artifact,
      ref: f.scope.artifactRef,
      repositoryResourceId: f.scope.repository.resourceId,
    },
  };
  const completeBody = {
    ...base,
    format: "unnc-production-backup-aggregate-v1",
    application: {
      complete: true,
      schemaProfile: "personal-0013-v1",
      snapshotSha256: base.snapshotSha256,
      rows: 0,
      jobs: 0,
      objectReferences: 0,
      legacyAssets: {
        state: "covered",
        manifestSha256: coverageEvidence.manifestSha256,
        entries: f.entries.length,
        evidence: coverageEvidence,
      },
      grantsProductionAdmission: false,
    },
  };
  const complete = f.encode({
    ...completeBody,
    aggregateSha256: hash(f.encode(completeBody)),
  });
  const write = (role, request, condition = "create-only", writeId) => {
    const b = binding(role),
      requestHash = hash(f.encode(request));
    return {
      writeId:
        writeId ??
        `${role === "aggregate-store" ? "aggregate:prepared" : "restore-object"}:${requestHash}`,
      resourceId: b.resourceId,
      namespace: b.namespace,
      requestHash,
      condition,
    };
  };
  const commitStore = (session, bytes, previous, phase) =>
    session.mutate(
      write(
        "aggregate-store",
        { previousSha: previous, nextSha: hash(bytes) },
        "cas",
        `aggregate:${phase}:${f.operationId}`,
      ),
      () => store.compareAndSwap(f.operationId, previous, bytes),
    );
  return {
    ...f,
    adapter,
    store,
    storage,
    repository,
    main,
    ciphertext,
    artifact,
    prepared,
    complete,
    metadata,
    cleanBytes,
    write,
    commitStore,
  };
}

test(
  "opt-in adapter and real guard accept fixed main artifact, aggregate CAS phases and exact original/clean restore effects",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    const receipts = await f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        const mainRequest = { ref: f.main.artifactRef, metadata: f.artifact },
          mainHash = hash(f.encode(mainRequest));
        const main = await session.mutate(
          {
            writeId: `main-artifact:${mainHash}`,
            resourceId: f.main.resourceId,
            namespace: f.main.namespace,
            requestHash: mainHash,
            condition: "create-only",
          },
          () =>
            f.repository.put(f.main.artifactRef, {
              ciphertext: f.ciphertext,
              metadata: f.artifact,
            }),
        );
        const prepared = await f.commitStore(
          session,
          f.prepared,
          null,
          "prepared",
        );
        const entry = f.objects[0],
          request = {
            key: entry.key,
            sha256: hash(entry.bytes),
            metadata: f.metadata,
          };
        const original = await session.mutate(
          f.write("target-originals", request),
          () =>
            f
              .storage("target-originals")
              .put(entry.key, entry.bytes, f.metadata),
        );
        const cleanRequest = {
          key: "clean/one.txt",
          sha256: hash(f.cleanBytes),
          metadata: { http: { cacheControl: "private, no-store" }, custom: {} },
        };
        const clean = await session.mutate(
          f.write("target-clean", cleanRequest),
          () =>
            f
              .storage("target-clean")
              .put(cleanRequest.key, f.cleanBytes, cleanRequest.metadata),
        );
        const complete = await f.commitStore(
          session,
          f.complete,
          hash(f.prepared),
          "complete",
        );
        return [main, prepared, original, clean, complete].map(
          (v) => v.receipt,
        );
      },
    );
    assert.deepEqual(await f.store.read(f.operationId), f.complete);
    assert.deepEqual(
      receipts.map((r) => r.afterSequence),
      [1, 2, 3, 4, 5],
    );
    assert.ok(receipts.every((r) => r.outcome === "applied"));
    assert.equal(
      (await f.inspect()).filter((r) => r.key.startsWith("pending:")).length,
      0,
    );
    const target = await f.targetBucket().get(f.objects[0].key);
    assert.equal(
      target.httpMetadata.cacheExpiry.toISOString(),
      f.metadata.http.cacheExpiry,
    );
    assert.equal(
      await f.store.compareAndSwap(f.operationId, null, f.prepared),
      "conflict",
    );
    const before = hash(await f.store.read(f.operationId));
    await reject(
      f.store.compareAndSwap(f.operationId, before, f.complete),
      "ARTIFACT_MISMATCH",
    );
    assert.equal(hash(await f.store.read(f.operationId)), before);
  },
);

test(
  "legacy adapter keeps aggregate/target storage writes rejected even when the installed service opted in",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      adapter = api.createGuardedLegacyAssetsConsistencyAdapter({
        service: f.service,
        resourceId: f.config.resourceId,
        maxEvidenceBytes: 8192,
        maxEffectBytes: 16384,
      });
    let dispatched = 0;
    await adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        await reject(
          session.mutate(
            f.write(
              "aggregate-store",
              { previousSha: null, nextSha: hash(f.prepared) },
              "cas",
              `aggregate:prepared:${f.operationId}`,
            ),
            async () => {
              dispatched++;
            },
          ),
          "INVALID_PORT",
        );
        const e = f.objects[0];
        await reject(
          session.mutate(
            f.write("target-originals", {
              key: e.key,
              sha256: hash(e.bytes),
              metadata: f.metadata,
            }),
            async () => {
              dispatched++;
            },
          ),
          "INVALID_PORT",
        );
      },
    );
    assert.equal(dispatched, 0);
    assert.equal(
      (await f.inspect()).filter((r) => r.key.startsWith("mutation:")).length,
      0,
    );
  },
);

test(
  "restoring through a legacy role cannot bypass the exact native guard write plan",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    let dispatched = 0;
    await f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        const target = f.config.r2.find((r) => r.role === "target-assets"),
          requestHash = hash(
            f.encode({
              key: "assets/one",
              sha256: hash(f.encode("x")),
              metadata: f.metadata,
            }),
          );
        await reject(
          session.mutate(
            {
              resourceId: target.resourceId,
              namespace: target.namespace,
              writeId: `restore-object:${requestHash}`,
              requestHash,
              condition: "create-only",
            },
            async () => {
              dispatched++;
            },
          ),
          "INVALID_PORT",
        );
      },
    );
    assert.equal(dispatched, 0);
  },
);

test(
  "actual source metadata mismatch is rejected before target dispatch and retains an unresolved native mutation",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      e = f.objects[0],
      wrong = { ...f.metadata, custom: { fixture: "wrong source metadata" } };
    await reject(
      f.adapter.consistency.withExclusiveScope(
        f.scope,
        f.scopeHash,
        (session) =>
          session.mutate(
            f.write("target-originals", {
              key: e.key,
              sha256: hash(e.bytes),
              metadata: wrong,
            }),
            () => f.storage("target-originals").put(e.key, e.bytes, wrong),
          ),
      ),
      "ARTIFACT_MISMATCH",
    );
    assert.equal(await f.targetBucket().get(e.key), null);
    const mutation = (await f.inspect()).find((r) =>
      r.key.startsWith("mutation:"),
    ).value;
    assert.equal(mutation.state, "pending");
    assert.equal(mutation.effect, null);
    await reject(f.rpc("release", mutation.leaseId), "CAPTURE_INCOMPLETE");
  },
);

test(
  "registered restore effect without physical IO remains pending across restart; reconciliation only receipts exact actual storage",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t),
      entry = f.objects[0],
      request = {
        key: entry.key,
        sha256: hash(entry.bytes),
        metadata: f.metadata,
      },
      write = f.write("target-originals", request);
    const lease = await f.rpc("acquire", {
      acquireId: id(),
      scope: f.scope,
      scopeHash: f.scopeHash,
    });
    const mutation = await f.rpc("beginMutation", {
      leaseId: lease.leaseId,
      write,
      expectedSequence: 0,
    });
    const effect = {
      format: "unnc-native-r2-effect-v1",
      resourceId: write.resourceId,
      namespace: write.namespace,
      key: entry.key,
      condition: "create-only",
      previousSha256: null,
      before: null,
      request,
      after: {
        sha256: request.sha256,
        bytes: entry.bytes.byteLength,
        metadataSha256: hash(
          f.encode({
            customMetadata: f.metadata.custom,
            httpMetadata: f.metadata.http,
          }),
        ),
      },
    };
    await f.rpc("registerEffect", {
      leaseId: lease.leaseId,
      mutationId: mutation.mutationId,
      effect,
      effectSha256: hash(f.encode(effect)),
    });
    await reject(
      f.rpc("commitMutation", {
        leaseId: lease.leaseId,
        mutationId: mutation.mutationId,
      }),
      "CAPTURE_INCOMPLETE",
    );
    await f.restart();
    assert.equal(
      (
        await f.rpc("readMutationStatus", {
          leaseId: lease.leaseId,
          mutationId: mutation.mutationId,
        })
      ).state,
      "pending",
    );
    await reject(f.rpc("release", lease.leaseId), "CAPTURE_INCOMPLETE");
    assert.equal(
      await f.rpc("readMutation", { leaseId: lease.leaseId, write }),
      null,
    );
    await f.targetBucket().put(entry.key, entry.bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      customMetadata: f.metadata.custom,
      httpMetadata: {
        ...f.metadata.http,
        cacheExpiry: new Date(f.metadata.http.cacheExpiry),
      },
    });
    await f.rpc("reconcileMutation", {
      leaseId: lease.leaseId,
      mutationId: mutation.mutationId,
    });
    const receipt = await f.rpc("readMutation", {
      leaseId: lease.leaseId,
      write,
    });
    assert.equal(receipt.outcome, "applied");
    assert.equal(receipt.afterSequence, 1);
    await f.rpc("release", lease.leaseId);
  },
);

test(
  "aggregate strict progression rejects complete-first or changed prepared identity before physical dispatch",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    await reject(
      f.store.compareAndSwap(f.operationId, null, f.complete),
      "ARTIFACT_MISMATCH",
    );
    assert.equal(await f.store.read(f.operationId), null);
    const body = f.decode(f.prepared);
    body.scopeHash = "f".repeat(64);
    delete body.preparedSha256;
    const forged = f.encode({ ...body, preparedSha256: hash(f.encode(body)) });
    // A bypassing client can register a hash, but commit independently parses the
    // actual record and refuses its scope. The pending lock is never timed out.
    const lease = await f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      write = f.write(
        "aggregate-store",
        { previousSha: null, nextSha: hash(forged) },
        "cas",
        `aggregate:prepared:${f.operationId}`,
      );
    const mutation = await f.rpc("beginMutation", {
        leaseId: lease.leaseId,
        write,
        expectedSequence: 0,
      }),
      binding = f.config.r2.find((r) => r.role === "aggregate-store");
    const customMetadata = {
        format: "unnc-production-backup-aggregate-cas-v1",
        payloadSha256: hash(forged),
        payloadBytes: String(forged.byteLength),
      },
      httpMetadata = {
        contentType: "application/json",
        cacheControl: "private, no-store",
      };
    const effect = {
      format: "unnc-native-r2-effect-v1",
      resourceId: write.resourceId,
      namespace: write.namespace,
      key: binding.namespace.prefix + `aggregates/${f.operationId}.json`,
      condition: "cas",
      previousSha256: null,
      before: null,
      request: { previousSha: null, nextSha: hash(forged) },
      after: {
        sha256: hash(forged),
        bytes: forged.byteLength,
        metadataSha256: hash(f.encode({ customMetadata, httpMetadata })),
      },
    };
    await f.rpc("registerEffect", {
      leaseId: lease.leaseId,
      mutationId: mutation.mutationId,
      effect,
      effectSha256: hash(f.encode(effect)),
    });
    await f.sourceBucket().put(effect.key, forged, {
      onlyIf: { etagDoesNotMatch: "*" },
      customMetadata,
      httpMetadata,
    });
    await reject(
      f.rpc("commitMutation", {
        leaseId: lease.leaseId,
        mutationId: mutation.mutationId,
      }),
      "ARTIFACT_MISMATCH",
    );
    await reject(f.rpc("release", lease.leaseId), "CAPTURE_INCOMPLETE");
  },
);

test(
  "server guard rejects aggregate bindings without the explicit protocol opt-in",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t, {
      config(c) {
        delete c.aggregate;
      },
    });
    await reject(
      f.rpc("acquire", {
        acquireId: id(),
        scope: f.scope,
        scopeHash: f.scopeHash,
      }),
      "INVALID_PORT",
    );
  },
);

test(
  "native guard refuses a main-artifact plan relabeled as the legacy protected repository",
  { timeout: 40000 },
  async (t) => {
    const f = await fixture(t);
    let dispatched = 0;
    const binding = f.config.r2.find((r) => r.role === "protected-repository"),
      requestHash = hash(
        f.encode({ ref: f.scope.artifactRef, metadata: f.artifact }),
      );
    await f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        await reject(
          session.mutate(
            {
              resourceId: binding.resourceId,
              namespace: binding.namespace,
              requestHash,
              writeId: `main-artifact:${requestHash}`,
              condition: "create-only",
            },
            async () => {
              dispatched++;
            },
          ),
          "INVALID_PORT",
        );
      },
    );
    assert.equal(dispatched, 0);
  },
);
