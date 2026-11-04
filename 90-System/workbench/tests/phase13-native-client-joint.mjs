// Actual DO SQLite, D1 and R2 behind the client adapter. Transport wrappers only
// observe calls or lose acknowledgements after the real service has returned.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPhase13,
  nativeFixture,
  hash,
  id,
} from "./phase13-native-backup-guard-helper.mjs";

const built = await buildPhase13({ after });
const fixture = (t, options = {}) => nativeFixture(t, built, options);
const code = (expected) => (error) => {
  assert.ok(error instanceof built.api.ProductionBackupError);
  assert.equal(error.code, expected);
  return true;
};
const sameError = (expected) => (error) => {
  assert.equal(error, expected);
  return true;
};
const recordsWithPrefix = (records, prefix) =>
  records.filter((row) => row.key.startsWith(prefix)).map((row) => row.value);
const record = (records, key) => records.find((row) => row.key === key)?.value;
const wireImage = (image) => ({
  ...image,
  schemaBytes: [...image.schemaBytes],
  tables: image.tables.map((table) => ({
    ...table,
    rowsBytes: [...table.rowsBytes],
  })),
});
function adapter(f, service = f.service) {
  return built.api.createGuardedLegacyAssetsConsistencyAdapter({
    service,
    resourceId: f.config.resourceId,
    maxEvidenceBytes: 8192,
    maxEffectBytes: 16384,
  });
}
function d1Write(f) {
  const resource = f.resources.find((r) => r.role === "target-database");
  return {
    writeId: `restore-database:${f.sourceWireHash}`,
    resourceId: resource.resourceId,
    namespace: null,
    requestHash: f.sourceWireHash,
    condition: "create-only",
  };
}
function nativeGate(native) {
  return {
    async run(work) {
      await native.readEvidence();
      const value = await work();
      await native.readEvidence();
      return value;
    },
  };
}
const scope = (f, client, work) =>
  client.consistency.withExclusiveScope(f.scope, f.scopeHash, work);

test(
  "native guard persists and verifies prepared and completed aggregate journal records",
  { timeout: 60000 },
  async (t) => {
    const namespace = {
      prefix: "aggregate/",
      evidenceRef: "synthetic:aggregate-journal",
    };
    const f = await fixture(t, {
      config(config) {
        const resource = {
          role: "aggregate-store",
          resourceId: config.source.resourceId,
          namespace,
        };
        config.resources.push(resource);
        config.resources.sort((a, b) => a.role.localeCompare(b.role));
        config.r2.push({ ...resource, bucket: "SOURCE" });
      },
    });
    let loseCommit = true,
      commitCalls = 0;
    const client = adapter(f, {
      ...f.service,
      async commitMutation(input) {
        commitCalls++;
        const result = await f.service.commitMutation(input);
        if (loseCommit) {
          loseCommit = false;
          throw Error("synthetic lost receipt response");
        }
        return result;
      },
    });
    const store = built.api.createGuardedR2AggregateStore({
      bucket: f.sourceBucket(),
      resourceId: f.config.source.resourceId,
      prefix: namespace.prefix,
      evidenceRef: namespace.evidenceRef,
      maxRecordBytes: 65536,
      writes: client.writes,
    });
    const preparedBody = {
      format: "unnc-production-backup-prepared-v1",
      phase: "core-prepared",
      operationId: f.operationId,
      sourceRevision: "c".repeat(40),
      scopeHash: f.scopeHash,
      snapshotSha256: f.request.snapshotSha256,
      core: { synthetic: true },
      grantsProductionAdmission: false,
    };
    const prepared = f.encode({
      ...preparedBody,
      preparedSha256: hash(f.encode(preparedBody)),
    });
    const completedBody = {
      format: "unnc-production-backup-aggregate-v1",
      operationId: f.operationId,
      sourceRevision: preparedBody.sourceRevision,
      scopeHash: f.scopeHash,
      snapshotSha256: f.request.snapshotSha256,
      core: preparedBody.core,
      application: { synthetic: true },
      grantsProductionAdmission: false,
    };
    const completed = f.encode({
      ...completedBody,
      aggregateSha256: hash(f.encode(completedBody)),
    });
    await scope(f, client, async (native) => {
      const descriptor = (phase, previousSha, next) => {
        const requestHash = hash(
          f.encode({ previousSha, nextSha: hash(next) }),
        );
        return {
          writeId: `aggregate:${phase}:${f.operationId}`,
          resourceId: store.identity.resourceId,
          namespace: store.identity.namespace,
          condition: "cas",
          requestHash,
        };
      };
      const write = (phase, previousSha, next) =>
        native.mutate(descriptor(phase, previousSha, next), () =>
          store.compareAndSwap(f.operationId, previousSha, next),
        );
      let unauthorized = 0;
      await assert.rejects(
        native.mutate(
          {
            ...descriptor("prepared", null, prepared),
            writeId: `arbitrary:${f.operationId}`,
          },
          async () => {
            unauthorized++;
          },
        ),
        code("INVALID_PORT"),
      );
      assert.equal(unauthorized, 0);
      await assert.rejects(
        write("prepared", null, prepared),
        /synthetic lost receipt response/,
      );
      assert.equal(
        (await native.readMutation(descriptor("prepared", null, prepared)))
          .outcome,
        "applied",
      );
      assert.deepEqual(await store.read(f.operationId), prepared);
      assert.equal(
        (await write("complete", hash(prepared), completed)).receipt.outcome,
        "applied",
      );
      assert.deepEqual(await store.read(f.operationId), completed);
      assert.equal(
        await store.compareAndSwap(f.operationId, null, completed),
        "conflict",
      );
      assert.equal(
        commitCalls,
        2,
        "lost response must not redispatch the R2 mutation",
      );
    });
  },
);

