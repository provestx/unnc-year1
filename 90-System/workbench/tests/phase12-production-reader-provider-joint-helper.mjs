// Synthetic joint fixture only. No registered tests, production resources or provider-wide admission.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Miniflare, NoOpLog } from "miniflare";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const id = () => crypto.randomUUID();
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function bucketView(bucket, overrides = {}) {
  return {
    list: bucket.list.bind(bucket),
    get: bucket.get.bind(bucket),
    head: bucket.head.bind(bucket),
    put: bucket.put.bind(bucket),
    delete: bucket.delete.bind(bucket),
    ...overrides,
  };
}
async function observation(bucket, keyName, encode) {
  const object = await bucket.get(keyName);
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  assert.equal(bytes.byteLength, object.size);
  return {
    bytes,
    object,
    value: {
      etag: object.etag,
      sha256: hash(bytes),
      bytes: bytes.byteLength,
      metadataSha256: hash(
        encode({
          customMetadata: object.customMetadata ?? {},
          httpMetadata: object.httpMetadata ?? {},
        }),
      ),
    },
  };
}
const afterObservation = (value) =>
  value && {
    sha256: value.sha256,
    bytes: value.bytes,
    metadataSha256: value.metadataSha256,
  };

export async function productionReaderJointFixture(t, api, config = {}) {
  const canonical = api.productionBackupCanonicalJson;
  const encode = (value) => new TextEncoder().encode(canonical(value));
  const decode = (value) => JSON.parse(new TextDecoder().decode(value));
  const fail = (code) => {
    throw new api.ProductionBackupError(code);
  };
  const inspect = (bucket, keyName) => observation(bucket, keyName, encode);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase12-joint-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const serial = id();
  const counters = {
    outbound: 0,
    seal: 0,
    open: 0,
    artifactPuts: 0,
    targetPuts: 0,
    journalPuts: 0,
    ownerPuts: 0,
    acquisitions: 0,
    receiptReads: 0,
    sourceLists: 0,
    sourceReads: 0,
    targetLists: 0,
    targetReads: 0,
    lostFinalReceipts: 0,
    registrations: 0,
    commits: 0,
    reconciles: 0,
    releases: 0,
    refusedReleases: 0,
  };
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic only')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: {
      SOURCE: `phase12-source-${serial}`,
      TARGET: `phase12-target-${serial}`,
    },
    r2Persist: false,
    outboundService() {
      counters.outbound++;
      throw Error("External provider calls forbidden");
    },
  });
  t.after(async () => {
    assert.equal(counters.outbound, 0);
    await mf.dispose();
  });
  const sourceBucket = await mf.getR2Bucket("SOURCE");
  const bucket = await mf.getR2Bucket("TARGET");
  const sql = new DatabaseSync(path.join(temp, `${serial}.sqlite`));
  t.after(() => sql.close());
  sql.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE control(key TEXT PRIMARY KEY,value BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE lease(singleton INTEGER PRIMARY KEY CHECK(singleton=1),acquire_id TEXT UNIQUE NOT NULL,lease_id TEXT UNIQUE NOT NULL,scope BLOB NOT NULL,record BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE mutations(id TEXT PRIMARY KEY,lease_id TEXT NOT NULL,write_id TEXT NOT NULL,input BLOB NOT NULL,input_hash TEXT NOT NULL,before_sequence INTEGER NOT NULL,status TEXT NOT NULL,receipt BLOB,UNIQUE(lease_id,write_id));
    CREATE TABLE effects(mutation_id TEXT PRIMARY KEY REFERENCES mutations(id),descriptor BLOB NOT NULL,sha256 TEXT NOT NULL,before_payload BLOB);
    CREATE TABLE releases(lease_id TEXT PRIMARY KEY,record BLOB NOT NULL);
  `);
  const targetBucket = bucket;
  const resourceId = `r2:synthetic:target:${serial}`;
  const sourceId = `r2:synthetic:source:${serial}`;
  const guardId = `sqlite:synthetic:guard:${serial}`;
  const sourceNamespace = Object.freeze({
    prefix: "original/",
    evidenceRef: "synthetic:source-original",
  });
  const targetNamespace = Object.freeze({
    prefix: "assets/",
    evidenceRef: "synthetic:target-assets",
  });
  const journalNamespace = Object.freeze({
    prefix: "journals/",
    evidenceRef: "synthetic:journal-scope",
  });
  const repositoryNamespace = Object.freeze({
    prefix: "backups/",
    evidenceRef: "synthetic:protected-artifact-scope",
  });
  const epoch = freeze(
    structuredClone(
      config.epoch ?? {
        state: "closed",
        revision: id(),
        manifestHash: hash(encode([serial, "closed epoch"])),
        deploymentRevision: "phase12_synthetic_only",
      },
    ),
  );
  const originalObjects = (
    config.sourceObjects ?? [
      {
        key: "original/a.pdf",
        bytes: new TextEncoder().encode("synthetic PDF A bytes"),
      },
      { key: "original/b.bin", bytes: new Uint8Array([0, 1, 127, 255]) },
    ]
  )
    .map(({ key, bytes }) => ({ key, bytes: Uint8Array.from(bytes) }))
    .sort((a, b) => a.key.localeCompare(b.key));
  assert.ok(originalObjects.length > 0);
  assert.equal(
    new Set(originalObjects.map((entry) => entry.key)).size,
    originalObjects.length,
  );
  for (const entry of originalObjects) {
    assert.ok(entry.key.startsWith(sourceNamespace.prefix));
    await sourceBucket.put(entry.key, entry.bytes, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
  }
  const sourceEntries = freeze(
    originalObjects.map(({ key, bytes }) => ({
      key,
      sha256: hash(bytes),
      bytes: bytes.byteLength,
    })),
  );
  const sourceVersion = config.versionId ?? crypto.randomUUID();
  const archiveByteSha256 = hash(
    encode(
      originalObjects.map(({ key, bytes }) => ({ key, bytes: [...bytes] })),
    ),
  );
  const targetVersion = config.targetVersion ?? "synthetic-target-v1";
  const operationId = config.operationId ?? id();
  const artifactRef = config.artifactRef ?? `backups/${operationId}.protected`;
  const request = freeze({
    operationId,
    snapshotSha256: config.snapshotSha256 ?? hash(encode([serial, "snapshot"])),
  });
  const resources = freeze(
    [
      {
        role: "source-assets",
        resourceId: sourceId,
        namespace: sourceNamespace,
      },
      { role: "target-assets", resourceId, namespace: targetNamespace },
      {
        role: "protected-repository",
        resourceId: sourceId,
        namespace: repositoryNamespace,
      },
      {
        role: "operation-store",
        resourceId: sourceId,
        namespace: journalNamespace,
      },
      { role: "native-fence", resourceId: guardId, namespace: null },
    ].sort((a, b) => a.role.localeCompare(b.role)),
  );
  // Constructed from independent fixture configuration BEFORE any caller acquire.
  const scope = freeze({
    format: "unnc-legacy-assets-producer-scope-v1",
    ...request,
    artifactRef,
    source: {
      resourceId: sourceId,
      namespace: sourceNamespace,
      version: sourceVersion,
    },
    target: { resourceId, namespace: targetNamespace, version: targetVersion },
    repository: { resourceId: sourceId, namespace: repositoryNamespace },
    epoch,
    resources,
  });
  const scopeHash = hash(encode(scope));
  const sourceAnchor = freeze({
    kind: "immutable-deployment",
    revision: sourceVersion,
    evidenceRef: `synthetic:independently-verified-r2-source-archive:${archiveByteSha256}`,
  });
  const sourceArchive = Object.freeze({
    version: sourceVersion,
    byteSha256: archiveByteSha256,
    entries: sourceEntries,
    // Copies deliberately separate from private expected bytes held by the guard.
    objects: Object.freeze(
      originalObjects.map(({ key, bytes }) =>
        Object.freeze({ key, bytes: Uint8Array.from(bytes) }),
      ),
    ),
  });
  const epochBytes = encode(epoch);
  sql
    .prepare("INSERT INTO control VALUES(?,?,?)")
    .run("epoch", epochBytes, hash(epochBytes));
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  assert.equal(key.extractable, false);
  const limits = freeze({
    maxObjects: 8,
    maxObjectBytes: 2048,
    maxTotalBytes: 4096,
    maxPlaintextBytes: 16384,
    maxArtifactBytes: 32768,
    maxJournalBytes: 8192,
    ...config.limits,
  });
  async function listBytes(rawBucket, namespace) {
    const entries = [],
      seenCursors = new Set(),
      seenKeys = new Set();
    let cursor;
    for (let page = 0; page < 32; page++) {
      const result = await rawBucket.list({
        prefix: namespace.prefix,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      assert.ok(Array.isArray(result.objects));
      for (const object of result.objects) {
        assert.ok(object.key.startsWith(namespace.prefix));
        assert.equal(seenKeys.has(object.key), false);
        seenKeys.add(object.key);
        const actual = await inspect(rawBucket, object.key);
        assert.ok(actual);
        assert.equal(actual.value.bytes, object.size);
        entries.push({
          key: object.key,
          sha256: actual.value.sha256,
          bytes: actual.value.bytes,
        });
      }
      if (!result.truncated)
        return entries.sort((a, b) => a.key.localeCompare(b.key));
      assert.ok(result.cursor && !seenCursors.has(result.cursor));
      seenCursors.add(result.cursor);
      cursor = result.cursor;
    }
    fail("CAPTURE_LIMIT");
  }
  async function verifySourceArchive() {
    const entries = await listBytes(sourceBucket, sourceNamespace);
    assert.deepEqual(entries, sourceEntries);
    const actualObjects = [];
    for (const expected of originalObjects) {
      const actual = await inspect(sourceBucket, expected.key);
      assert.ok(actual);
      assert.deepEqual(actual.bytes, expected.bytes);
      actualObjects.push({ key: expected.key, bytes: [...actual.bytes] });
    }
    assert.equal(hash(encode(actualObjects)), archiveByteSha256);
  }
  const flags = {};
  const take = (name) => {
    if (!flags[name]) return false;
    delete flags[name];
    return true;
  };
  const lose = (name) => {
    if (take(name)) throw Error(`Synthetic ${name} acknowledgment lost`);
  };
  function control(name) {
    const row = sql.prepare("SELECT * FROM control WHERE key=?").get(name);
    assert.equal(hash(row.value), row.sha256);
    return decode(row.value);
  }
  function held(leaseId) {
    const row = sql.prepare("SELECT * FROM lease WHERE singleton=1").get();
    if (!row || (leaseId && row.lease_id !== leaseId)) fail("GATE_REVOKED");
    assert.equal(hash(row.record), row.sha256);
    return { row, state: decode(row.record), scope: decode(row.scope) };
  }
  function evidence(leaseId) {
    const { row } = held(leaseId);
    return { recordBytes: Uint8Array.from(row.record), sha256: row.sha256 };
  }
  function pending(mutationId, leaseId) {
    held(leaseId);
    const row = sql
      .prepare("SELECT * FROM mutations WHERE id=? AND lease_id=?")
      .get(mutationId, leaseId);
    if (!row) fail("CAPTURE_INCOMPLETE");
    assert.equal(hash(row.input), row.input_hash);
    return row;
  }
  function storage(effect) {
    if (effect.resourceId === resourceId) return bucket;
    if (effect.resourceId === sourceId) return sourceBucket;
    fail("INVALID_PORT");
  }
  function verifyPlan(effect, write) {
    const request = effect.request;
    assert.equal(hash(encode(request)), write.requestHash);
    let expectedMetadata;
    if (
      effect.namespace.prefix === journalNamespace.prefix &&
      typeof request.operationId === "string"
    ) {
      assert.deepEqual(Object.keys(request).sort(), [
        "nextSha256",
        "operationId",
        "previousSha256",
      ]);
      assert.equal(effect.resourceId, sourceId);
      assert.deepEqual(effect.namespace, journalNamespace);
      assert.equal(request.operationId, operationId);
      assert.equal(effect.key, physicalOperation(request.operationId));
      assert.equal(effect.condition, "cas");
      assert.equal(effect.previousSha256, request.previousSha256);
      assert.equal(effect.after.sha256, request.nextSha256);
      expectedMetadata = rawOptions(
        "operation",
        request.operationId,
        new Uint8Array(),
      ).customMetadata;
      expectedMetadata.payloadSha256 = request.nextSha256;
      expectedMetadata.payloadBytes = String(effect.after.bytes);
    } else if (
      effect.namespace.prefix === journalNamespace.prefix &&
      typeof request.artifactRef === "string"
    ) {
      assert.equal(effect.resourceId, sourceId);
      assert.deepEqual(
        effect.namespace,
        effect.namespace.prefix === journalNamespace.prefix
          ? journalNamespace
          : repositoryNamespace,
      );
      assert.equal(request.artifactRef, artifactRef);
      assert.equal(effect.key, physicalOwner(request.artifactRef));
      const create = Object.hasOwn(request, "ownerSha256");
      assert.deepEqual(
        Object.keys(request).sort(),
        create
          ? ["artifactRef", "ownerSha256"]
          : ["artifactRef", "nextSha256", "previousSha256"],
      );
      assert.equal(effect.condition, "cas");
      assert.equal(
        effect.previousSha256,
        create ? null : request.previousSha256,
      );
      assert.equal(
        effect.after.sha256,
        create ? request.ownerSha256 : request.nextSha256,
      );
      expectedMetadata = rawOptions(
        "artifact-owner",
        request.artifactRef,
        new Uint8Array(),
      ).customMetadata;
      expectedMetadata.payloadSha256 = effect.after.sha256;
      expectedMetadata.payloadBytes = String(effect.after.bytes);
    } else if (effect.namespace.prefix === repositoryNamespace.prefix) {
      assert.deepEqual(Object.keys(request).sort(), [
        "artifactRef",
        "metadata",
      ]);
      assert.equal(effect.resourceId, sourceId);
      assert.deepEqual(
        effect.namespace,
        effect.namespace.prefix === journalNamespace.prefix
          ? journalNamespace
          : repositoryNamespace,
      );
      assert.equal(request.artifactRef, artifactRef);
      assert.equal(effect.key, request.artifactRef);
      assert.equal(effect.condition, "create-only");
      assert.equal(effect.previousSha256, null);
      assert.deepEqual(Object.keys(request.metadata).sort(), [
        "aadSha256",
        "ciphertextBytes",
        "ciphertextSha256",
        "format",
        "plaintextBytes",
        "plaintextSha256",
      ]);
      assert.equal(request.metadata.format, "unnc-protected-backup-v1");
      assert.equal(effect.after.sha256, request.metadata.ciphertextSha256);
      assert.equal(effect.after.bytes, request.metadata.ciphertextBytes);
      const customMetadata = Object.fromEntries(
        Object.entries(request.metadata).map(([name, value]) => [
          name,
          String(value),
        ]),
      );
      assert.equal(
        effect.after.metadataSha256,
        hash(
          encode({
            customMetadata,
            httpMetadata: {
              contentType: "application/octet-stream",
              cacheControl: "private, no-store",
            },
          }),
        ),
      );
      return;
    } else if (effect.namespace.prefix === targetNamespace.prefix) {
      assert.equal(effect.resourceId, resourceId);
      assert.deepEqual(effect.namespace, targetNamespace);
      assert.deepEqual(Object.keys(request).sort(), ["bytes", "key", "sha256"]);
      assert.equal(effect.key, request.key);
      const expected = sourceEntries.find(
        (entry) => targetNamespace.prefix + entry.key === effect.key,
      );
      assert.ok(expected);
      assert.equal(request.sha256, expected.sha256);
      assert.equal(request.bytes, expected.bytes);
      assert.equal(effect.condition, "create-only");
      assert.equal(effect.previousSha256, null);
      assert.equal(effect.after.sha256, request.sha256);
      assert.equal(effect.after.bytes, request.bytes);
      assert.equal(
        effect.after.metadataSha256,
        hash(
          encode({
            customMetadata: {},
            httpMetadata: { cacheControl: "private, no-store" },
          }),
        ),
      );
      return;
    } else fail("INVALID_PORT");
    assert.equal(
      effect.after.metadataSha256,
      hash(
        encode({
          customMetadata: expectedMetadata,
          httpMetadata: {
            contentType: "application/json",
            cacheControl: "private, no-store",
          },
        }),
      ),
    );
  }
  async function terminal(leaseId, mutationId) {
    const { row: lease, state } = held(leaseId),
      mutation = pending(mutationId, leaseId);
    if (mutation.status === "terminal")
      return { receipt: decode(mutation.receipt), evidence: evidence(leaseId) };
    const staged = sql
      .prepare("SELECT * FROM effects WHERE mutation_id=?")
      .get(mutationId);
    if (!staged) fail("CAPTURE_INCOMPLETE");
    assert.equal(hash(staged.descriptor), staged.sha256);
    const effect = decode(staged.descriptor);
    const write = decode(mutation.input);
    verifyPlan(effect, write);
    const actual = await inspect(storage(effect), effect.key);
    let outcome;
    if (
      canonical(afterObservation(actual?.value) ?? null) ===
      canonical(effect.after)
    )
      outcome = "applied";
    else if (canonical(actual?.value ?? null) === canonical(effect.before))
      outcome = "conflict";
    else fail("CAPTURE_INCOMPLETE");
    if (
      outcome === "applied" &&
      effect.namespace.prefix === journalNamespace.prefix
    ) {
      const actualRecord = decode(actual.bytes);
      const previous =
        staged.before_payload === null ? null : decode(staged.before_payload);
      const isOperation = Object.hasOwn(effect.request, "operationId");
      const fields = [
        "format",
        "operationId",
        "scopeHash",
        "sourceAnchorSha256",
        "phase",
      ];
      if (isOperation && actualRecord.phase !== "reserved")
        fields.push("artifact");
      assert.deepEqual(Object.keys(actualRecord).sort(), fields.sort());
      assert.equal(
        canonical(actualRecord),
        new TextDecoder().decode(actual.bytes),
      );
      assert.equal(actualRecord.operationId, operationId);
      assert.equal(actualRecord.scopeHash, scopeHash);
      assert.equal(actualRecord.sourceAnchorSha256, hash(encode(sourceAnchor)));
      assert.equal(
        actualRecord.format,
        isOperation
          ? "unnc-legacy-assets-producer-operation-v1"
          : "unnc-legacy-assets-producer-artifact-owner-v1",
      );
      const phases = isOperation
        ? ["reserved", "artifact_persisted", "complete"]
        : ["reserved", "complete"];
      assert.ok(phases.includes(actualRecord.phase));
      if (previous === null) assert.equal(actualRecord.phase, "reserved");
      else {
        assert.equal(previous.format, actualRecord.format);
        assert.equal(previous.operationId, operationId);
        assert.equal(previous.scopeHash, scopeHash);
        assert.equal(
          previous.sourceAnchorSha256,
          actualRecord.sourceAnchorSha256,
        );
        assert.equal(
          phases.indexOf(actualRecord.phase),
          phases.indexOf(previous.phase) + 1,
        );
        if (previous.artifact)
          assert.deepEqual(actualRecord.artifact, previous.artifact);
      }
      if (actualRecord.artifact) {
        const artifact = await inspect(sourceBucket, artifactRef);
        assert.ok(artifact);
        assert.equal(
          actualRecord.artifact.ciphertextSha256,
          artifact.value.sha256,
        );
        assert.equal(
          actualRecord.artifact.ciphertextBytes,
          artifact.value.bytes,
        );
        assert.deepEqual(
          artifact.object.customMetadata,
          Object.fromEntries(
            Object.entries(actualRecord.artifact).map(([name, value]) => [
              name,
              String(value),
            ]),
          ),
        );
      }
    }
    const next = { ...state, sequence: state.sequence + 1 },
      bytes = encode(next),
      sha = hash(bytes);
    const receipt = {
      scopeHash: scopeHash,
      operationId: scope.operationId,
      leaseId,
      ...write,
      outcome,
      beforeSequence: mutation.before_sequence,
      afterSequence: next.sequence,
      recordSha256: sha,
    };
    sql.exec("BEGIN IMMEDIATE");
    try {
      assert.equal(
        sql
          .prepare(
            "UPDATE lease SET record=?,sha256=? WHERE lease_id=? AND sha256=?",
          )
          .run(bytes, sha, leaseId, lease.sha256).changes,
        1,
      );
      assert.equal(
        sql
          .prepare(
            "UPDATE mutations SET status='terminal',receipt=? WHERE id=? AND status='pending'",
          )
          .run(encode(receipt), mutationId).changes,
        1,
      );
      sql.exec("COMMIT");
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
    assert.deepEqual(
      decode(
        sql.prepare("SELECT receipt FROM mutations WHERE id=?").get(mutationId)
          .receipt,
      ),
      receipt,
    );
    return { receipt, evidence: evidence(leaseId) };
  }
  const service = {
    async acquire(input) {
      counters.acquisitions++;
      assert.equal(input.scopeHash, scopeHash);
      assert.equal(input.scopeHash, hash(encode(input.scope)));
      assert.deepEqual(input.scope, scope);
      assert.deepEqual(input.scope.epoch, control("epoch"));
      await verifySourceArchive();
      const prior = sql.prepare("SELECT * FROM lease WHERE singleton=1").get();
      if (prior) {
        if (
          prior.acquire_id === input.acquireId &&
          hash(prior.scope) === input.scopeHash
        )
          return {
            acquireId: input.acquireId,
            leaseId: prior.lease_id,
            evidence: evidence(prior.lease_id),
          };
        fail("GATE_REVOKED");
      }
      const leaseId = id(),
        state = {
          format: "unnc-native-assets-write-fence-v1",
          scopeHash,
          operationId,
          leaseId,
          state: "held",
          sequence: 0,
          storeResourceId: guardId,
          sourceAnchor: structuredClone(sourceAnchor),
        };
      const bytes = encode(state);
      sql
        .prepare("INSERT INTO lease VALUES(1,?,?,?,?,?)")
        .run(input.acquireId, leaseId, encode(scope), bytes, hash(bytes));
      lose("acquireLost");
      return {
        acquireId: input.acquireId,
        leaseId,
        evidence: evidence(leaseId),
      };
    },
    async readAcquisition(input) {
      const row = sql
        .prepare("SELECT * FROM lease WHERE acquire_id=?")
        .get(input.acquireId);
      if (!row || take("acquisitionUnknown")) return null;
      assert.equal(hash(row.scope), input.scopeHash);
      return {
        acquireId: input.acquireId,
        leaseId: row.lease_id,
        evidence: evidence(row.lease_id),
      };
    },
    async readFence(leaseId) {
      await verifySourceArchive();
      if (canonical(control("epoch")) !== canonical(held(leaseId).scope.epoch))
        fail("OPEN_OR_CHANGED_EPOCH");
      return evidence(leaseId);
    },
    async beginMutation(input) {
      const { state, scope: declared } = held(input.leaseId);
      assert.equal(input.expectedSequence, state.sequence);
      assert.ok(
        declared.resources.some(
          (resource) =>
            resource.resourceId === input.write.resourceId &&
            canonical(resource.namespace) === canonical(input.write.namespace),
        ),
      );
      if (
        sql
          .prepare(
            "SELECT id FROM mutations WHERE lease_id=? AND status='pending'",
          )
          .get(input.leaseId)
      )
        fail("CAPTURE_INCOMPLETE");
      const mutationId = id(),
        inputBytes = encode(input.write);
      sql
        .prepare("INSERT INTO mutations VALUES(?,?,?,?,?,?,'pending',NULL)")
        .run(
          mutationId,
          input.leaseId,
          input.write.writeId,
          inputBytes,
          hash(inputBytes),
          state.sequence,
        );
      lose("beginLost");
      return {
        mutationId,
        inputSha256: hash(inputBytes),
        evidence: evidence(input.leaseId),
      };
    },
    async registerEffect(input) {
      const mutation = pending(input.mutationId, input.leaseId),
        write = decode(mutation.input),
        effect = input.effect;
      assert.equal(mutation.status, "pending");
      assert.equal(input.effectSha256, hash(encode(effect)));
      assert.equal(effect.resourceId, write.resourceId);
      assert.deepEqual(effect.namespace, write.namespace);
      assert.equal(effect.condition, write.condition);
      assert.equal(hash(encode(effect.request)), write.requestHash);
      verifyPlan(effect, write);
      assert.ok(effect.key.startsWith(effect.namespace.prefix));
      const before = await inspect(storage(effect), effect.key);
      assert.deepEqual(before?.value ?? null, effect.before);
      assert.equal(before?.value.sha256 ?? null, effect.previousSha256);
      sql
        .prepare("INSERT INTO effects VALUES(?,?,?,?)")
        .run(
          input.mutationId,
          encode(effect),
          input.effectSha256,
          before?.bytes ?? null,
        );
      counters.registrations++;
      lose("registerLost");
      return { mutationId: input.mutationId, effectSha256: input.effectSha256 };
    },
    async commitMutation(input) {
      counters.commits++;
      const result = await terminal(input.leaseId, input.mutationId);
      const mutation = pending(input.mutationId, input.leaseId);
      if (mutation.write_id === "owner:complete" && take("lostFinalReceipt")) {
        counters.lostFinalReceipts++;
        throw Error(
          "Synthetic final owner receipt acknowledgment lost after durable commit",
        );
      }
      lose("commitLost");
      if (take("badReceipt"))
        return {
          ...result,
          receipt: { ...result.receipt, requestHash: "f".repeat(64) },
        };
      return result;
    },
    async readMutation(input) {
      counters.receiptReads++;
      held(input.leaseId);
      const row = sql
        .prepare("SELECT * FROM mutations WHERE lease_id=? AND write_id=?")
        .get(input.leaseId, input.write.writeId);
      if (!row || row.status !== "terminal") return null;
      assert.equal(row.input_hash, hash(encode(input.write)));
      return decode(row.receipt);
    },
    async reconcileMutation(input) {
      counters.reconciles++;
      await terminal(input.leaseId, input.mutationId);
    },
    async release(leaseId) {
      const { row } = held(leaseId);
      if (
        sql
          .prepare(
            "SELECT id FROM mutations WHERE lease_id=? AND status='pending'",
          )
          .get(leaseId)
      ) {
        counters.refusedReleases++;
        fail("CAPTURE_INCOMPLETE");
      }
      sql.prepare("INSERT INTO releases VALUES(?,?)").run(leaseId, row.record);
      assert.equal(
        sql.prepare("DELETE FROM lease WHERE lease_id=?").run(leaseId).changes,
        1,
      );
      counters.releases++;
    },
  };
  function createAdapter(overrides = {}) {
    return api.createGuardedLegacyAssetsConsistencyAdapter({
      service,
      resourceId: guardId,
      maxEvidenceBytes: 8192,
      maxEffectBytes: 8192,
      ...overrides,
    });
  }
  const physicalOperation = (logical = operationId) =>
    `journals/operations/${logical}.json`;
  const physicalOwner = (logical = artifactRef) =>
    `journals/artifact-owners/${hash(new TextEncoder().encode(logical))}.json`;
  const rawOptions = (kind, logical, bytes, overrides = {}) => ({
    customMetadata: {
      format: "unnc-legacy-assets-r2-cas-v1",
      kind,
      logicalKeySha256: hash(new TextEncoder().encode(logical)),
      payloadSha256: hash(bytes),
      payloadBytes: String(bytes.byteLength),
      ...overrides,
    },
    httpMetadata: {
      contentType: "application/json",
      cacheControl: "private, no-store",
    },
  });
  const privateView = bucketView(sourceBucket, {
    async put(keyName, bytes, options) {
      if (keyName === artifactRef) counters.artifactPuts++;
      else if (keyName.startsWith("journals/operations/"))
        counters.journalPuts++;
      else if (keyName.startsWith("journals/artifact-owners/"))
        counters.ownerPuts++;
      else fail("INVALID_PORT");
      const before = await inspect(sourceBucket, keyName);
      assert.deepEqual(
        options.onlyIf,
        before
          ? { etagMatches: before.object.etag }
          : { etagDoesNotMatch: "*" },
      );
      return sourceBucket.put(keyName, bytes, options);
    },
  });
  function reader(rawBucket, resource, namespace, version, side) {
    return Object.freeze({
      identity: Object.freeze({
        handle: rawBucket,
        resourceId: resource,
        namespace,
      }),
      async version() {
        return version;
      },
      async list() {
        counters[`${side}Lists`]++;
        return listBytes(rawBucket, namespace);
      },
      async read(keyName) {
        counters[`${side}Reads`]++;
        assert.ok(keyName.startsWith(namespace.prefix));
        return (await inspect(rawBucket, keyName))?.bytes ?? null;
      },
    });
  }
  function createPorts() {
    const adapter = createAdapter();
    const persistence = api.createR2LegacyAssetsOperationStore({
      bucket: privateView,
      resourceId: sourceId,
      prefix: journalNamespace.prefix,
      artifactPrefix: repositoryNamespace.prefix,
      evidenceRef: journalNamespace.evidenceRef,
      maxRecordBytes: limits.maxJournalBytes,
      writes: adapter.writes,
    });
    const repository = api.createFixedR2LegacyArtifactRepository({
      bucket: privateView,
      resourceId: sourceId,
      prefix: repositoryNamespace.prefix,
      evidenceRef: repositoryNamespace.evidenceRef,
      artifactRef,
      limits: {
        maxArtifactBytes: limits.maxArtifactBytes,
        maxPlaintextBytes: limits.maxPlaintextBytes,
      },
      writes: adapter.writes,
    });
    const encryption = api.createExistingKeyLegacyAssetsCrypto({
      nonextractableKey: key,
      limits: {
        maxPlaintextBytes: limits.maxPlaintextBytes,
        maxCiphertextBytes: limits.maxArtifactBytes,
        maxAadBytes: 8192,
      },
    });
    const cryptoPort = Object.freeze({
      format: encryption.format,
      async seal(...args) {
        counters.seal++;
        return encryption.seal(...args);
      },
      async open(...args) {
        counters.open++;
        return encryption.open(...args);
      },
    });
    const source = reader(
      sourceBucket,
      sourceId,
      sourceNamespace,
      sourceVersion,
      "source",
    );
    const targetReader = reader(
      targetBucket,
      resourceId,
      targetNamespace,
      targetVersion,
      "target",
    );
    const target = Object.freeze({
      reader: targetReader,
      async putIfAbsent(keyName, raw, gate) {
        const bytes = Uint8Array.from(raw);
        const expected = sourceEntries.find(
          (entry) => targetNamespace.prefix + entry.key === keyName,
        );
        assert.ok(expected);
        assert.equal(bytes.byteLength, expected.bytes);
        assert.equal(hash(bytes), expected.sha256);
        const before = await gate.run(() => inspect(targetBucket, keyName));
        const httpMetadata = { cacheControl: "private, no-store" };
        const effect = {
          format: "unnc-native-r2-effect-v1",
          resourceId,
          namespace: targetNamespace,
          key: keyName,
          condition: "create-only",
          previousSha256: null,
          before: before?.value ?? null,
          request: {
            key: keyName,
            sha256: hash(bytes),
            bytes: bytes.byteLength,
          },
          after: {
            sha256: hash(bytes),
            bytes: bytes.byteLength,
            metadataSha256: hash(encode({ customMetadata: {}, httpMetadata })),
          },
        };
        await adapter.writes.run(effect, () =>
          gate.run(async () => {
            counters.targetPuts++;
            const result = await targetBucket.put(keyName, bytes, {
              onlyIf: { etagDoesNotMatch: "*" },
              httpMetadata,
            });
            if (!result) fail("TARGET_NOT_EMPTY");
            const actual = await inspect(targetBucket, keyName);
            assert.ok(actual);
            assert.deepEqual(actual.bytes, bytes);
            assert.deepEqual(afterObservation(actual.value), effect.after);
          }),
        );
      },
    });
    return Object.freeze({
      persistence,
      repository,
      crypto: cryptoPort,
      source,
      target,
      consistency: adapter.consistency,
    });
  }
  function createProducer() {
    const ports = createPorts();
    const producer = api.createProductionLegacyAssetsProducer({
      ...ports,
      sourceVersion,
      targetVersion,
      epoch: async () => control("epoch"),
      artifactRef,
      limits,
      additionalResources: [],
    });
    return Object.freeze({ producer, ports });
  }
  function rewriteFence(transform) {
    const { row, state } = held();
    const bytes = encode(transform(state));
    sql
      .prepare("UPDATE lease SET record=?,sha256=? WHERE lease_id=?")
      .run(bytes, hash(bytes), row.lease_id);
  }
  return {
    sourceBucket,
    targetBucket,
    bucket: targetBucket,
    sql,
    counters,
    flags,
    request,
    scope,
    scopeHash,
    resourceId,
    sourceId,
    guardId,
    artifactRef,
    operationId,
    epoch,
    limits,
    sourceArchive,
    sourceAnchor,
    sourceNamespace,
    targetNamespace,
    journalNamespace,
    repositoryNamespace,
    service,
    createAdapter,
    createPorts,
    createProducer,
    physicalOperation,
    physicalOwner,
    rawOptions,
    rewriteFence,
    observation: inspect,
    hash,
    encode,
    decode,
    key,
    verifySourceArchive,
  };
}
