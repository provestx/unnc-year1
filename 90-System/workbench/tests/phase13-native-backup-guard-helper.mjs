// Disposable actual DO SQLite/R2 fixture. The RPC transport never implements guard decisions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const id = () => crypto.randomUUID();
const errors = [
  "INVALID_PORT",
  "RESOURCE_ALIAS",
  "OPEN_OR_CHANGED_EPOCH",
  "CAPTURE_INCOMPLETE",
  "TARGET_NOT_EMPTY",
  "RESTORE_MISMATCH",
  "PORT_FAILURE",
  "GATE_REVOKED",
  "CAPTURE_LIMIT",
  "ARTIFACT_MISMATCH",
  "INVALID_PROOF",
];

// A bounded physical R2 reader shared only by these new local test fixtures.
// Versions are independently pinned to the complete actual byte inventory.
function boundedR2Reader(
  bucket,
  identity,
  expectedVersion,
  canonical,
  digest,
  BackupError,
  pinned = true,
) {
  const prefix = identity.namespace.prefix;
  const encode = (value) => new TextEncoder().encode(canonical(value));
  const fail = (code) => {
    throw new BackupError(code);
  };
  async function read(key) {
    if (
      typeof key !== "string" ||
      !key.startsWith(prefix) ||
      key.includes("..") ||
      key.includes("\\")
    )
      fail("INVALID_PORT");
    const object = await bucket.get(key);
    if (!object) return null;
    if (object.key !== key || object.size > 65536) fail("CAPTURE_LIMIT");
    const reader = object.body.getReader(),
      parts = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 65536 || size > object.size) fail("CAPTURE_LIMIT");
        parts.push(Uint8Array.from(part.value));
      }
    } finally {
      reader.releaseLock();
    }
    if (size !== object.size) fail("CAPTURE_INCOMPLETE");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes;
  }
  async function list() {
    const entries = [],
      keys = new Set(),
      cursors = new Set();
    let cursor,
      total = 0;
    for (let page = 0; page < 16; page++) {
      const result = await bucket.list({
        prefix,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      for (const object of result.objects) {
        if (keys.has(object.key) || entries.length >= 16) fail("CAPTURE_LIMIT");
        keys.add(object.key);
        const bytes = await read(object.key);
        if (!bytes || bytes.byteLength !== object.size)
          fail("CAPTURE_INCOMPLETE");
        total += bytes.byteLength;
        if (total > 131072) fail("CAPTURE_LIMIT");
        entries.push({
          key: object.key,
          bytes: bytes.byteLength,
          sha256: await digest(bytes),
        });
      }
      if (!result.truncated)
        return entries.sort((a, b) => a.key.localeCompare(b.key));
      if (!result.cursor || cursors.has(result.cursor)) fail("CAPTURE_LIMIT");
      cursors.add(result.cursor);
      cursor = result.cursor;
    }
    fail("CAPTURE_LIMIT");
  }
  return Object.freeze({
    identity,
    list,
    read,
    async version() {
      if (pinned && (await digest(encode(await list()))) !== expectedVersion)
        fail("CAPTURE_INCOMPLETE");
      return expectedVersion;
    },
  });
}
function dto(value) {
  if (value instanceof Uint8Array) return { syntheticByteArray: [...value] };
  if (Array.isArray(value)) return value.map(dto);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, dto(child)]),
    );
  return value;
}
function undto(value) {
  if (
    value &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    Array.isArray(value.syntheticByteArray)
  )
    return Uint8Array.from(value.syntheticByteArray);
  if (Array.isArray(value)) return value.map(undto);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, undto(child)]),
    );
  return value;
}
function bucketView(bucket, overrides = {}) {
  return {
    get: bucket.get.bind(bucket),
    put: bucket.put.bind(bucket),
    head: bucket.head.bind(bucket),
    list: bucket.list.bind(bucket),
    delete: bucket.delete.bind(bucket),
    ...overrides,
  };
}
function d1Projector(snapshot) {
  const rows = (name) =>
    snapshot.tables.find((table) => table.name === name)?.rows ?? [];
  return {
    objectReferences: rows("synthetic_parent").map((row) => ({
      store: "originals",
      key: row.asset_key,
      sha256: row.asset_sha256,
    })),
    jobReferences: rows("synthetic_jobs").map((row) => row.id),
  };
}