test(
  "native guard independently verifies encrypted backup and streamed restored original",
  { timeout: 60000 },
  async (t) => {
    const bytes = new Uint8Array(1024 * 1024 + 23).fill(71),
      keyBytes = new Uint8Array(32).fill(23);
    const original = {
      ownerId: id(),
      originalId: id(),
      byteLength: bytes.length,
      serverSha256: hash(bytes),
    };
    const key = `original/${original.ownerId}/${original.originalId}`,
      backupScope = "synthetic-closed-scope",
      backupRef = `synthetic-original-backup/${id()}`;
    const f = await fixture(t, {
      config(config) {
        config.originalVerifier = {
          original,
          scope: backupScope,
          ref: backupRef,
          key: [...keyBytes],
          resourceId: config.target.resourceId,
          namespace: config.resources.find((r) => r.role === "target-originals")
            .namespace,
        };
      },
    });
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    const sealer = built.api.createWebCryptoBackupSealer({
      key: cryptoKey,
      limits: {
        maxPlaintextBytes: 2097152,
        maxCiphertextBytes: 2098176,
        maxAadBytes: 4096,
      },
    });
    const repository = {
      async read(ref) {
        const o = await f.sourceBucket().get(ref);
        if (!o) return null;
        const v = await o.json();
        return {
          metadata: v.metadata,
          ciphertext: Uint8Array.from(v.ciphertext),
        };
      },
      async put(ref, record) {
        await f.sourceBucket().put(
          ref,
          JSON.stringify({
            metadata: record.metadata,
            ciphertext: [...record.ciphertext],
          }),
        );
      },
    };
    const metadata = {
      http: {
        contentType: "application/octet-stream",
        cacheControl: "private, no-store",
      },
      custom: {},
    };
    const source = new built.api.R2LargeUploadStorage({
      async get(requested, options) {
        if (requested !== key) return null;
        const part = options?.range
          ? bytes.subarray(
              options.range.offset,
              options.range.offset + options.range.length,
            )
          : bytes;
        return {
          size: bytes.length,
          version: "synthetic-source-version",
          httpMetadata: metadata.http,
          customMetadata: metadata.custom,
          body: new ReadableStream({
            start(c) {
              c.enqueue(part);
              c.close();
            },
          }),
        };
      },
    });
    const backup = {
      scope: backupScope,
      ref: backupRef,
      repository,
      crypto: sealer,
      gate: { run: (work) => work() },
    };
    await built.api.captureLargeOriginal(backup, source, original, metadata);
    let loseCommit = true,
      writes = 0;
    const client = adapter(f, {
      ...f.service,
      async commitMutation(input) {
        const result = await f.service.commitMutation(input);
        if (loseCommit) {
          loseCommit = false;
          throw Error("synthetic lost original receipt");
        }
        return result;
      },
    });
    const resource = f.resources.find((r) => r.role === "target-originals"),
      requestHash = hash(f.encode({ key, sha256: original.serverSha256 }));
    const write = {
      writeId: `restore-large-original:${requestHash}`,
      resourceId: resource.resourceId,
      namespace: resource.namespace,
      requestHash,
      condition: "create-only",
    };
    const target = {
      get: f.targetBucket().get.bind(f.targetBucket()),
      head: f.targetBucket().head.bind(f.targetBucket()),
      async put(name, stream, options) {
        writes++;
        return f
          .targetBucket()
          .put(name, await new Response(stream).arrayBuffer(), options);
      },
    };
    const previous = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      await scope(f, client, async (native) => {
        await assert.rejects(
          native.mutate(write, () =>
            built.api.restoreLargeOriginal(
              { ...backup, gate: nativeGate(native) },
              target,
              original,
            ),
          ),
          /synthetic lost original receipt/,
        );
        assert.equal((await native.readMutation(write)).outcome, "applied");
        assert.equal(writes, 1);
        assert.equal(
          hash(
            new Uint8Array(
              await (await f.targetBucket().get(key)).arrayBuffer(),
            ),
          ),
          original.serverSha256,
        );
      });
    } finally {
      globalThis.FixedLengthStream = previous;
    }
  },
);

