// Disposable synthetic D1/R2/SQLite DO composition. No remote or credential defaults.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { personalReleaseFixture } from "./personal-release.mjs";
import {
  migrationDataSnapshot,
  migrationDigest,
} from "../../scripts/production-migration-ledger.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const protocol = "unnc-production-backup-aggregate-guard-v1";
const dbLimits = {
  maxTables: 128,
  maxRows: 1000,
  maxSchemaEntries: 256,
  maxDatabaseBytes: 2 * 1024 * 1024,
  pageRows: 10,
};
const r2Limits = {
  maxObjects: 100,
  maxObjectBytes: 65536,
  maxTotalBytes: 131072,
  maxPages: 100,
  pageSize: 10,
};
const privateMetadata = {
  httpMetadata: {
    contentType: "application/octet-stream",
    cacheControl: "private, no-store",
  },
  customMetadata: { fixture: "synthetic-only" },
};
function snapshotEpoch({ state, revision, manifestHash, deploymentRevision }) {
  return { state, revision, manifestHash, deploymentRevision };
}
function assetsReader(port, version) {
  return {
    identity: port.identity,
    version: async () => version,
    list: async () =>
      (await port.list()).map(({ key, bytes, sha256 }) => ({
        key,
        bytes,
        sha256,
      })),
    read: port.read,
  };
}
function dto(value) {
  if (value instanceof Uint8Array) return { __bytes: [...value] };
  if (Array.isArray(value)) return value.map(dto);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, dto(entry)]),
    );
  return value;
}
function undto(value) {
  if (value && typeof value === "object" && Object.hasOwn(value, "__bytes"))
    return Uint8Array.from(value.__bytes);
  if (Array.isArray(value)) return value.map(undto);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, undto(entry)]),
    );
  return value;
}
export async function buildMinimalRelease(t) {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-minimal-release-build-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    stdin: {
      contents: [
        "production-backup",
        "production-backup-adapters",
        "production-backup-projection",
        "production-backup-aggregate",
        "production-aggregate-providers",
        "production-legacy-assets-providers",
        "production-authority",
        "production-admission",
        "access/release-maintenance",
        "release/personal-release-verification",
      ]
        .map((name) => `export * from "./cloud/${name}.ts";`)
        .join("\n"),
      resolveDir: app,
      loader: "ts",
    },
    outfile: path.join(temp, "api.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
  const worker = `
    import {createProductionBackupGuardClass,createProductionBackupGuardRpcClient} from "./cloud/production-backup-guard.ts";
    import {createProductionBackupD1Verifier} from "./cloud/production-backup-d1-verifier.ts";
    import {createR2BackupStoragePort} from "./cloud/production-backup-adapters.ts";
    import {ProductionBackupError} from "./cloud/production-backup.ts";
    const assetsReader=${assetsReader.toString()},dto=${dto.toString()},undto=${undto.toString()};
    const Base=createProductionBackupGuardClass(env=>{
      const c=JSON.parse(env.SERVER_CONFIG),storage=(side,kind)=>createR2BackupStoragePort({bucket:env[side],resourceId:side==="SOURCE"?c.source.resourceId:c.target.resourceId,prefix:kind+"/",scope:"prefix",evidenceRef:"synthetic:"+side+":"+kind,limits:c.r2Limits});
      const sourceAssets=assetsReader(storage("SOURCE","__private"),c.source.version);
      const epoch=async()=>JSON.parse(await (await env.SOURCE.get("control/epoch.json")).text());
      return {...c,sourceAssets,epoch,r2:c.r2.map(b=>({...b,bucket:env[b.bucket]})),aggregate:{protocol:c.aggregateProtocol,sourceStorage:[{role:"source-originals",port:storage("SOURCE","original")},{role:"source-clean",port:storage("SOURCE","clean")}]},createD1Verifier:gate=>createProductionBackupD1Verifier({source:{db:env.SOURCE_DB,resourceId:c.sourceDatabaseId,limits:c.dbLimits},target:{db:env.TARGET_DB,resourceId:c.targetDatabaseId,limits:c.dbLimits},referenceProjector:()=>({objectReferences:[],jobReferences:[]}),epoch,gate})};
    });
    export class TestBackupGuard extends Base {inspectRecords(){return this.ctx.storage.sql.exec("SELECT key,value FROM production_backup_guard_records ORDER BY key").toArray().map(r=>({key:r.key,value:JSON.parse(r.value)}));}}
    export default {async fetch(request,env){try{const input=await request.json(),stub=env.GUARD.get(env.GUARD.idFromName("synthetic-fixed-group")),client=createProductionBackupGuardRpcClient(stub);const value=input.method==="inspectRecords"?await stub.inspectRecords():await client[input.method](...undto(input.args));return Response.json({ok:true,value:dto(value)});}catch(e){return Response.json({ok:false,code:e.code??["INVALID_PORT","CAPTURE_INCOMPLETE","ARTIFACT_MISMATCH","TARGET_NOT_EMPTY","GATE_REVOKED","OPEN_OR_CHANGED_EPOCH","RESTORE_MISMATCH"].find(c=>String(e.message).includes(c))??"PORT_FAILURE",message:String(e.message),native:e instanceof ProductionBackupError});}}};
  `;
  const compiled = await build({
    stdin: { contents: worker, resolveDir: app, loader: "ts" },
    bundle: true,
    platform: "neutral",
    format: "esm",
    external: ["cloudflare:workers"],
    write: false,
  });
  return { api, worker: compiled.outputFiles[0].text };
}

export async function minimalReleaseFixture(
  t,
  built,
  {
    databaseWrapper,
    sourceDatabaseId = "c8f74c6b-2225-4904-bb61-95cefe8f5e21",
    onGuardEvent,
  } = {},
) {
  const { api, worker } = built,
    canonical = api.productionBackupCanonicalJson,
    encode = (value) => new TextEncoder().encode(canonical(value)),
    id = crypto.randomUUID();
  const targetDatabaseId = crypto.randomUUID(),
    sourceId = `r2:source:${id}`,
    targetId = `r2:target:${id}`,
    guardId = `do:guard:${id}`;
  const namespaces = Object.fromEntries(
    [
      "__private",
      "assets",
      "original",
      "clean",
      "journals",
      "asset-backups",
      "main-backups",
      "aggregate",
    ].map((name) => [
      name,
      {
        prefix: name + "/",
        evidenceRef:
          "synthetic:" +
          (name === "__private"
            ? "SOURCE"
            : name === "assets"
              ? "TARGET"
              : name) +
          ":" +
          name,
      },
    ]),
  );
  // Evidence labels are part of scope identity; source/target storage use these exact fixed labels.
  const ns = (side, name) => ({
    prefix: name + "/",
    evidenceRef: `synthetic:${side}:${name}`,
  });
  const sourceVersion = "synthetic-assets-v1",
    targetVersion = "synthetic-restore-v1";
  const source = {
      resourceId: sourceId,
      namespace: ns("SOURCE", "__private"),
      version: sourceVersion,
    },
    target = {
      resourceId: targetId,
      namespace: ns("TARGET", "assets"),
      version: targetVersion,
    },
    repository = {
      resourceId: sourceId,
      namespace: namespaces["asset-backups"],
    };
  const resources = [
    { role: "source-assets", ...source },
    { role: "target-assets", ...target },
    { role: "protected-repository", ...repository },
    {
      role: "operation-store",
      resourceId: sourceId,
      namespace: namespaces.journals,
    },
    { role: "native-fence", resourceId: guardId, namespace: null },
    { role: "source-database", resourceId: sourceDatabaseId, namespace: null },
    { role: "target-database", resourceId: targetDatabaseId, namespace: null },
    {
      role: "main-protected-repository",
      resourceId: sourceId,
      namespace: namespaces["main-backups"],
    },
    {
      role: "aggregate-store",
      resourceId: sourceId,
      namespace: namespaces.aggregate,
    },
    ...["SOURCE", "TARGET"].flatMap((side) =>
      ["original", "clean"].map((name) => ({
        role: `${side === "SOURCE" ? "source" : "target"}-${name === "original" ? "originals" : name}`,
        resourceId: side === "SOURCE" ? sourceId : targetId,
        namespace: ns(side, name),
      })),
    ),
  ]
    .map(({ role, resourceId, namespace }) => ({ role, resourceId, namespace }))
    .sort((a, b) => a.role.localeCompare(b.role));
  const config = {
    resourceId: guardId,
    resources,
    source,
    target,
    repository,
    artifactRef: "asset-backups/fixed.backup",
    sourceAnchor: {
      kind: "immutable-deployment",
      revision: sourceVersion,
      evidenceRef: "synthetic:immutable-assets",
    },
    sourceDatabaseId,
    targetDatabaseId,
    dbLimits,
    r2Limits,
    aggregateProtocol: protocol,
    r2: resources
      .filter((r) =>
        [
          "operation-store",
          "protected-repository",
          "main-protected-repository",
          "aggregate-store",
          "target-assets",
          "target-originals",
          "target-clean",
        ].includes(r.role),
      )
      .map((r) => ({
        ...r,
        bucket: r.role.startsWith("target") ? "TARGET" : "SOURCE",
        ...(["protected-repository", "main-protected-repository"].includes(
          r.role,
        )
          ? {
              artifactRef:
                r.role === "protected-repository"
                  ? "asset-backups/fixed.backup"
                  : "main-backups/fixed.backup",
            }
          : {}),
      })),
    writerIds: ["synthetic-installed-writer"],
    limits: {
      maxRecordBytes: 262144,
      maxRecords: 256,
      maxObjectBytes: 2 * 1024 * 1024,
    },
  };
  let outbound = 0;
  const mf = new Miniflare({
    name: "minimal-release",
    modules: true,
    script: worker,
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    bindings: { SERVER_CONFIG: JSON.stringify(config) },
    durableObjects: {
      GUARD: { className: "TestBackupGuard", useSQLite: true },
    },
    durableObjectsPersist: false,
    d1Databases: { SOURCE_DB: sourceDatabaseId, TARGET_DB: targetDatabaseId },
    d1Persist: false,
    r2Buckets: { SOURCE: sourceId, TARGET: targetId },
    r2Persist: false,
    outboundService() {
      outbound++;
      throw Error("External IO forbidden");
    },
  });
  t.after(() => mf.dispose());
  t.after(() => assert.equal(outbound, 0));
  const nativeDb = await mf.getD1Database("SOURCE_DB"),
    targetDb = await mf.getD1Database("TARGET_DB"),
    sourceBucket = await mf.getR2Bucket("SOURCE"),
    targetBucket = await mf.getR2Bucket("TARGET");
  for (const name of [
    "schema.sql",
    ...[
      "0001-task-sync-and-practice-archives",
      "0002-isolated-account-preview",
      "0003-owner-task-content",
      "0004-student-email",
      "0005-password-reset",
    ].map((n) => "migrations/" + n + ".sql"),
  ])
    for (const statement of fs
      .readFileSync(path.join(app, "cloud", name), "utf8")
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await nativeDb.prepare(statement).run();
  const f = await personalReleaseFixture(t, {
    database: nativeDb,
    resourceId: sourceDatabaseId,
    databaseWrapper,
  });
  const content = encode("SYNTHETIC_PRIVATE_ASSET_净副本"),
    assetKey = `__private/files/${hash(content)}.pdf`;
  await f.db
    .prepare("INSERT INTO workbench_snapshot VALUES('personal',?)")
    .bind(canonical({ fileAssets: { synthetic: { url: `/${assetKey}` } } }))
    .run();
  await sourceBucket.put(assetKey, content, privateMetadata);
  await sourceBucket.put(
    "original/synthetic-unreferenced",
    new Uint8Array([0, 255, 3]),
    privateMetadata,
  );
  await sourceBucket.put(
    "clean/synthetic-unreferenced",
    new Uint8Array([8, 9]),
    privateMetadata,
  );
  async function rpc(method, ...args) {
    const response = await mf.dispatchFetch("http://synthetic.invalid/", {
      method: "POST",
      body: JSON.stringify({ method, args: dto(args) }),
    });
    const body = await response.json();
    if (!body.ok)
      throw Object.assign(new api.ProductionBackupError(body.code), {
        detail: body.message,
      });
    if (["acquire", "release", "prepareD1Restore"].includes(method))
      onGuardEvent?.({ method, confirmed: true });
    return undto(body.value);
  }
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
      "readRelease",
      "admitWriter",
      "checkWriter",
      "finishWriter",
    ].map((method) => [method, (...args) => rpc(method, ...args)]),
  );
  const client = api.createGuardedLegacyAssetsConsistencyAdapter({
    service,
    resourceId: guardId,
    maxEvidenceBytes: 16384,
    maxEffectBytes: 262144,
    protocol,
  });
  const storage = (bucket, side, name, guarded = false) =>
    (guarded
      ? api.createGuardedR2ProductionBackupStoragePort
      : api.createR2BackupStoragePort)({
      bucket,
      resourceId: side === "SOURCE" ? sourceId : targetId,
      prefix: name + "/",
      scope: "prefix",
      evidenceRef: ns(side, name).evidenceRef,
      limits: r2Limits,
      ...(guarded ? { writes: client.writes } : {}),
    });
  const repo = (prefix) =>
    api.createFixedR2LegacyArtifactRepository({
      bucket: sourceBucket,
      resourceId: sourceId,
      prefix: prefix + "/",
      evidenceRef: namespaces[prefix].evidenceRef,
      artifactRef: prefix + "/fixed.backup",
      writes: client.writes,
      ...(prefix === "main-backups" ? { requestField: "ref" } : {}),
      limits: {
        maxArtifactBytes: 2 * 1024 * 1024,
        maxPlaintextBytes: 1024 * 1024,
      },
    });
  const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    cryptoPort = api.createWebCryptoBackupSealer({
      key,
      limits: {
        maxPlaintextBytes: 1024 * 1024,
        maxCiphertextBytes: 2 * 1024 * 1024,
        maxAadBytes: 65536,
      },
    });
  const targetAssetsStorage = storage(targetBucket, "TARGET", "assets", true);
  let seals = 0;
  const trackedCrypto = {
    ...cryptoPort,
    async seal(...args) {
      seals++;
      return cryptoPort.seal(...args);
    },
  };
  const options = {
    source: {
      database: { db: f.db, resourceId: sourceDatabaseId, limits: dbLimits },
      originals: storage(sourceBucket, "SOURCE", "original"),
      clean: storage(sourceBucket, "SOURCE", "clean"),
      jobsLimits: {
        maxRows: 1000,
        maxJobs: 100,
        maxBytes: 1024 * 1024,
        pageRows: 10,
      },
    },
    target: {
      database: {
        db: targetDb,
        resourceId: targetDatabaseId,
        limits: dbLimits,
      },
      originals: storage(targetBucket, "TARGET", "original", true),
      clean: storage(targetBucket, "TARGET", "clean", true),
      jobsLimits: {
        maxRows: 1000,
        maxJobs: 100,
        maxBytes: 1024 * 1024,
        pageRows: 10,
      },
    },
    artifact: {
      ref: "main-backups/fixed.backup",
      repository: repo("main-backups"),
      crypto: trackedCrypto,
    },
    projection: {
      schemaProfile: "daily-0012-v1",
      limits: {
        maxRows: 1000,
        maxBytes: 1024 * 1024,
        maxJobs: 100,
        maxNodes: 10000,
        maxAssetEntries: 100,
      },
    },
    assets: {
      source: assetsReader(
        storage(sourceBucket, "SOURCE", "__private"),
        sourceVersion,
      ),
      sourceVersion,
      target: {
        reader: assetsReader(targetAssetsStorage, targetVersion),
        async putIfAbsent(key, value, gate) {
          const entry = { key, sha256: hash(value), bytes: value.byteLength },
            metadata = {
              customMetadata: {},
              httpMetadata: { cacheControl: "private, no-store" },
            };
          const effect = {
            format: "unnc-native-r2-effect-v1",
            resourceId: targetId,
            namespace: ns("TARGET", "assets"),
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
          await client.writes.run(effect, () =>
            gate.run(async () => {
              const result = await targetBucket.put(key, value, {
                ...metadata,
                onlyIf: { etagDoesNotMatch: "*" },
              });
              assert.ok(result);
            }),
          );
        },
      },
      targetVersion,
      repository: repo("asset-backups"),
      crypto: trackedCrypto,
      epoch: async () => snapshotEpoch(f.epoch),
      artifactRef: "asset-backups/fixed.backup",
      persistence: api.createR2LegacyAssetsOperationStore({
        bucket: sourceBucket,
        resourceId: sourceId,
        prefix: "journals/",
        artifactPrefix: "asset-backups/",
        evidenceRef: namespaces.journals.evidenceRef,
        maxRecordBytes: 262144,
        writes: client.writes,
      }),
      consistency: client.consistency,
      limits: {
        maxObjects: 100,
        maxObjectBytes: 65536,
        maxTotalBytes: 131072,
        maxPlaintextBytes: 1024 * 1024,
        maxArtifactBytes: 2 * 1024 * 1024,
        maxJournalBytes: 262144,
      },
    },
    persistence: api.createR2ProductionBackupAggregateStore({
      bucket: sourceBucket,
      resourceId: sourceId,
      prefix: "aggregate/",
      evidenceRef: namespaces.aggregate.evidenceRef,
      maxRecordBytes: 262144,
      writes: client.writes,
    }),
    maxRecordBytes: 262144,
  };
  const aggregate = api.createProductionBackupAggregate(options),
    input = {
      sourceRevision: f.options.sourceRevision,
      operationId: crypto.randomUUID(),
    };
  let authority,
    admissionState,
    proof,
    summary,
    open,
    verificationCalls = 0;
  async function close() {
    const expectedRevision = f.epoch.revision,
      revision = crypto.randomUUID(),
      operationId = crypto.randomUUID();
    const names = [
      "schema",
      "nativeIdentity",
      "privateResources",
      "backgroundRecovery",
      "completeBackupRestore",
      "permissionAudit",
      "sourceValidation",
    ];
    const review = {
      schemaVersion: "unnc-production-assembly-approval-v1",
      approvalId: f.options.assemblyApprovalId,
      sourceRevision: f.options.sourceRevision,
      deploymentRevision: f.epoch.deploymentRevision,
      resourceIds: {
        database: sourceDatabaseId,
        originals: sourceId,
        clean: sourceId,
        background: sourceDatabaseId,
      },
      backgroundKind: "durable_outbox",
      initialClosedRevision: revision,
      manifestHash: f.epoch.manifestHash,
      schemaHash: "9".repeat(64),
      modelDispatch: "disabled",
      evidence: Object.fromEntries(names.map((n) => [n, "8".repeat(64)])),
      expiresAt: Date.now() + 600000,
    };
    authority = await api.loadProductionAssemblyAuthority({
      database: f.db,
      approvalId: review.approvalId,
      sourceRevision: review.sourceRevision,
      resourceIds: review.resourceIds,
      root: {
        read: async () => review,
        readEvidence: async (kind, digest) => ({
          kind,
          digest,
          approvalId: review.approvalId,
          sourceRevision: review.sourceRevision,
          manifestHash: review.manifestHash,
          method:
            kind === "permissionAudit"
              ? "review"
              : kind === "completeBackupRestore"
                ? "d1-export-restore"
                : "verified",
          summary: "local synthetic evidence only",
        }),
      },
    });
    const transition = {
        operationId,
        expectedRevision,
        revision,
        manifestHash: f.epoch.manifestHash,
      },
      action = {
        schemaVersion: "unnc-production-admission-action-v1",
        approvalId: "synthetic:close",
        resourceId: sourceDatabaseId,
        sourceRevision: review.sourceRevision,
        assemblyDigest: api.productionAssemblyDigest(authority, f.db),
        action: "close",
        inputDigest: await api.releaseDigest(
          canonical({ action: "close", input: transition }),
        ),
        expiresAt: Date.now() + 600000,
        checks: [{ sql: "SELECT 1", bindings: [] }],
      };
    const root = {
      read: async () => action,
      readOperation: async () => action,
    };
    // Upgrade only the disposable fixture's bootstrap placeholder into a valid
    // old initialization receipt, then exercise the actual close CAS below.
    const seedOperation = crypto.randomUUID(),
      seedHash = "7".repeat(64),
      seedReceipt = {
        version: 1,
        operationId: seedOperation,
        action: "initialize",
        expectedRevision: null,
        newRevision: expectedRevision,
        state: "closed",
        manifestHash: f.epoch.manifestHash,
        deploymentRevision: f.epoch.deploymentRevision,
        requestHash: seedHash,
      };
    await f.db
      .prepare(
        "UPDATE release_maintenance SET operation_id=?,request_hash=?,receipt=? WHERE singleton=1",
      )
      .bind(seedOperation, seedHash, JSON.stringify(seedReceipt))
      .run();
    await f.db
      .prepare(
        "INSERT INTO release_maintenance_operations VALUES(?,'initialize',?,NULL,?,?,?,?,?)",
      )
      .bind(
        seedOperation,
        seedHash,
        expectedRevision,
        f.epoch.manifestHash,
        f.epoch.deploymentRevision,
        JSON.stringify(seedReceipt),
        new Date().toISOString(),
      )
      .run();
    api.bindProductionReleaseMaintenance(f.db, authority);
    await api
      .createReviewedProductionAdmissionController({
        database: f.db,
        authority,
        root,
      })
      .close(action.approvalId, transition);
    f.epoch.revision = revision;
    admissionState = await api.verifyReviewedProductionAdmissionState(
      f.db,
      authority,
      root,
    );
    await sourceBucket.put(
      "control/epoch.json",
      canonical(snapshotEpoch(f.epoch)),
    );
    open = async () => {
      const input = {
        operationId: crypto.randomUUID(),
        expectedRevision: f.epoch.revision,
        revision: crypto.randomUUID(),
        manifestHash: f.epoch.manifestHash,
      };
      const approval = {
        ...action,
        approvalId: "synthetic:open",
        action: "open",
        inputDigest: await api.releaseDigest(
          canonical({ action: "open", input }),
        ),
      };
      const openRoot = {
        read: async () => approval,
        readOperation: async () => approval,
      };
      await api
        .createReviewedProductionAdmissionController({
          database: f.db,
          authority,
          root: openRoot,
        })
        .open(approval.approvalId, input);
      f.epoch.state = "open";
      f.epoch.revision = input.revision;
      await sourceBucket.put(
        "control/epoch.json",
        canonical(snapshotEpoch(f.epoch)),
      );
    };
    return { operationId, revision };
  }
  async function attachProof(value) {
    proof = value;
    summary = api.productionBackupAggregateProofSummary(proof);
    const anchor = structuredClone(f.roots.get(f.options.approvalId));
    anchor.protection = {
      artifactRef: summary.core.protectedArtifact.ref,
      artifactSha256: summary.core.protectedArtifact.ciphertextSha256,
      restoreEvidenceSha256: summary.aggregateSha256,
      sourceResourceId: sourceDatabaseId,
      targetResourceId: targetDatabaseId,
      sourceSnapshotSha256: summary.snapshotSha256,
    };
    anchor.closeOperationId = (
      await nativeDb
        .prepare(
          "SELECT operation_id FROM release_maintenance WHERE singleton=1",
        )
        .first()
    ).operation_id;
    anchor.closedEpoch = structuredClone(f.epoch);
    anchor.beforeDataHash = migrationDigest(
      await migrationDataSnapshot(nativeDb),
    );
    f.roots.set(anchor.approvalId, anchor);
    f.options.verification = api.createPersonalReleaseVerification({
      database: f.db,
      authority,
      admissionState,
      aggregate: {
        async verify(value) {
          verificationCalls++;
          return aggregate.verify(value);
        },
      },
      proof,
    });
    f.options.migrationPort = api.createProductionPersonalMigrationPort({
      database: f.db,
      authority,
      admissionState,
      approvalRoot: f.options.approvalRoot,
      approvalId: f.options.approvalId,
    });
    return proof;
  }
  async function protect() {
    return attachProof(await aggregate.captureAndRestore(input));
  }
  return {
    ...f,
    api,
    mf,
    nativeDb,
    targetDb,
    sourceBucket,
    targetBucket,
    config,
    resources,
    service,
    rpc,
    aggregateOptions: options,
    aggregate,
    input,
    content,
    assetKey,
    close,
    protect,
    attachProof,
    reopen: () => open(),
    personalMigrationPort: () =>
      api.createProductionPersonalMigrationPort({
        database: f.db,
        authority,
        admissionState,
        approvalRoot: f.options.approvalRoot,
        approvalId: f.options.approvalId,
      }),
    get proof() {
      return proof;
    },
    get summary() {
      return summary;
    },
    get seals() {
      return seals;
    },
    get verificationCalls() {
      return verificationCalls;
    },
  };
}