export async function buildPhase13(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase13-build-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    stdin: {
      contents: [
        'export * from "./cloud/production-backup.ts";',
        'export * from "./cloud/production-backup-adapters.ts";',
        'export * from "./cloud/production-backup-projection.ts";',
        'export * from "./cloud/production-legacy-assets-producer.ts";',
        'export * from "./cloud/production-legacy-assets-providers.ts";',
        'export * from "./cloud/production-backup-large.ts";',
        'export * from "./cloud/intake/large-upload-storage.ts";',
        'export * from "./cloud/production-backup-execution.ts";',
        'export * from "./cloud/production-backup-bindings.ts";',
      ].join("\n"),
      resolveDir: app,
      loader: "ts",
    },
    outfile: path.join(temp, "api.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "local-durable-object",
        setup(b) {
          b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
            path: "local",
            namespace: "guard-test",
          }));
          b.onLoad({ filter: /.*/, namespace: "guard-test" }, () => ({
            contents: "export class DurableObject {}",
          }));
        },
      },
    ],
  });
  const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
  const worker = `
    import {createProductionBackupGuardClass,createProductionBackupGuardRpcClient,withProductionBackupGuardWriter} from "./cloud/production-backup-guard.ts";
    import {withLargeUploadWriter,createGuardedLargeUploadDispatch} from "./cloud/intake/large-upload-writer-guard.ts";
    import {runBackupGuardedExecution} from "./cloud/production-backup-execution.ts";
    import {createProductionBackupD1Verifier} from "./cloud/production-backup-d1-verifier.ts";
    import {createProductionBackupOriginalVerifier} from "./cloud/production-backup-original-verifier.ts";
    import {createWebCryptoBackupSealer} from "./cloud/production-backup-adapters.ts";
    import {productionBackupCanonicalJson as canonical,productionBackupDigest as digest,ProductionBackupError} from "./cloud/production-backup.ts";
    const boundedR2Reader=${boundedR2Reader.toString()};
    const dto=${dto.toString()},undto=${undto.toString()};
    const d1Projector=${d1Projector.toString()};
    const Base=createProductionBackupGuardClass(env=>{
      const c=JSON.parse(env.SERVER_CONFIG);
      const sourceAssets=boundedR2Reader(env.SOURCE,{resourceId:c.source.resourceId,handle:env.SOURCE,namespace:c.source.namespace},c.source.version,canonical,digest,ProductionBackupError);
      const epoch=async()=>{const o=await env.SOURCE.get("control/epoch.json");if(!o)throw new ProductionBackupError("OPEN_OR_CHANGED_EPOCH");return JSON.parse(await o.text());};
      return {...c,sourceAssets,r2:c.r2.map(b=>({...b,bucket:env[b.bucket]})),epoch,...(c.originalVerifier?{createOriginalVerifier:gate=>createProductionBackupOriginalVerifier({target:{bucket:env.TARGET,resourceId:c.originalVerifier.resourceId,namespace:c.originalVerifier.namespace},epoch,gate,async resolve(){const key=await crypto.subtle.importKey("raw",new Uint8Array(c.originalVerifier.key),{name:"AES-GCM"},false,["encrypt","decrypt"]);const sealer=createWebCryptoBackupSealer({key,limits:{maxPlaintextBytes:2097152,maxCiphertextBytes:2098176,maxAadBytes:4096}});const repository={async read(ref){const o=await env.SOURCE.get(ref);if(!o)return null;const v=await o.json();return {metadata:v.metadata,ciphertext:new Uint8Array(v.ciphertext)}},async put(){throw Error("read only")}};return {original:c.originalVerifier.original,context:{scope:c.originalVerifier.scope,ref:c.originalVerifier.ref,repository,crypto:sealer}};}})}:{}),...(c.enableD1?{createD1Verifier:gate=>createProductionBackupD1Verifier({
        source:{db:env.SOURCE_DB,resourceId:c.sourceDatabaseId,limits:c.d1Limits},target:{db:env.TARGET_DB,resourceId:c.targetDatabaseId,limits:c.d1Limits},
        referenceProjector:d1Projector,epoch,gate})}:{})};
    });
    export class TestBackupGuard extends Base {
      inspectRecords(){return this.ctx.storage.sql.exec("SELECT key,value FROM production_backup_guard_records ORDER BY key").toArray().map(row=>({key:row.key,value:JSON.parse(row.value)}));}
    }
    export default {async fetch(request,env){try{const input=await request.json();const stub=env.GUARD.get(env.GUARD.idFromName("synthetic-fixed-group"));const args=undto(input.args);let value;
      if(input.method==="inspectRecords")value=await stub.inspectRecords();
      else if(input.method==="rawRpc")value=await stub.rpc(args[0]);
      else if(input.method==="syntheticWriterFlow") {const client=createProductionBackupGuardRpcClient(stub),p=args[0];value=await withProductionBackupGuardWriter(client,p.admission,async gate=>{const pending=gate.run(()=>env.SOURCE_DB.prepare("INSERT INTO synthetic_only(id) VALUES(?)").bind(p.label).run());if(p.detached){pending.catch(()=>{});return "detached";}await pending;return "applied";});}
      else if(input.method==="syntheticNoWriteFailure") {const client=createProductionBackupGuardRpcClient(stub),p=args[0];value=await withProductionBackupGuardWriter(client,p.admission,async gate=>{gate.allowNoWriteRelease();if(p.dispatched)gate.markExternalDispatch();throw Error("synthetic failure");});}
      else if(input.method==="syntheticEntrypointWriter") {const client=createProductionBackupGuardRpcClient(stub),p=args[0];value=await runBackupGuardedExecution({guard:client,admission:p.admission},async waitUntil=>{await env.SOURCE_DB.prepare("INSERT INTO synthetic_only(id) VALUES(?)").bind(p.admission.requestId).run();waitUntil((async()=>{await new Promise(r=>setTimeout(r,p.delayMs));await env.SOURCE.put("synthetic/"+p.admission.requestId,new Uint8Array([1,2,3]));if(p.fail)throw Error("synthetic uncertain write");})());return "done";});}
      else if(input.method==="syntheticMultipartWriter") {const client=createProductionBackupGuardRpcClient(stub),p=args[0];value=await withLargeUploadWriter({guard:client,admission:p.admission,bucket:env.SOURCE,async beforeWrite(){},async work(storage){await env.SOURCE_DB.prepare("INSERT INTO synthetic_only(id) VALUES(?)").bind(p.admission.requestId).run();const bytes=new Uint8Array([1,2,3]),session=await storage.begin(p.session),part=await storage.uploadPart(session,1,bytes,p.session.originalSha256);if(p.interrupt)throw Error("synthetic interruption");await storage.complete(session,[part]);if(!await storage.verify(session))throw Error("missing completed object");return "verified";}});}
      else if(input.method==="syntheticGuardedDispatch") {const client=createProductionBackupGuardRpcClient(stub),p=args[0];const dispatch=createGuardedLargeUploadDispatch({guard:client,bucket:env.SOURCE,async admission(){if(p.nested)throw Error("duplicate ticket forbidden");return p.admission},async beforeWrite(){},async service(_principal,storage){if(p.failFactory)throw Error("synthetic pre-admission rejection");return {async start(){await env.SOURCE_DB.prepare("INSERT INTO synthetic_only(id) VALUES(?)").bind(p.admission.requestId).run();await storage.begin(p.session);if(p.interrupt)throw Error("synthetic interruption");return {...p.session,revision:p.session.operationId,state:"starting",parts:[],filename:"synthetic.pdf",courseId:p.session.ownerId,generateExercises:false,reviewBeforeArchive:false}}}}});const payload={contractVersion:"unnc-stage2-v1",operationId:p.session.operationId,filename:"synthetic.pdf",byteLength:3,originalSha256:p.session.originalSha256,courseId:p.session.ownerId,generateExercises:false,reviewBeforeArchive:false};const call=()=>dispatch(new Request("https://synthetic.invalid/api/local/v2/intake/large-start",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}),{});value=p.nested?await runBackupGuardedExecution({guard:client,admission:p.admission},async()=>call()):await call();}
      else {const client=createProductionBackupGuardRpcClient(stub);if(typeof client[input.method]!=="function")throw new ProductionBackupError("INVALID_PORT");value=await client[input.method](...args);}
      return Response.json({ok:true,value:dto(value)});
    }catch(error){const known=${JSON.stringify(errors)}.find(code=>String(error.message).includes(code));return Response.json({ok:false,code:error.code??known??"PORT_FAILURE",nativeError:error instanceof ProductionBackupError,message:String(error.message)})}}};
  `;
  const compiled = await build({
    stdin: { contents: worker, resolveDir: app, loader: "ts" },
    bundle: true,
    platform: "neutral",
    format: "esm",
    external: ["cloudflare:workers", "node:async_hooks"],
    write: false,
  });
  return { api, worker: compiled.outputFiles[0].text };
}