test(
  "native client prepares a durable D1 intent before actual restore, independently commits, and cold-reads the receipt",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { enableD1: true }),
      client = adapter(f),
      write = d1Write(f);
    let callbacks = 0,
      mutationId,
      leaseId,
      committed;
    const sourceBefore = wireImage(await f.createD1Port("source").capture());
    assert.deepEqual(sourceBefore, wireImage(f.sourceImage));
    for (const entry of f.objects) {
      const object = await f.sourceBucket().get(entry.key);
      assert.ok(object);
      assert.deepEqual(new Uint8Array(await object.arrayBuffer()), entry.bytes);
    }
    const result = await scope(f, client, async (native) => {
      const gate = nativeGate(native);
      committed = await native.mutate(write, async () => {
        callbacks++;
        const records = await f.inspect(),
          mutations = recordsWithPrefix(records, "mutation:");
        assert.equal(mutations.length, 1);
        const pending = mutations[0];
        mutationId = pending.mutationId;
        leaseId = pending.leaseId;
        assert.equal(pending.state, "pending");
        assert.equal(pending.receipt, null);
        assert.equal(pending.effect.kind, "d1");
        assert.equal(
          pending.effect.sha256,
          hash(f.encode(pending.effect.value)),
        );
        assert.deepEqual(pending.effect.value, {
          format: "unnc-native-d1-restore-intent-v1",
          operationId: f.operationId,
          scopeHash: f.scopeHash,
          ...write,
          sourceResourceId: f.resources.find(
            (r) => r.role === "source-database",
          ).resourceId,
          snapshotSha256: f.request.snapshotSha256,
          beforeSnapshotSha256: hash(
            f.encode({ schema: [], tables: [], foreignKeyViolations: 0 }),
          ),
          epoch: f.epoch,
        });
        assert.equal(
          (await f.createD1Port("target").capture(gate)).tables.length,
          0,
          "actual target remains empty until the persisted intent is observed",
        );
        await f.createD1Port("target").restore(f.sourceImage, gate);
        return "actual synthetic D1 restored";
      });
      assert.equal(committed.value, "actual synthetic D1 restored");
      assert.equal(committed.receipt.outcome, "applied");
      assert.equal(committed.receipt.beforeSequence, 0);
      assert.equal(committed.receipt.afterSequence, 1);
      assert.equal(committed.receipt.leaseId, leaseId);
      assert.deepEqual(await native.readMutation(write), committed.receipt);
      assert.deepEqual(
        wireImage(await f.createD1Port("target").capture(gate)),
        wireImage(f.sourceImage),
      );
      assert.equal(
        (
          await f
            .targetDb()
            .prepare(
              "SELECT hex(payload) AS blob FROM synthetic_parent WHERE id=1",
            )
            .first()
        ).blob,
        "00FF8009",
      );
      assert.equal(
        (await f.targetDb().prepare("PRAGMA foreign_key_check").all()).results
          .length,
        0,
      );
      await f.restart();
      assert.deepEqual(await native.readMutation(write), committed.receipt);
      const persisted = record(await f.inspect(), `mutation:${mutationId}`);
      assert.equal(persisted.state, "terminal");
      assert.deepEqual(persisted.receipt, committed.receipt);
      assert.deepEqual(
        wireImage(await f.createD1Port("target").capture(gate)),
        wireImage(f.sourceImage),
      );
      return committed.value;
    });
    assert.equal(result, "actual synthetic D1 restored");
    assert.equal(callbacks, 1);
    assert.equal((await f.rpc("readRelease", leaseId)).state, "released");
    assert.deepEqual(
      wireImage(await f.createD1Port("source").capture()),
      sourceBefore,
    );
    assert.equal((await f.targetBucket().list()).objects.length, 0);
  },
);

