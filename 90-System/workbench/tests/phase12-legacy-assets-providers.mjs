// Synthetic all-writer RPC protocol only: disposable SQLite/R2 and ephemeral keys.
// This fixture is not a deployed guard service or proof of provider-wide exclusion.
import { after, test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase12-providers-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-legacy-assets-providers.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "providers.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "providers.mjs")));
const test = (name, work) => nodeTest(name, { timeout: 20000 }, work);
const canonical = api.productionBackupCanonicalJson;
const encode = (value) => new TextEncoder().encode(canonical(value));
const decode = (value) => JSON.parse(new TextDecoder().decode(value));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const id = () => crypto.randomUUID();
const fail = (code) => {
  throw new api.ProductionBackupError(code);
};
const reject = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    return true;
  });
const invalid = (work, code = "INVALID_PORT") =>
  assert.throws(work, (error) => {
    assert.equal(error.code, code);
    return true;
  });
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const cryptoLimits = {
  maxPlaintextBytes: 8192,
  maxCiphertextBytes: 16384,
  maxAadBytes: 8192,
};
const key = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
const otherKey = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
assert.equal(key.extractable, false);
const encryption = api.createExistingKeyLegacyAssetsCrypto({
  nonextractableKey: key,
  limits: cryptoLimits,
});
const otherEncryption = api.createExistingKeyLegacyAssetsCrypto({
  nonextractableKey: otherKey,
  limits: cryptoLimits,
});
const artifactMetadata = (
  ciphertext,
  plaintext = encode("synthetic plaintext"),
  aad = encode("synthetic AAD"),
) => ({
  format: "unnc-protected-backup-v1",
  ciphertextSha256: hash(ciphertext),
  ciphertextBytes: ciphertext.byteLength,
  plaintextSha256: hash(plaintext),
  plaintextBytes: plaintext.byteLength,
  aadSha256: hash(aad),
});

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
async function observation(bucket, keyName) {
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

// Native state, intents and receipts are stored in SQLite before/after real R2
// calls. Terminal outcomes come from an independent bucket GET, never the
// callback's return value. All resources and rows below are synthetic only.
async function fixture(t) {
  const serial = id();
  const counters = {
    outbound: 0,
    puts: 0,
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
    CREATE TABLE effects(mutation_id TEXT PRIMARY KEY REFERENCES mutations(id),descriptor BLOB NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE releases(lease_id TEXT PRIMARY KEY,record BLOB NOT NULL);
  `);
  const resourceId = `r2:synthetic:target:${serial}`;
  const sourceId = `r2:synthetic:source:${serial}`;
  const guardId = `sqlite:synthetic:guard:${serial}`;
  const journalNamespace = {
    prefix: "journals/",
    evidenceRef: "synthetic:journal-scope",
  };
  const repositoryNamespace = {
    prefix: "backups/",
    evidenceRef: "synthetic:protected-artifact-scope",
  };
  const epoch = {
    state: "closed",
    revision: id(),
    manifestHash: hash(encode([serial, "closed epoch"])),
    deploymentRevision: "phase12_synthetic_only",
  };
  for (const [name, value] of [
    ["epoch", epoch],
    ["generation", { revision: "synthetic-generation:1" }],
  ]) {
    const bytes = encode(value);
    sql
      .prepare("INSERT INTO control VALUES(?,?,?)")
      .run(name, bytes, hash(bytes));
  }
  const resources = [
    {
      role: "source-assets",
      resourceId: sourceId,
      namespace: {
        prefix: "original/",
        evidenceRef: "synthetic:source-original",
      },
    },
    {
      role: "target-assets",
      resourceId,
      namespace: { prefix: "assets/", evidenceRef: "synthetic:target-assets" },
    },
    { role: "artifact-repository", resourceId, namespace: repositoryNamespace },
    { role: "operation-store", resourceId, namespace: journalNamespace },
    { role: "native-fence", resourceId: guardId, namespace: null },
    {
      role: "source-d1",
      resourceId: `d1:synthetic:source:${serial}`,
      namespace: null,
    },
    {
      role: "source-original",
      resourceId: sourceId,
      namespace: {
        prefix: "original/",
        evidenceRef: "synthetic:source-original",
      },
    },
    {
      role: "source-clean",
      resourceId: sourceId,
      namespace: { prefix: "clean/", evidenceRef: "synthetic:source-clean" },
    },
    {
      role: "target-d1",
      resourceId: `d1:synthetic:target:${serial}`,
      namespace: null,
    },
    {
      role: "target-original",
      resourceId,
      namespace: {
        prefix: "original/",
        evidenceRef: "synthetic:target-original",
      },
    },
    {
      role: "target-clean",
      resourceId,
      namespace: { prefix: "clean/", evidenceRef: "synthetic:target-clean" },
    },
  ];
  const operationId = id();
  const artifactRef = `backups/${operationId}.protected`;
  const scope = {
    format: "unnc-legacy-assets-producer-scope-v1",
    operationId,
    snapshotSha256: hash(encode([serial, "snapshot"])),
    artifactRef,
    source: {
      resourceId: sourceId,
      namespace: resources[0].namespace,
      version: "synthetic-source-label",
    },
    target: {
      resourceId,
      namespace: resources[1].namespace,
      version: "synthetic-target-label",
    },
    repository: { resourceId, namespace: repositoryNamespace },
    epoch,
    resources,
  };
  const scopeHash = hash(encode(scope));
  const sourceAnchor = {
    kind: "native-inventory-generation",
    revision: "synthetic-generation:1",
    evidenceRef: "synthetic:sqlite-held-all-writer-protocol",
  };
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
      assert.equal(request.artifactRef, artifactRef);
      assert.equal(effect.key, request.artifactRef);
      assert.equal(effect.condition, "create-only");
      assert.equal(effect.previousSha256, null);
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
    } else if (effect.namespace.prefix === scope.target.namespace.prefix) {
      assert.deepEqual(Object.keys(request).sort(), ["bytes", "key", "sha256"]);
      assert.equal(effect.key, scope.target.namespace.prefix + request.key);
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
    const actual = await observation(storage(effect), effect.key);
    let outcome;
    if (
      canonical(afterObservation(actual?.value) ?? null) ===
      canonical(effect.after)
    )
      outcome = "applied";
    else if (canonical(actual?.value ?? null) === canonical(effect.before))
      outcome = "conflict";
    else fail("CAPTURE_INCOMPLETE");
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
      assert.equal(input.scopeHash, hash(encode(input.scope)));
      assert.deepEqual(input.scope, scope);
      assert.deepEqual(input.scope.epoch, control("epoch"));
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
          scopeHash: input.scopeHash,
          operationId: input.scope.operationId,
          leaseId,
          state: "held",
          sequence: 0,
          storeResourceId: guardId,
          sourceAnchor: {
            ...sourceAnchor,
            revision: control("generation").revision,
          },
        };
      const bytes = encode(state);
      sql
        .prepare("INSERT INTO lease VALUES(1,?,?,?,?,?)")
        .run(input.acquireId, leaseId, encode(input.scope), bytes, hash(bytes));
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
      const before = await observation(storage(effect), effect.key);
      assert.deepEqual(before?.value ?? null, effect.before);
      assert.equal(before?.value.sha256 ?? null, effect.previousSha256);
      sql
        .prepare("INSERT INTO effects VALUES(?,?,?)")
        .run(input.mutationId, encode(effect), input.effectSha256);
      counters.registrations++;
      lose("registerLost");
      return { mutationId: input.mutationId, effectSha256: input.effectSha256 };
    },
    async commitMutation(input) {
      counters.commits++;
      const result = await terminal(input.leaseId, input.mutationId);
      lose("commitLost");
      if (take("badReceipt"))
        return {
          ...result,
          receipt: { ...result.receipt, requestHash: "f".repeat(64) },
        };
      return result;
    },
    async readMutation(input) {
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
  const adapter = createAdapter();
  const baseStoreConfig = {
    bucket,
    resourceId,
    prefix: journalNamespace.prefix,
    artifactPrefix: "backups/",
    evidenceRef: journalNamespace.evidenceRef,
    maxRecordBytes: 8192,
  };
  const store = api.createR2LegacyAssetsOperationStore(baseStoreConfig);
  const guardedStore = api.createR2LegacyAssetsOperationStore({
    ...baseStoreConfig,
    writes: adapter.writes,
  });
  function operation(phase = "reserved", overrides = {}) {
    return encode({
      format: "unnc-legacy-assets-producer-operation-v1",
      operationId,
      scopeHash,
      sourceAnchorSha256: hash(encode(sourceAnchor)),
      phase,
      ...(phase === "reserved"
        ? {}
        : { artifact: artifactMetadata(new Uint8Array([1, 2, 3])) }),
      ...overrides,
    });
  }
  function owner(phase = "reserved", overrides = {}) {
    return encode({
      format: "unnc-legacy-assets-producer-artifact-owner-v1",
      operationId,
      scopeHash,
      sourceAnchorSha256: hash(encode(sourceAnchor)),
      phase,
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
  const nativeWrite = (
    writeId = "synthetic-native-operation",
    resource = resourceId,
    namespace = journalNamespace,
    request = {
      operationId,
      previousSha256: null,
      nextSha256: hash(operation()),
    },
  ) => ({
    writeId,
    resourceId: resource,
    namespace,
    requestHash: hash(encode(request)),
    condition: "cas",
  });
  function rewriteFence(transform) {
    const { row, state } = held();
    const bytes = encode(transform(state));
    sql
      .prepare("UPDATE lease SET record=?,sha256=? WHERE lease_id=?")
      .run(bytes, hash(bytes), row.lease_id);
  }
  const rawTarget = bucketView(bucket, {
    async put(...args) {
      counters.puts++;
      return bucket.put(...args);
    },
  });
  return {
    bucket,
    sourceBucket,
    sql,
    counters,
    flags,
    scope,
    scopeHash,
    resourceId,
    guardId,
    artifactRef,
    operationId,
    journalNamespace,
    repositoryNamespace,
    sourceAnchor,
    service,
    adapter,
    createAdapter,
    store,
    guardedStore,
    baseStoreConfig,
    operation,
    owner,
    physicalOperation,
    physicalOwner,
    rawOptions,
    nativeWrite,
    rewriteFence,
    rawTarget,
  };
}

test("R2 operation and exact-reference owner CAS persist canonical bytes and advance phases", async (t) => {
  const f = await fixture(t),
    reserved = f.operation(),
    artifact = f.operation("artifact_persisted"),
    complete = f.operation("complete");
  assert.equal(await f.store.read(f.operationId), null);
  assert.equal(
    await f.store.compareAndSwap(f.operationId, null, reserved),
    "applied",
  );
  assert.deepEqual(await f.store.read(f.operationId), reserved);
  assert.equal(
    await f.store.compareAndSwap(f.operationId, hash(reserved), artifact),
    "applied",
  );
  assert.equal(
    await f.store.compareAndSwap(f.operationId, hash(artifact), complete),
    "applied",
  );
  assert.deepEqual(
    (await observation(f.bucket, f.physicalOperation())).bytes,
    complete,
  );
  const owner = f.owner(),
    finalOwner = f.owner("complete");
  assert.equal(
    await f.store.compareAndSwapArtifactOwner(f.artifactRef, null, owner),
    "applied",
  );
  assert.equal(
    await f.store.compareAndSwapArtifactOwner(
      f.artifactRef,
      hash(owner),
      finalOwner,
    ),
    "applied",
  );
  assert.deepEqual(await f.store.readArtifactOwner(f.artifactRef), finalOwner);
  assert.deepEqual(
    (await observation(f.bucket, f.physicalOwner())).bytes,
    finalOwner,
  );
  assert.equal(await f.store.readArtifactOwner(`${f.artifactRef}.other`), null);
});

test("actual R2 conditional create and ETag update races return conflict without replacing the winner", async (t) => {
  const f = await fixture(t),
    desired = f.operation(),
    keyName = f.physicalOperation();
  const winner = f.operation("reserved", { scopeHash: "a".repeat(64) });
  let calls = 0;
  const raced = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    bucket: bucketView(f.bucket, {
      async put(keyName, bytes, options) {
        calls++;
        assert.deepEqual(options.onlyIf, { etagDoesNotMatch: "*" });
        await f.bucket.put(
          keyName,
          winner,
          f.rawOptions("operation", f.operationId, winner),
        );
        return f.bucket.put(keyName, bytes, options);
      },
    }),
  });
  assert.equal(
    await raced.compareAndSwap(f.operationId, null, desired),
    "conflict",
  );
  assert.equal(calls, 1);
  assert.deepEqual((await observation(f.bucket, keyName)).bytes, winner);
  await f.bucket.put(
    keyName,
    desired,
    f.rawOptions("operation", f.operationId, desired),
  );
  const old = await observation(f.bucket, keyName),
    desiredNext = f.operation("artifact_persisted");
  const updateWinner = f.operation("artifact_persisted", {
    artifact: {
      ...decode(desiredNext).artifact,
      plaintextSha256: "b".repeat(64),
    },
  });
  const updateRaced = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    bucket: bucketView(f.bucket, {
      async put(keyName, bytes, options) {
        assert.deepEqual(options.onlyIf, { etagMatches: old.object.etag });
        await f.bucket.put(
          keyName,
          updateWinner,
          f.rawOptions("operation", f.operationId, updateWinner),
        );
        return f.bucket.put(keyName, bytes, options);
      },
    }),
  });
  assert.equal(
    await updateRaced.compareAndSwap(f.operationId, hash(desired), desiredNext),
    "conflict",
  );
  assert.deepEqual((await observation(f.bucket, keyName)).bytes, updateWinner);
  assert.equal(
    await f.store.compareAndSwap(f.operationId, hash(desired), desiredNext),
    "conflict",
  );
});

test("journal reads reject forged metadata, logical IDs, noncanonical payloads and private HTTP drift", async (t) => {
  const f = await fixture(t),
    bytes = f.operation(),
    keyName = f.physicalOperation();
  for (const custom of [
    { logicalKeySha256: "a".repeat(64) },
    { payloadSha256: "b".repeat(64) },
    { payloadBytes: "01" },
    { kind: "artifact-owner" },
    { extra: "unvalidated" },
  ]) {
    await f.bucket.put(
      keyName,
      bytes,
      f.rawOptions("operation", f.operationId, bytes, custom),
    );
    await assert.rejects(f.store.read(f.operationId), (error) =>
      ["CAPTURE_INCOMPLETE", "ARTIFACT_MISMATCH"].includes(error.code),
    );
  }
  for (const bad of [
    f.operation("reserved", { operationId: id() }),
    new TextEncoder().encode(JSON.stringify(decode(bytes), null, 2)),
    f.operation("reserved", { extra: true }),
  ]) {
    await f.bucket.put(
      keyName,
      bad,
      f.rawOptions("operation", f.operationId, bad),
    );
    await assert.rejects(f.store.read(f.operationId), (error) =>
      ["CAPTURE_INCOMPLETE", "ARTIFACT_MISMATCH"].includes(error.code),
    );
  }
  await f.bucket.put(keyName, bytes, {
    ...f.rawOptions("operation", f.operationId, bytes),
    httpMetadata: { contentType: "application/json", cacheControl: "public" },
  });
  await reject(f.store.read(f.operationId), "ARTIFACT_MISMATCH");
});

test("CAS refuses tuple changes, phase rollback/skips, owner-reference substitution and unsafe prefixes", async (t) => {
  const f = await fixture(t),
    reserved = f.operation();
  await f.store.compareAndSwap(f.operationId, null, reserved);
  for (const next of [
    f.operation("complete"),
    f.operation("reserved", { scopeHash: "c".repeat(64) }),
    f.operation("reserved", { sourceAnchorSha256: "d".repeat(64) }),
  ]) {
    await reject(
      f.store.compareAndSwap(f.operationId, hash(reserved), next),
      "ARTIFACT_MISMATCH",
    );
  }
  const artifact = f.operation("artifact_persisted");
  await f.store.compareAndSwap(f.operationId, hash(reserved), artifact);
  await reject(
    f.store.compareAndSwap(f.operationId, hash(artifact), reserved),
    "ARTIFACT_MISMATCH",
  );
  await reject(
    f.store.compareAndSwap(
      f.operationId,
      hash(artifact),
      f.operation("complete", {
        artifact: {
          ...decode(artifact).artifact,
          ciphertextSha256: "e".repeat(64),
        },
      }),
    ),
    "ARTIFACT_MISMATCH",
  );
  const owner = f.owner();
  await f.store.compareAndSwapArtifactOwner(f.artifactRef, null, owner);
  const wrongRef = `${f.artifactRef}.different`;
  const original = await observation(f.bucket, f.physicalOwner());
  await f.bucket.put(f.physicalOwner(wrongRef), original.bytes, {
    customMetadata: original.object.customMetadata,
    httpMetadata: original.object.httpMetadata,
  });
  await reject(f.store.readArtifactOwner(wrongRef), "ARTIFACT_MISMATCH");
  await reject(f.store.readArtifactOwner("original/private"), "INVALID_PORT");
  await reject(
    f.store.compareAndSwap(f.operationId, "not-a-sha", reserved),
    "INVALID_PORT",
  );
  for (const prefix of [
    "journals",
    "/journals/",
    "journals/../",
    "journals\\private/",
  ])
    invalid(() =>
      api.createR2LegacyAssetsOperationStore({ ...f.baseStoreConfig, prefix }),
    );
  assert.deepEqual(await f.store.read(f.operationId), artifact);
});

test("lost R2 put acknowledgments recover only the exact same key/bytes and never repeat a physical write", async (t) => {
  const f = await fixture(t),
    reserved = f.operation();
  let puts = 0;
  const lostStore = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    bucket: bucketView(f.bucket, {
      async put(...args) {
        puts++;
        await f.bucket.put(...args);
        throw Error("Synthetic journal put response lost");
      },
    }),
  });
  assert.equal(
    await lostStore.compareAndSwap(f.operationId, null, reserved),
    "applied",
  );
  assert.equal(puts, 1);
  assert.deepEqual(await lostStore.read(f.operationId), reserved);
  assert.equal(
    await lostStore.compareAndSwap(f.operationId, null, reserved),
    "conflict",
  );
  assert.equal(puts, 1);
  const next = f.operation("artifact_persisted"),
    other = f.operation("artifact_persisted", {
      artifact: { ...decode(next).artifact, aadSha256: "a".repeat(64) },
    });
  const corruptLostStore = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    bucket: bucketView(f.bucket, {
      async put(keyName) {
        puts++;
        await f.bucket.put(
          keyName,
          other,
          f.rawOptions("operation", f.operationId, other),
        );
        throw Error("Synthetic mismatched put acknowledgment lost");
      },
    }),
  });
  await assert.rejects(
    corruptLostStore.compareAndSwap(f.operationId, hash(reserved), next),
    /mismatched put acknowledgment lost/,
  );
  assert.deepEqual(
    (await observation(f.bucket, f.physicalOperation())).bytes,
    other,
  );
  assert.equal(puts, 2);
});

test("record bodies are bounded before allocation and while consuming the actual R2 stream", async (t) => {
  const f = await fixture(t),
    bytes = f.operation();
  const small = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    maxRecordBytes: bytes.byteLength - 1,
  });
  await reject(
    small.compareAndSwap(f.operationId, null, bytes),
    "CAPTURE_LIMIT",
  );
  assert.equal(await f.bucket.head(f.physicalOperation()), null);
  await f.store.compareAndSwap(f.operationId, null, bytes);
  await reject(small.read(f.operationId), "CAPTURE_LIMIT");
  const dishonestSize = api.createR2LegacyAssetsOperationStore({
    ...f.baseStoreConfig,
    bucket: bucketView(f.bucket, {
      async get(keyName) {
        const actual = await f.bucket.get(keyName);
        return (
          actual && {
            key: actual.key,
            etag: actual.etag,
            size: 1,
            body: actual.body,
            customMetadata: actual.customMetadata,
            httpMetadata: actual.httpMetadata,
          }
        );
      },
    }),
  });
  await reject(dishonestSize.read(f.operationId), "CAPTURE_LIMIT");
});

test("existing-key crypto requires a nonextractable AES-256 key and rejects wrong key, AAD and oversized data", async () => {
  const plaintext = encode(["synthetic private source", [0, 255, 128]]),
    aad = encode({ format: "synthetic-AAD", revision: id() });
  const ciphertext = await encryption.seal(plaintext, aad);
  assert.deepEqual(await encryption.open(ciphertext, aad), plaintext);
  await reject(otherEncryption.open(ciphertext, aad), "CAPTURE_INCOMPLETE");
  await reject(
    encryption.open(ciphertext, encode("foreign AAD")),
    "CAPTURE_INCOMPLETE",
  );
  await reject(
    encryption.seal(new Uint8Array(8193), aad),
    "CAPTURE_INCOMPLETE",
  );
  const extractable = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  invalid(() =>
    api.createExistingKeyLegacyAssetsCrypto({
      nonextractableKey: extractable,
      limits: cryptoLimits,
    }),
  );
  invalid(() =>
    api.createExistingKeyLegacyAssetsCrypto({
      nonextractableKey: { verify: true },
      limits: cryptoLimits,
    }),
  );
});

test("fixed artifact repository enforces one immutable reference and preserves actual encrypted bytes", async (t) => {
  const f = await fixture(t),
    plaintext = encode("synthetic protected original"),
    aad = encode(f.scope);
  const ciphertext = await encryption.seal(plaintext, aad),
    record = {
      ciphertext,
      metadata: artifactMetadata(ciphertext, plaintext, aad),
    };
  const repository = api.createFixedR2LegacyArtifactRepository({
    bucket: f.rawTarget,
    resourceId: f.resourceId,
    prefix: "backups/",
    evidenceRef: f.repositoryNamespace.evidenceRef,
    artifactRef: f.artifactRef,
    limits: { maxArtifactBytes: 16384, maxPlaintextBytes: 8192 },
  });
  await repository.put(f.artifactRef, record);
  await repository.put(f.artifactRef, record);
  assert.equal(f.counters.puts, 1);
  const stored = await repository.read(f.artifactRef);
  assert.deepEqual(stored, record);
  assert.deepEqual(await encryption.open(stored.ciphertext, aad), plaintext);
  invalid(() => repository.read(`${f.artifactRef}.foreign`));
  await reject(
    repository.put(`${f.artifactRef}.foreign`, record),
    "INVALID_PORT",
  );
  const resealed = await encryption.seal(plaintext, aad);
  await reject(
    repository.put(f.artifactRef, {
      ciphertext: resealed,
      metadata: artifactMetadata(resealed, plaintext, aad),
    }),
    "RESTORE_MISMATCH",
  );
  assert.equal(f.counters.puts, 1);
  assert.deepEqual(
    (await observation(f.bucket, f.artifactRef)).bytes,
    ciphertext,
  );
  await reject(
    otherEncryption.open(stored.ciphertext, aad),
    "CAPTURE_INCOMPLETE",
  );
});

test("native session persists an intent before R2 dispatch, independently verifies it and excludes a second owner", async (t) => {
  const f = await fixture(t),
    bytes = f.operation(),
    write = f.nativeWrite();
  let retained;
  await f.adapter.consistency.withExclusiveScope(
    f.scope,
    f.scopeHash,
    async (session) => {
      retained = session;
      const second = f.createAdapter();
      await reject(
        second.consistency.withExclusiveScope(f.scope, f.scopeHash, async () =>
          assert.fail("second owner entered"),
        ),
        "GATE_REVOKED",
      );
      const guarded = api.createR2LegacyAssetsOperationStore({
        ...f.baseStoreConfig,
        writes: f.adapter.writes,
        bucket: bucketView(f.bucket, {
          async put(...args) {
            const pending = f.sql
              .prepare(
                "SELECT m.status,e.descriptor FROM mutations m JOIN effects e ON e.mutation_id=m.id WHERE m.status='pending'",
              )
              .get();
            assert.equal(pending.status, "pending");
            assert.equal(decode(pending.descriptor).key, args[0]);
            return f.bucket.put(...args);
          },
        }),
      });
      const result = await session.mutate(write, () =>
        guarded.compareAndSwap(f.operationId, null, bytes),
      );
      assert.equal(result.value, "applied");
      assert.equal(result.receipt.outcome, "applied");
      assert.equal(result.receipt.beforeSequence, 0);
      assert.equal(result.receipt.afterSequence, 1);
      assert.equal(result.receipt.requestHash, write.requestHash);
      assert.deepEqual(await session.readMutation(write), result.receipt);
      assert.deepEqual(await guarded.read(f.operationId), bytes);
      const ownerBytes = f.owner(),
        ownerRequest = {
          artifactRef: f.artifactRef,
          ownerSha256: hash(ownerBytes),
        };
      const ownerWrite = f.nativeWrite(
        "owner:create",
        f.resourceId,
        f.journalNamespace,
        ownerRequest,
      );
      assert.equal(
        (
          await session.mutate(ownerWrite, () =>
            f.guardedStore.compareAndSwapArtifactOwner(
              f.artifactRef,
              null,
              ownerBytes,
            ),
          )
        ).receipt.outcome,
        "applied",
      );
      const nextOwner = f.owner("complete"),
        ownerCompleteRequest = {
          artifactRef: f.artifactRef,
          previousSha256: hash(ownerBytes),
          nextSha256: hash(nextOwner),
        };
      assert.equal(
        (
          await session.mutate(
            f.nativeWrite(
              "owner:complete",
              f.resourceId,
              f.journalNamespace,
              ownerCompleteRequest,
            ),
            () =>
              f.guardedStore.compareAndSwapArtifactOwner(
                f.artifactRef,
                hash(ownerBytes),
                nextOwner,
              ),
          )
        ).receipt.outcome,
        "applied",
      );
      assert.deepEqual(
        await f.guardedStore.readArtifactOwner(f.artifactRef),
        nextOwner,
      );
      const targetBytes = encode("synthetic delayed target"),
        targetRequest = {
          key: "original/delayed.bin",
          sha256: hash(targetBytes),
          bytes: targetBytes.byteLength,
        };
      const targetNamespace = f.scope.target.namespace,
        targetWrite = {
          ...f.nativeWrite(
            "fire-and-forget-R2",
            f.resourceId,
            targetNamespace,
            targetRequest,
          ),
          condition: "create-only",
        };
      const targetMetadata = {
        customMetadata: {},
        httpMetadata: { cacheControl: "private, no-store" },
      };
      const effect = {
        format: "unnc-native-r2-effect-v1",
        resourceId: f.resourceId,
        namespace: targetNamespace,
        key: targetNamespace.prefix + targetRequest.key,
        condition: "create-only",
        previousSha256: null,
        before: null,
        request: targetRequest,
        after: {
          sha256: hash(targetBytes),
          bytes: targetBytes.byteLength,
          metadataSha256: hash(encode(targetMetadata)),
        },
      };
      const started = deferred(),
        allowPhysicalWrite = deferred(),
        priorCommits = f.counters.commits;
      let physical;
      const delayed = session.mutate(targetWrite, async () => {
        physical = f.adapter.writes.run(effect, async () => {
          started.resolve();
          await allowPhysicalWrite.promise;
          assert.equal(f.counters.commits, priorCommits);
          assert.equal(f.counters.releases, 0);
          assert.equal(
            f.sql.prepare("SELECT count(*) AS count FROM lease").get().count,
            1,
          );
          return f.bucket.put(effect.key, targetBytes, {
            ...targetMetadata,
            onlyIf: { etagDoesNotMatch: "*" },
          });
        });
        return "callback returned before its physical write";
      });
      await started.promise;
      assert.equal(f.counters.commits, priorCommits);
      assert.equal(f.counters.releases, 0);
      invalid(() =>
        f.adapter.writes.run(effect, async () =>
          assert.fail("sealed late write dispatched"),
        ),
      );
      allowPhysicalWrite.resolve();
      const delayedResult = await delayed;
      await physical;
      assert.equal(
        delayedResult.value,
        "callback returned before its physical write",
      );
      assert.equal(delayedResult.receipt.outcome, "applied");
      assert.equal(f.counters.commits, priorCommits + 1);
      assert.deepEqual(
        (await observation(f.bucket, effect.key)).bytes,
        targetBytes,
      );
    },
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS count FROM mutations WHERE status='terminal'",
      )
      .get().count,
    4,
  );
  assert.equal(f.counters.releases, 1);
  await reject(retained.readEvidence(), "GATE_REVOKED");
  await reject(retained.readMutation(write), "GATE_REVOKED");
  await reject(
    retained.mutate(write, async () =>
      assert.fail("retained mutation dispatched"),
    ),
    "GATE_REVOKED",
  );
  invalid(
    () =>
      f.adapter.writes.run({ verify: true }, async () =>
        assert.fail("retained R2 dispatched"),
      ),
    "GATE_REVOKED",
  );
});

test("unknown D1 plans reject client success before dispatch or durable mutation reservation", async (t) => {
  const f = await fixture(t),
    d1 = f.scope.resources.find((resource) => resource.role === "target-d1"),
    write = f.nativeWrite("unverified-d1", d1.resourceId, null);
  let dispatched = 0;
  await reject(
    f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        let refusal;
        await reject(
          session
            .mutate(write, async () => {
              dispatched++;
              return { applied: true, verify: true };
            })
            .catch((error) => {
              refusal = error;
              throw error;
            }),
          "INVALID_PORT",
        );
        assert.equal(await session.readMutation(write), null);
        assert.equal(
          f.sql.prepare("SELECT count(*) AS count FROM effects").get().count,
          0,
        );
        assert.equal(dispatched, 0);
        throw refusal;
      },
    ),
    "INVALID_PORT",
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) AS count FROM lease").get().count,
    0,
  );
  assert.equal(
    f.sql
      .prepare("SELECT count(*) AS count FROM mutations WHERE status='pending'")
      .get().count,
    0,
  );
  assert.equal(f.counters.refusedReleases, 0);
  assert.equal(f.counters.releases, 1);
});

test("native lost commit and physical acknowledgments preserve generic errors but expose verified durable receipts", async (t) => {
  const f = await fixture(t),
    bytes = f.operation(),
    write = f.nativeWrite("lost-commit");
  await f.adapter.consistency.withExclusiveScope(
    f.scope,
    f.scopeHash,
    async (session) => {
      f.flags.commitLost = true;
      await assert.rejects(
        session.mutate(write, () =>
          f.guardedStore.compareAndSwap(f.operationId, null, bytes),
        ),
        /commitLost acknowledgment lost/,
      );
      const receipt = await session.readMutation(write);
      assert.equal(receipt.outcome, "applied");
      assert.deepEqual(await f.store.read(f.operationId), bytes);
      const plaintext = encode("synthetic private artifact"),
        aad = encode(f.scope),
        ciphertext = await encryption.seal(plaintext, aad);
      const record = {
        ciphertext,
        metadata: artifactMetadata(ciphertext, plaintext, aad),
      };
      let puts = 0;
      const repository = api.createFixedR2LegacyArtifactRepository({
        bucket: bucketView(f.bucket, {
          async put(...args) {
            puts++;
            await f.bucket.put(...args);
            throw Error("Synthetic physical artifact acknowledgment lost");
          },
        }),
        resourceId: f.resourceId,
        prefix: "backups/",
        evidenceRef: f.repositoryNamespace.evidenceRef,
        artifactRef: f.artifactRef,
        writes: f.adapter.writes,
        limits: { maxArtifactBytes: 16384, maxPlaintextBytes: 8192 },
      });
      const artifactWrite = {
        ...f.nativeWrite("lost-artifact", f.resourceId, f.repositoryNamespace, {
          artifactRef: f.artifactRef,
          metadata: record.metadata,
        }),
        condition: "create-only",
      };
      await assert.rejects(
        session.mutate(artifactWrite, () =>
          repository.put(f.artifactRef, record),
        ),
        /physical artifact acknowledgment lost/,
      );
      assert.equal(
        (await session.readMutation(artifactWrite)).outcome,
        "applied",
      );
      assert.deepEqual(await repository.read(f.artifactRef), record);
      assert.equal(puts, 1);
      assert.equal(f.counters.reconciles, 2);
    },
  );
  assert.equal(f.counters.releases, 1);
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) AS count FROM mutations WHERE status='terminal'",
      )
      .get().count,
    2,
  );
});

test("independent native readback ignores claimed success and rejects storage drift without minting a receipt", async (t) => {
  const f = await fixture(t),
    bytes = encode("synthetic expected object"),
    keyName = "assets/original/independent.bin";
  const request = {
    key: "original/independent.bin",
    sha256: hash(bytes),
    bytes: bytes.byteLength,
  };
  const namespace = f.scope.target.namespace,
    write = {
      ...f.nativeWrite(
        "synthetic-no-dispatch",
        f.resourceId,
        namespace,
        request,
      ),
      condition: "create-only",
    };
  const metadata = {
    customMetadata: {},
    httpMetadata: { cacheControl: "private, no-store" },
  };
  const effect = {
    format: "unnc-native-r2-effect-v1",
    resourceId: f.resourceId,
    namespace,
    key: keyName,
    condition: "create-only",
    previousSha256: null,
    before: null,
    request,
    after: {
      sha256: hash(bytes),
      bytes: bytes.byteLength,
      metadataSha256: hash(encode(metadata)),
    },
  };
  await reject(
    f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        const noDispatch = await session.mutate(write, () =>
          f.adapter.writes.run(effect, async () => ({
            applied: true,
            verify: true,
          })),
        );
        assert.equal(noDispatch.receipt.outcome, "conflict");
        assert.equal(await f.bucket.head(keyName), null);
        const badWrite = { ...write, writeId: "synthetic-wrong-actual-bytes" };
        await reject(
          session.mutate(badWrite, () =>
            f.adapter.writes.run(effect, async () => {
              await f.bucket.put(
                keyName,
                encode("synthetic unexpected actual bytes"),
                metadata,
              );
              return { verify: true };
            }),
          ),
          "CAPTURE_INCOMPLETE",
        );
        assert.equal(await session.readMutation(badWrite), null);
        assert.equal(f.counters.commits, 2);
      },
    ),
    "CAPTURE_INCOMPLETE",
  );
  assert.equal(f.counters.refusedReleases, 1);
  assert.equal(
    f.sql
      .prepare("SELECT count(*) AS count FROM mutations WHERE status='pending'")
      .get().count,
    1,
  );
});

test("native adapter rejects fake services, unbound scopes, unknown effects and altered lease/receipt evidence", async (t) => {
  const f = await fixture(t);
  invalid(() =>
    api.createGuardedLegacyAssetsConsistencyAdapter({
      service: { verify: true },
      resourceId: f.guardId,
      maxEvidenceBytes: 8192,
      maxEffectBytes: 8192,
    }),
  );
  await reject(
    f.adapter.consistency.withExclusiveScope(
      f.scope,
      "0".repeat(64),
      async () => assert.fail("unbound scope entered"),
    ),
    "INVALID_PORT",
  );
  const missingScope = {
    ...f.scope,
    resources: f.scope.resources.filter(
      (resource) => resource.role !== "native-fence",
    ),
  };
  await reject(
    f.adapter.consistency.withExclusiveScope(
      missingScope,
      hash(encode(missingScope)),
      async () => assert.fail("missing fence entered"),
    ),
    "INVALID_PORT",
  );
  await f.adapter.consistency.withExclusiveScope(
    f.scope,
    f.scopeHash,
    async (session) => {
      f.flags.badReceipt = true;
      const write = f.nativeWrite("corrupt-returned-receipt");
      await reject(
        session.mutate(write, () =>
          f.guardedStore.compareAndSwap(f.operationId, null, f.operation()),
        ),
        "ARTIFACT_MISMATCH",
      );
      assert.equal(f.counters.reconciles, 0);
      const actualReceipt = await session.readMutation(write);
      assert.equal(actualReceipt.requestHash, write.requestHash);
      const foreign = {
        ...f.nativeWrite("foreign-tuple"),
        namespace: { ...f.journalNamespace, evidenceRef: "foreign" },
      };
      await reject(
        session.mutate(foreign, async () =>
          assert.fail("foreign tuple dispatched"),
        ),
        "INVALID_PORT",
      );
      f.rewriteFence((state) => ({
        ...state,
        sourceAnchor: { ...state.sourceAnchor, revision: "foreign-generation" },
      }));
      await reject(session.readEvidence(), "ARTIFACT_MISMATCH");
      f.rewriteFence((state) => ({ ...state, sourceAnchor: f.sourceAnchor }));
    },
  );
  assert.equal(f.counters.releases, 1);
  const fake = f.createAdapter({
    service: {
      ...f.service,
      async acquire(input) {
        const actual = await f.service.acquire(input);
        return { ...actual, evidence: { verify: true } };
      },
    },
  });
  await reject(
    fake.consistency.withExclusiveScope(f.scope, f.scopeHash, async () =>
      assert.fail("fake raw evidence entered"),
    ),
    "CAPTURE_LIMIT",
  );
});

test("unknown effect types and lost begin/registration acknowledgments never dispatch, replay or unlock pending work", async (t) => {
  const f = await fixture(t),
    write = f.nativeWrite("unknown-effect");
  await reject(
    f.adapter.consistency.withExclusiveScope(
      f.scope,
      f.scopeHash,
      async (session) => {
        await reject(
          session.mutate(write, () =>
            f.adapter.writes.run(
              { format: "unnc-client-verified-d1", verify: true },
              async () => assert.fail("unknown effect dispatched"),
            ),
          ),
          "CAPTURE_INCOMPLETE",
        );
        assert.equal(await session.readMutation(write), null);
      },
    ),
    "CAPTURE_INCOMPLETE",
  );
  assert.equal(f.counters.registrations, 0);
  assert.equal(f.counters.refusedReleases, 1);
  const acquisition = await fixture(t);
  acquisition.flags.acquireLost = true;
  acquisition.flags.acquisitionUnknown = true;
  await assert.rejects(
    acquisition.adapter.consistency.withExclusiveScope(
      acquisition.scope,
      acquisition.scopeHash,
      async () => assert.fail("unacknowledged acquisition entered"),
    ),
    /acquireLost acknowledgment lost/,
  );
  const unresolvedId = acquisition.sql
    .prepare("SELECT acquire_id FROM lease")
    .get().acquire_id;
  assert.equal(acquisition.counters.releases, 0);
  const foreign = { ...acquisition.scope, operationId: id() };
  await reject(
    acquisition.adapter.consistency.withExclusiveScope(
      foreign,
      hash(encode(foreign)),
      async () => assert.fail("foreign scope entered unresolved acquisition"),
    ),
    "GATE_REVOKED",
  );
  await acquisition.adapter.consistency.withExclusiveScope(
    acquisition.scope,
    acquisition.scopeHash,
    async () => {
      assert.equal(
        acquisition.sql.prepare("SELECT acquire_id FROM lease").get()
          .acquire_id,
        unresolvedId,
      );
    },
  );
  assert.equal(acquisition.counters.releases, 1);
  const acquiredReadback = await fixture(t);
  acquiredReadback.flags.acquireLost = true;
  await acquiredReadback.adapter.consistency.withExclusiveScope(
    acquiredReadback.scope,
    acquiredReadback.scopeHash,
    async () => {
      assert.equal(
        acquiredReadback.sql
          .prepare("SELECT count(*) AS count FROM lease")
          .get().count,
        1,
      );
    },
  );
  assert.equal(acquiredReadback.counters.releases, 1);
  const bound = await fixture(t),
    boundNamespace = bound.scope.target.namespace;
  const correctRequest = {
    key: "original/bound.bin",
    sha256: hash(encode("synthetic bound bytes")),
    bytes: encode("synthetic bound bytes").byteLength,
  };
  const boundWrite = {
    ...bound.nativeWrite(
      "wrong-descriptor-request",
      bound.resourceId,
      boundNamespace,
      correctRequest,
    ),
    condition: "create-only",
  };
  const wrongEffect = {
    format: "unnc-native-r2-effect-v1",
    resourceId: bound.resourceId,
    namespace: boundNamespace,
    key: "assets/original/bound.bin",
    condition: "create-only",
    previousSha256: null,
    before: null,
    request: { ...correctRequest, sha256: "f".repeat(64) },
    after: {
      sha256: correctRequest.sha256,
      bytes: correctRequest.bytes,
      metadataSha256: hash(
        encode({
          customMetadata: {},
          httpMetadata: { cacheControl: "private, no-store" },
        }),
      ),
    },
  };
  let wronglyDispatched = 0;
  await reject(
    bound.adapter.consistency.withExclusiveScope(
      bound.scope,
      bound.scopeHash,
      async (session) => {
        await reject(
          session.mutate(boundWrite, () =>
            bound.adapter.writes.run(wrongEffect, async () => {
              wronglyDispatched++;
            }),
          ),
          "ARTIFACT_MISMATCH",
        );
      },
    ),
    "CAPTURE_INCOMPLETE",
  );
  assert.equal(wronglyDispatched, 0);
  assert.equal(bound.counters.registrations, 0);
  assert.equal(
    bound.sql
      .prepare("SELECT count(*) AS count FROM mutations WHERE status='pending'")
      .get().count,
    1,
  );
  // Independent fixture scopes prevent an unresolved owner from being reset.
  const begin = await fixture(t);
  begin.flags.beginLost = true;
  await assert.rejects(
    begin.adapter.consistency.withExclusiveScope(
      begin.scope,
      begin.scopeHash,
      async (session) => {
        await session.mutate(begin.nativeWrite("lost-begin"), async () =>
          assert.fail("unacknowledged begin dispatched"),
        );
      },
    ),
    /beginLost acknowledgment lost/,
  );
  assert.equal(
    begin.sql
      .prepare("SELECT count(*) AS count FROM mutations WHERE status='pending'")
      .get().count,
    1,
  );
  assert.equal(begin.counters.releases, 0);
  assert.equal(begin.counters.refusedReleases, 1);
  const registered = await fixture(t);
  registered.flags.registerLost = true;
  await assert.rejects(
    registered.adapter.consistency.withExclusiveScope(
      registered.scope,
      registered.scopeHash,
      async (session) => {
        await session.mutate(registered.nativeWrite("lost-register"), () =>
          registered.guardedStore.compareAndSwap(
            registered.operationId,
            null,
            registered.operation(),
          ),
        );
      },
    ),
    /registerLost acknowledgment lost/,
  );
  assert.equal(
    await registered.bucket.head(registered.physicalOperation()),
    null,
  );
  assert.equal(
    registered.sql.prepare("SELECT count(*) AS count FROM effects").get().count,
    1,
  );
  assert.equal(
    registered.sql
      .prepare("SELECT count(*) AS count FROM mutations WHERE status='pending'")
      .get().count,
    1,
  );
  assert.equal(registered.counters.reconciles, 0);
  assert.equal(registered.counters.releases, 0);
  assert.equal(registered.counters.refusedReleases, 1);
  assert.equal(await f.bucket.head(f.physicalOperation()), null);
});