export async function nativeFixture(t, built, overrides = {}) {
  const { api, worker } = built,
    canonical = api.productionBackupCanonicalJson;
  const encode = (value) => new TextEncoder().encode(canonical(value));
  const decode = (value) => JSON.parse(new TextDecoder().decode(value));
  const serial = id(),
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-phase13-native-"));
  const objects = [
    { key: "original/a.pdf", bytes: encode("synthetic source PDF bytes") },
    { key: "original/b.bin", bytes: new Uint8Array([0, 255, 128, 9]) },
  ];
  const entries = objects
    .map((entry) => ({
      key: entry.key,
      sha256: hash(entry.bytes),
      bytes: entry.bytes.byteLength,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const sourceVersion = hash(encode(entries)),
    targetVersion = "phase13-synthetic-target-v1";
  const sourceId = `r2:phase13:source:${serial}`,
    targetId = `r2:phase13:target:${serial}`,
    guardId = `do:phase13:guard:${serial}`;
  const sourceDbId = `d1:phase13:source:${serial}`,
    targetDbId = `d1:phase13:target:${serial}`;
  const namespaces = {
    source: { prefix: "original/", evidenceRef: "synthetic:source-original" },
    target: { prefix: "assets/", evidenceRef: "synthetic:target-assets" },
    repository: {
      prefix: "backups/",
      evidenceRef: "synthetic:protected-artifact",
    },
    journal: { prefix: "journals/", evidenceRef: "synthetic:operations" },
  };
  const operationId = id(),
    request = {
      operationId,
      snapshotSha256: hash(encode([serial, "synthetic snapshot"])),
    };
  const epoch = {
    state: "closed",
    revision: id(),
    manifestHash: hash(encode([serial, "synthetic epoch"])),
    deploymentRevision: "phase13_synthetic_only",
  };
  const resources = [
    {
      role: "source-assets",
      resourceId: sourceId,
      namespace: namespaces.source,
    },
    {
      role: "target-assets",
      resourceId: targetId,
      namespace: namespaces.target,
    },
    {
      role: "protected-repository",
      resourceId: sourceId,
      namespace: namespaces.repository,
    },
    {
      role: "operation-store",
      resourceId: sourceId,
      namespace: namespaces.journal,
    },
    { role: "native-fence", resourceId: guardId, namespace: null },
    { role: "source-database", resourceId: sourceDbId, namespace: null },
    {
      role: "source-originals",
      resourceId: sourceId,
      namespace: namespaces.source,
    },
    {
      role: "source-clean",
      resourceId: sourceId,
      namespace: { prefix: "clean/", evidenceRef: "synthetic:source-clean" },
    },
    { role: "target-database", resourceId: targetDbId, namespace: null },
    {
      role: "target-originals",
      resourceId: targetId,
      namespace: {
        prefix: "original/",
        evidenceRef: "synthetic:target-original",
      },
    },
    {
      role: "target-clean",
      resourceId: targetId,
      namespace: { prefix: "clean/", evidenceRef: "synthetic:target-clean" },
    },
  ].sort((a, b) => a.role.localeCompare(b.role));
  const artifactRef = `backups/${operationId}.protected`;
  const source = {
      resourceId: sourceId,
      namespace: namespaces.source,
      version: sourceVersion,
    },
    target = {
      resourceId: targetId,
      namespace: namespaces.target,
      version: targetVersion,
    },
    repository = { resourceId: sourceId, namespace: namespaces.repository };
  const sourceAnchor = {
    kind: "immutable-deployment",
    revision: sourceVersion,
    evidenceRef: "synthetic:server-owned-full-inventory",
  };
  const config = {
    resourceId: guardId,
    resources,
    source,
    target,
    repository,
    artifactRef,
    sourceAnchor,
    r2: [
      {
        role: "operation-store",
        bucket: "SOURCE",
        resourceId: sourceId,
        namespace: namespaces.journal,
      },
      {
        role: "protected-repository",
        bucket: "SOURCE",
        resourceId: sourceId,
        namespace: namespaces.repository,
        artifactRef,
      },
      {
        role: "target-assets",
        bucket: "TARGET",
        resourceId: targetId,
        namespace: namespaces.target,
      },
    ],
    writerIds: ["synthetic-installed-writer"],
    limits: { maxRecordBytes: 131072, maxRecords: 256, maxObjectBytes: 65536 },
  };
  const d1Limits = {
    maxTables: 16,
    maxRows: 64,
    maxSchemaEntries: 32,
    maxDatabaseBytes: 131072,
    pageRows: 1,
  };
  if (overrides.enableD1)
    Object.assign(config, {
      enableD1: true,
      sourceDatabaseId: sourceDbId,
      targetDatabaseId: targetDbId,
      d1Limits,
    });
  if (overrides.config) overrides.config(config);
  const scope = {
    format: "unnc-legacy-assets-producer-scope-v1",
    ...request,
    artifactRef,
    source,
    target,
    repository,
    epoch,
    resources,
  };
  let scopeHash = hash(encode(scope)),
    sourceImage = null,
    sourceWireHash = null;
  const flags = {},
    counters = {
      outbound: 0,
      seal: 0,
      open: 0,
      targetPuts: 0,
      journalPuts: 0,
      artifactPuts: 0,
      receipts: 0,
      commits: 0,
      reconciles: 0,
      lostFinalReceipts: 0,
      normalizedErrors: 0,
    };
  let mf, sourceBucket, targetBucket, sourceDb, targetDb;
  async function start() {
    mf = new Miniflare({
      name: "phase13-native-test",
      modules: true,
      script: worker,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      bindings: { SERVER_CONFIG: JSON.stringify(config) },
      durableObjects: {
        GUARD: { className: "TestBackupGuard", useSQLite: true },
      },
      durableObjectsPersist: path.join(directory, "do"),
      r2Buckets: {
        SOURCE: `phase13-source-${serial}`,
        TARGET: `phase13-target-${serial}`,
      },
      r2Persist: path.join(directory, "r2"),
      d1Databases: {
        SOURCE_DB: `phase13-source-db-${serial}`,
        TARGET_DB: `phase13-target-db-${serial}`,
      },
      d1Persist: path.join(directory, "d1"),
      outboundService() {
        counters.outbound++;
        throw Error("External guard calls forbidden");
      },
    });
    [sourceBucket, targetBucket, sourceDb, targetDb] = await Promise.all([
      mf.getR2Bucket("SOURCE"),
      mf.getR2Bucket("TARGET"),
      mf.getD1Database("SOURCE_DB"),
      mf.getD1Database("TARGET_DB"),
    ]);
  }
  await start();
  if (overrides.enableD1) {
    for (const statement of [
      "CREATE TABLE synthetic_parent(id INTEGER PRIMARY KEY,label TEXT NOT NULL,payload BLOB,asset_key TEXT NOT NULL,asset_sha256 TEXT NOT NULL)",
      "CREATE TABLE synthetic_child(id TEXT PRIMARY KEY,parent_id INTEGER NOT NULL REFERENCES synthetic_parent(id),metric REAL,note TEXT)",
      "CREATE TABLE synthetic_jobs(id TEXT PRIMARY KEY,state TEXT NOT NULL,operation_id TEXT NOT NULL)",
      "CREATE INDEX synthetic_child_parent_idx ON synthetic_child(parent_id)",
      "CREATE VIEW synthetic_visible AS SELECT c.id,c.metric,p.label FROM synthetic_child c JOIN synthetic_parent p ON p.id=c.parent_id",
      "CREATE TRIGGER synthetic_child_guard BEFORE INSERT ON synthetic_child WHEN NEW.parent_id<0 BEGIN SELECT RAISE(ABORT,'synthetic invalid parent'); END",
    ])
      await sourceDb.prepare(statement).run();
    await sourceDb
      .prepare("INSERT INTO synthetic_parent VALUES(1,?,?,?,?)")
      .bind(
        "synthetic Unicode parent 😀",
        new Uint8Array([0, 255, 128, 9]),
        objects[0].key,
        entries[0].sha256,
      )
      .run();
    await sourceDb
      .prepare("INSERT INTO synthetic_child VALUES('child',1,1.25,NULL)")
      .run();
    await sourceDb
      .prepare("INSERT INTO synthetic_jobs VALUES('synthetic-job','pending',?)")
      .bind(operationId)
      .run();
    sourceImage = await api
      .createD1BackupPort({
        db: sourceDb,
        resourceId: sourceDbId,
        limits: d1Limits,
        referenceProjector: d1Projector,
      })
      .capture();
    const wire = {
      ...sourceImage,
      schemaBytes: [...sourceImage.schemaBytes],
      tables: sourceImage.tables.map((table) => ({
        ...table,
        rowsBytes: [...table.rowsBytes],
      })),
    };
    sourceWireHash = hash(encode(wire));
    const application = {
      schema: decode(sourceImage.schemaBytes),
      tables: sourceImage.tables.map((table) => ({
        name: table.name,
        columns: table.columns,
        rows: decode(table.rowsBytes),
      })),
      foreignKeyViolations: sourceImage.foreignKeyViolations,
    };
    request.snapshotSha256 = hash(encode(application));
    scope.snapshotSha256 = request.snapshotSha256;
    scopeHash = hash(encode(scope));
  } else {
    await sourceDb.exec(
      "CREATE TABLE IF NOT EXISTS synthetic_only(id TEXT PRIMARY KEY)",
    );
    await targetDb.exec(
      "CREATE TABLE IF NOT EXISTS synthetic_only(id TEXT PRIMARY KEY)",
    );
  }
  for (const entry of objects)
    await sourceBucket.put(entry.key, entry.bytes, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
  await sourceBucket.put("control/epoch.json", encode(epoch));
  t.after(async () => {
    assert.equal(counters.outbound, 0);
    await mf.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function rpc(method, ...args) {
    const response = await mf.dispatchFetch("http://synthetic.invalid/rpc", {
      method: "POST",
      body: JSON.stringify({ method, args: dto(args) }),
    });
    const raw = await response.json();
    if (!raw.ok) {
      if (raw.nativeError) counters.normalizedErrors++;
      if (!errors.includes(raw.code))
        throw Error(`Actual guard RPC ${method} failed: ${raw.message}`);
      throw new api.ProductionBackupError(raw.code);
    }
    const value = undto(raw.value);
    if (method === "readMutation") counters.receipts++;
    if (method === "commitMutation") {
      counters.commits++;
      if (
        flags.lostFinalReceipt &&
        value.receipt.writeId === "owner:complete"
      ) {
        delete flags.lostFinalReceipt;
        counters.lostFinalReceipts++;
        throw Error("Synthetic actual DO final receipt response lost");
      }
    }
    if (method === "reconcileMutation") counters.reconciles++;
    return value;
  }
  // These methods only carry typed DTOs to the actual Durable Object RPC.
  const service = Object.fromEntries(
    [
      "acquire",
      "readAcquisition",
      "readFence",
      "beginMutation",
      "registerEffect",
      "commitMutation",
      "readMutation",
      "reconcileMutation",
      "release",
      "prepareD1Restore",
      "prepareOriginalRestore",
      "readRelease",
      "admitWriter",
      "checkWriter",
      "finishWriter",
    ].map((method) => [method, (input) => rpc(method, input)]),
  );
  async function inspect() {
    return rpc("inspectRecords");
  }
  function createProducer() {
    const adapter = api.createGuardedLegacyAssetsConsistencyAdapter({
      service,
      resourceId: guardId,
      maxEvidenceBytes: 8192,
      maxEffectBytes: 16384,
    });
    const sourceReader = boundedR2Reader(
      sourceBucket,
      {
        resourceId: sourceId,
        handle: sourceBucket,
        namespace: namespaces.source,
      },
      sourceVersion,
      canonical,
      hash,
      api.ProductionBackupError,
    );
    const targetReader = boundedR2Reader(
      targetBucket,
      {
        resourceId: targetId,
        handle: targetBucket,
        namespace: namespaces.target,
      },
      targetVersion,
      canonical,
      hash,
      api.ProductionBackupError,
      false,
    );
    const persistence = api.createR2LegacyAssetsOperationStore({
      bucket: bucketView(sourceBucket, {
        async put(...args) {
          counters.journalPuts++;
          return sourceBucket.put(...args);
        },
      }),
      resourceId: sourceId,
      prefix: namespaces.journal.prefix,
      artifactPrefix: namespaces.repository.prefix,
      evidenceRef: namespaces.journal.evidenceRef,
      maxRecordBytes: 16384,
      writes: adapter.writes,
    });
    const protectedRepository = api.createFixedR2LegacyArtifactRepository({
      bucket: bucketView(sourceBucket, {
        async put(...args) {
          counters.artifactPuts++;
          return sourceBucket.put(...args);
        },
      }),
      resourceId: sourceId,
      prefix: namespaces.repository.prefix,
      artifactRef,
      evidenceRef: namespaces.repository.evidenceRef,
      limits: { maxArtifactBytes: 65536, maxPlaintextBytes: 32768 },
      writes: adapter.writes,
    });
    const baseCrypto = api.createWebCryptoBackupSealer({
      key: overrides.key,
      limits: {
        maxPlaintextBytes: 32768,
        maxCiphertextBytes: 65536,
        maxAadBytes: 16384,
      },
    });
    const cryptoPort = {
      format: baseCrypto.format,
      async seal(...args) {
        counters.seal++;
        return baseCrypto.seal(...args);
      },
      async open(...args) {
        counters.open++;
        return baseCrypto.open(...args);
      },
    };
    const targetPort = {
      reader: targetReader,
      async putIfAbsent(key, bytes, gate) {
        const entry = { key, sha256: hash(bytes), bytes: bytes.byteLength },
          before = await targetBucket.get(key);
        assert.equal(before, null);
        const metadata = {
          customMetadata: {},
          httpMetadata: { cacheControl: "private, no-store" },
        };
        const effect = {
          format: "unnc-native-r2-effect-v1",
          resourceId: targetId,
          namespace: namespaces.target,
          key,
          condition: "create-only",
          previousSha256: null,
          before: null,
          request: entry,
          after: {
            sha256: entry.sha256,
            bytes: entry.bytes,
            metadataSha256: hash(encode(metadata)),
          },
        };
        await adapter.writes.run(effect, () =>
          gate.run(async () => {
            counters.targetPuts++;
            const actualBytes = flags.corruptTarget
              ? encode("synthetic corrupt actual target")
              : bytes;
            const result = await targetBucket.put(key, actualBytes, {
              ...metadata,
              onlyIf: { etagDoesNotMatch: "*" },
            });
            assert.ok(result);
          }),
        );
      },
    };
    const baseRoles = new Set([
      "source-assets",
      "target-assets",
      "protected-repository",
      "operation-store",
      "native-fence",
    ]);
    const additionalResources = resources
      .filter((r) => !baseRoles.has(r.role))
      .map((r) => ({
        role: r.role,
        identity: {
          resourceId: r.resourceId,
          handle:
            r.role === "source-database"
              ? sourceDb
              : r.role === "target-database"
                ? targetDb
                : r.role.startsWith("source-")
                  ? sourceBucket
                  : targetBucket,
          ...(r.namespace ? { namespace: r.namespace } : {}),
        },
      }));
    const producer = api.createProductionLegacyAssetsProducer({
      source: sourceReader,
      sourceVersion,
      target: targetPort,
      targetVersion,
      repository: protectedRepository,
      crypto: cryptoPort,
      epoch: async () =>
        decode(
          new Uint8Array(
            await (await sourceBucket.get("control/epoch.json")).arrayBuffer(),
          ),
        ),
      artifactRef,
      persistence,
      consistency: adapter.consistency,
      additionalResources,
      limits: {
        maxObjects: 16,
        maxObjectBytes: 65536,
        maxTotalBytes: 131072,
        maxPlaintextBytes: 32768,
        maxArtifactBytes: 65536,
        maxJournalBytes: 16384,
      },
    });
    return { producer, persistence, repository: protectedRepository, adapter };
  }
  async function restart() {
    await mf.dispose();
    await start();
  }
  return {
    api,
    service,
    rpc,
    inspect,
    createProducer,
    restart,
    scope,
    scopeHash,
    sourceAnchor,
    sourceVersion,
    targetVersion,
    request,
    epoch,
    resources,
    namespaces,
    config,
    counters,
    flags,
    objects,
    entries,
    artifactRef,
    operationId,
    encode,
    decode,
    hash,
    sourceBucket: () => sourceBucket,
    targetBucket: () => targetBucket,
    sourceDb: () => sourceDb,
    targetDb: () => targetDb,
    sourceImage,
    sourceWireHash,
    createD1Port(side, dbOverride) {
      return api.createD1BackupPort({
        db: dbOverride ?? (side === "source" ? sourceDb : targetDb),
        resourceId: side === "source" ? sourceDbId : targetDbId,
        limits: d1Limits,
        referenceProjector: d1Projector,
      });
    },
    async setEpoch(value) {
      await sourceBucket.put("control/epoch.json", encode(value));
    },
    capture: (instance) =>
      instance.producer.withSession(request, (port) =>
        port.capture(request.snapshotSha256),
      ),
  };
}