test(
  "missing preparation, unsupported roles and contaminated actual D1 intent reject before callback",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, {
      enableD1: true,
      config(config) {
        config.resources.push({
          role: "aggregate-store",
          resourceId: config.target.resourceId,
          namespace: {
            prefix: "aggregate/",
            evidenceRef: "synthetic:unsupported-aggregate-store",
          },
        });
        config.resources.sort((a, b) => a.role.localeCompare(b.role));
      },
    });
    let callbacks = 0,
      begins = 0;
    const service = {
      ...f.service,
      async beginMutation(input) {
        begins++;
        return f.service.beginMutation(input);
      },
    };
    const missingPreparation = { ...service };
    delete missingPreparation.prepareD1Restore;
    await scope(f, adapter(f, missingPreparation), async (native) => {
      await assert.rejects(
        native.mutate(d1Write(f), async () => callbacks++),
        code("INVALID_PORT"),
      );
    });
    await scope(f, adapter(f, service), async (native) => {
      for (const role of [
        "source-database",
        "target-originals",
        "target-clean",
        "aggregate-store",
      ]) {
        const resource = f.resources.find((r) => r.role === role);
        assert.ok(resource, `fixed synthetic server resource ${role}`);
        const requestHash = hash(f.encode([role, "unsupported actual role"]));
        await assert.rejects(
          native.mutate(
            {
              writeId: `restore-database:${requestHash}`,
              resourceId: resource.resourceId,
              namespace: resource.namespace,
              requestHash,
              condition: "create-only",
            },
            async () => callbacks++,
          ),
          code("INVALID_PORT"),
        );
      }
    });
    assert.equal(callbacks, 0);
    assert.equal(begins, 0);
    assert.equal(recordsWithPrefix(await f.inspect(), "mutation:").length, 0);
    assert.equal((await f.createD1Port("target").capture()).tables.length, 0);
    assert.equal((await f.targetBucket().list()).objects.length, 0);
    // Alter only the actual preparation response. A recomputed transport hash
    // cannot make an extra field or foreign scope authoritative.
    for (const contamination of [
      {
        name: "extra intent field",
        expected: "CAPTURE_INCOMPLETE",
        change(intent) {
          return { ...intent, syntheticExtra: true };
        },
      },
      {
        name: "foreign scope with matching new response hash",
        expected: "ARTIFACT_MISMATCH",
        change(intent) {
          return {
            ...intent,
            scopeHash: hash(f.encode("synthetic foreign scope")),
          };
        },
      },
    ]) {
      const actual = await fixture(t, { enableD1: true });
      let prepared;
      const strictClient = adapter(actual, {
        ...actual.service,
        async prepareD1Restore(input) {
          prepared = await actual.service.prepareD1Restore(input);
          const intent = contamination.change(prepared.intent);
          return {
            ...prepared,
            intent,
            intentSha256: hash(actual.encode(intent)),
          };
        },
      });
      await assert.rejects(
        scope(actual, strictClient, (native) =>
          native.mutate(d1Write(actual), async () => callbacks++),
        ),
        code(contamination.expected),
        contamination.name,
      );
      const pending = recordsWithPrefix(await actual.inspect(), "mutation:");
      assert.equal(pending.length, 1);
      assert.equal(pending[0].state, "pending");
      assert.deepEqual(pending[0].effect.value, prepared.intent);
      assert.equal(pending[0].receipt, null);
      assert.equal(
        (await actual.createD1Port("target").capture()).tables.length,
        0,
      );
      assert.equal((await actual.targetBucket().list()).objects.length, 0);
      assert.equal(callbacks, 0);
    }
  },
);

test(
  "lost actual D1 preparation ACK dispatches no callback and its cold persistent intent refuses replay or release",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { enableD1: true }),
      lostAck = Error("Synthetic actual persisted D1 preparation ACK lost");
    let callbacks = 0,
      preparations = 0,
      prepared,
      prepareInput;
    const client = adapter(f, {
      ...f.service,
      async prepareD1Restore(input) {
        preparations++;
        prepareInput = input;
        prepared = await f.service.prepareD1Restore(input);
        throw lostAck;
      },
    });
    const attempt = () =>
      scope(f, client, (native) =>
        native.mutate(d1Write(f), async () => callbacks++),
      );
    await assert.rejects(attempt(), sameError(lostAck));
    assert.equal(callbacks, 0);
    assert.equal(preparations, 1);
    assert.equal(prepared.intentSha256, hash(f.encode(prepared.intent)));
    const pending = record(
      await f.inspect(),
      `mutation:${prepareInput.mutationId}`,
    );
    assert.equal(pending.state, "pending");
    assert.equal(pending.receipt, null);
    assert.equal(pending.effect.kind, "d1");
    assert.deepEqual(pending.effect.value, prepared.intent);
    assert.equal(Object.hasOwn(pending, "expiresAt"), false);
    assert.equal((await f.createD1Port("target").capture()).tables.length, 0);
    await f.restart();
    await assert.rejects(attempt(), code("CAPTURE_INCOMPLETE"));
    await assert.rejects(
      f.rpc("prepareD1Restore", prepareInput),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("release", prepareInput.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.rpc("readMutationStatus", prepareInput), {
      state: "pending",
      receipt: null,
      effectKind: "d1",
    });
    assert.equal(
      (await f.rpc("readRelease", prepareInput.leaseId)).state,
      "held",
    );
    assert.equal(callbacks, 0);
    assert.equal(preparations, 2);
    assert.equal(recordsWithPrefix(await f.inspect(), "mutation:").length, 1);
    assert.equal((await f.createD1Port("target").capture()).tables.length, 0);
  },
);

test(
  "actual released lookup recovers a lost release ACK, preserves the business error, and uses a fresh acquisition",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t),
      businessError = Error("Synthetic original business failure"),
      lostAck = Error("Synthetic actual release ACK lost"),
      acquisitions = [];
    let releases = 0,
      lookups = 0;
    const client = adapter(f, {
      ...f.service,
      async acquire(input) {
        const result = await f.service.acquire(input);
        acquisitions.push(result);
        return result;
      },
      async release(leaseId) {
        await f.service.release(leaseId);
        if (++releases === 1) throw lostAck;
      },
      async readRelease(leaseId) {
        lookups++;
        return f.service.readRelease(leaseId);
      },
    });
    await assert.rejects(
      scope(f, client, async () => {
        throw businessError;
      }),
      sameError(businessError),
    );
    const prior = acquisitions[0];
    assert.equal(lookups, 1);
    assert.equal((await f.rpc("readRelease", prior.leaseId)).state, "released");
    assert.equal(
      await scope(f, client, async () => "fresh scope"),
      "fresh scope",
    );
    assert.equal(acquisitions.length, 2);
    assert.notEqual(acquisitions[1].acquireId, prior.acquireId);
    assert.notEqual(acquisitions[1].leaseId, prior.leaseId);
    for (const lease of acquisitions)
      assert.equal(
        (await f.rpc("readRelease", lease.leaseId)).state,
        "released",
      );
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
    const records = await f.inspect();
    assert.equal(recordsWithPrefix(records, "lease:").length, 2);
    assert.equal(recordsWithPrefix(records, "mutation:").length, 0);
    assert.equal(record(records, "group").mode, "open");
  },
);

test(
  "lost release and lookup ACKs resolve the actual cold released state before a subsequent fresh acquisition",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t),
      releaseAck = Error("Synthetic actual release ACK lost before lookup"),
      lookupAck = Error("Synthetic actual released lookup ACK lost"),
      acquisitions = [],
      trace = [];
    let releases = 0,
      lookups = 0,
      callbacks = 0;
    const client = adapter(f, {
      ...f.service,
      async acquire(input) {
        trace.push({ method: "acquire", acquireId: input.acquireId });
        const result = await f.service.acquire(input);
        acquisitions.push(result);
        return result;
      },
      async release(leaseId) {
        await f.service.release(leaseId);
        trace.push({ method: "release", leaseId });
        if (++releases === 1) throw releaseAck;
      },
      async readRelease(leaseId) {
        const result = await f.service.readRelease(leaseId);
        trace.push({ method: "readRelease", leaseId, state: result.state });
        if (++lookups === 1) throw lookupAck;
        return result;
      },
    });
    await assert.rejects(
      scope(f, client, async () => ++callbacks),
      sameError(releaseAck),
    );
    assert.equal(acquisitions.length, 1);
    const prior = acquisitions[0];
    assert.equal((await f.rpc("readRelease", prior.leaseId)).state, "released");
    await f.restart();
    const boundary = trace.length;
    assert.equal(await scope(f, client, async () => ++callbacks), 2);
    assert.deepEqual(trace[boundary], {
      method: "readRelease",
      leaseId: prior.leaseId,
      state: "released",
    });
    assert.equal(trace[boundary + 1].method, "acquire");
    assert.notEqual(trace[boundary + 1].acquireId, prior.acquireId);
    assert.equal(lookups, 2);
    assert.equal(acquisitions.length, 2);
    assert.notEqual(acquisitions[1].leaseId, prior.leaseId);
    assert.equal(callbacks, 2);
    const leases = recordsWithPrefix(await f.inspect(), "lease:");
    assert.equal(leases.length, 2);
    assert.equal(
      leases.every((lease) => lease.state === "released"),
      true,
    );
    assert.equal(record(await f.inspect(), "group").mode, "open");
  },
);

test(
  "actual partial D1 restore through the native client remains pending across restart with one callback and no repair, replay or release",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { enableD1: true }),
      client = adapter(f),
      write = d1Write(f);
    let callbacks = 0,
      batches = 0;
    const target = f.targetDb(),
      partialDb = {
        prepare: target.prepare.bind(target),
        async batch(statements) {
          batches++;
          // Perform a real prefix of the existing adapter batch, then lose IO.
          await target.batch(statements.slice(0, 2));
          throw Error("Synthetic actual partial D1 row batch failed");
        },
      };
    const attempt = () =>
      scope(f, client, (native) =>
        native.mutate(write, async () => {
          callbacks++;
          await f
            .createD1Port("target", partialDb)
            .restore(f.sourceImage, nativeGate(native));
        }),
      );
    await assert.rejects(attempt(), code("CAPTURE_INCOMPLETE"));
    assert.equal(callbacks, 1);
    assert.equal(batches, 1);
    const mutations = recordsWithPrefix(await f.inspect(), "mutation:");
    assert.equal(mutations.length, 1);
    const pending = mutations[0],
      argument = { leaseId: pending.leaseId, mutationId: pending.mutationId },
      partial = wireImage(await f.createD1Port("target").capture());
    assert.equal(pending.state, "pending");
    assert.equal(pending.effect.kind, "d1");
    assert.equal(pending.receipt, null);
    assert.equal(partial.tables.length, 3);
    assert.equal(
      partial.tables.reduce((sum, table) => sum + table.rowCount, 0),
      1,
    );
    assert.notDeepEqual(partial, wireImage(f.sourceImage));
    await f.restart();
    await assert.rejects(attempt(), code("CAPTURE_INCOMPLETE"));
    await assert.rejects(
      f.rpc("prepareD1Restore", argument),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("reconcileMutation", argument),
      code("CAPTURE_INCOMPLETE"),
    );
    await assert.rejects(
      f.rpc("release", pending.leaseId),
      code("CAPTURE_INCOMPLETE"),
    );
    assert.deepEqual(await f.rpc("readMutationStatus", argument), {
      state: "pending",
      receipt: null,
      effectKind: "d1",
    });
    assert.equal(
      await f.rpc("readMutation", { leaseId: pending.leaseId, write }),
      null,
    );
    assert.equal((await f.rpc("readRelease", pending.leaseId)).state, "held");
    assert.deepEqual(
      wireImage(await f.createD1Port("target").capture()),
      partial,
    );
    assert.equal(callbacks, 1);
    assert.equal(batches, 1);
    assert.equal(recordsWithPrefix(await f.inspect(), "mutation:").length, 1);
    assert.equal(Object.hasOwn(pending, "expiresAt"), false);
  },
);

test(
  "a malformed actual release ACK stays a safety refusal and only a later strict terminal lookup admits a fresh acquisition",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t),
      unsafeAck = new built.api.ProductionBackupError("ARTIFACT_MISMATCH"),
      originalFailure = Error("Synthetic business failure before unsafe ACK"),
      acquisitions = [],
      trace = [];
    let releases = 0,
      lookups = 0;
    const client = adapter(f, {
      ...f.service,
      async acquire(input) {
        trace.push({ method: "acquire", acquireId: input.acquireId });
        const result = await f.service.acquire(input);
        acquisitions.push(result);
        return result;
      },
      async release(leaseId) {
        await f.service.release(leaseId);
        if (++releases === 1) throw unsafeAck;
      },
      async readRelease(leaseId) {
        lookups++;
        const result = await f.service.readRelease(leaseId);
        trace.push({ method: "readRelease", leaseId, state: result.state });
        return result;
      },
    });
    await assert.rejects(
      scope(f, client, async () => {
        throw originalFailure;
      }),
      sameError(unsafeAck),
    );
    assert.equal(
      lookups,
      0,
      "a typed safety refusal cannot be resolved into success in the same scope",
    );
    assert.equal(acquisitions.length, 1);
    const prior = acquisitions[0];
    assert.equal((await f.rpc("readRelease", prior.leaseId)).state, "released");
    await f.restart();
    const boundary = trace.length;
    assert.equal(
      await scope(f, client, async () => "strict recovery"),
      "strict recovery",
    );
    assert.deepEqual(trace[boundary], {
      method: "readRelease",
      leaseId: prior.leaseId,
      state: "released",
    });
    assert.equal(trace[boundary + 1].method, "acquire");
    assert.equal(lookups, 1);
    assert.equal(acquisitions.length, 2);
    assert.notEqual(acquisitions[1].acquireId, prior.acquireId);
    assert.notEqual(acquisitions[1].leaseId, prior.leaseId);
    assert.equal((await f.rpc("readRelease", prior.leaseId)).state, "released");

    // Each response below comes from an already completed physical release.
    // Only its transport payload is contaminated; the service still decides.
    for (const contamination of [
      {
        name: "foreign terminal scope",
        change(value) {
          return {
            ...value,
            scopeHash: hash(f.encode("synthetic foreign release scope")),
          };
        },
      },
      {
        name: "extra terminal field",
        change(value) {
          return { ...value, syntheticExtra: true };
        },
      },
    ]) {
      const actual = await fixture(t),
        workError = Error(
          `Synthetic generic work failure: ${contamination.name}`,
        ),
        releaseError = Error(
          `Synthetic actual release ACK lost: ${contamination.name}`,
        ),
        leases = [];
      let physicalReleases = 0,
        terminalLookups = 0;
      const strictClient = adapter(actual, {
        ...actual.service,
        async acquire(input) {
          const result = await actual.service.acquire(input);
          leases.push(result);
          return result;
        },
        async release(leaseId) {
          await actual.service.release(leaseId);
          if (++physicalReleases === 1) throw releaseError;
        },
        async readRelease(leaseId) {
          const result = await actual.service.readRelease(leaseId);
          return ++terminalLookups === 1
            ? contamination.change(result)
            : result;
        },
      });
      await assert.rejects(
        scope(actual, strictClient, async () => {
          throw workError;
        }),
        code("ARTIFACT_MISMATCH"),
        contamination.name,
      );
      assert.equal(terminalLookups, 1);
      assert.equal(leases.length, 1);
      assert.equal(
        (await actual.rpc("readRelease", leases[0].leaseId)).state,
        "released",
      );
      assert.equal(
        await scope(actual, strictClient, async () => "validated later"),
        "validated later",
      );
      assert.equal(terminalLookups, 2);
      assert.equal(leases.length, 2);
      assert.notEqual(leases[1].acquireId, leases[0].acquireId);
      assert.notEqual(leases[1].leaseId, leases[0].leaseId);
      assert.equal(record(await actual.inspect(), "group").mode, "open");
    }
  },
);
