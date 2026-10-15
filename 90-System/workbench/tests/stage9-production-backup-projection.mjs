// Real frozen application SQL, disposable SQLite/R2, synthetic rows and an ephemeral key.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
import { reviewedMigrationSteps } from "../scripts/production-migration-ledger.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage9-projection-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-backup-adapters.ts";',
      'export * from "./cloud/production-backup-projection.ts";',
      'export * from "./cloud/learning/model-ledger.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "projection.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "projection.mjs")));
const canonical = api.productionBackupCanonicalJson;
const bytes = (value) => new TextEncoder().encode(canonical(value));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const clone = (value) => structuredClone(value);
const decode = (value) => JSON.parse(new TextDecoder().decode(value));
const id = () => crypto.randomUUID();
const sourceRevision = "c".repeat(40);
const time = "2026-10-13T12:00:00.000Z";
const later = "2026-10-13T12:00:00.010Z";
const retention = "2026-10-20T12:00:00.000Z";
const limits = {
  maxRows: 1000,
  maxBytes: 1024 * 1024,
  maxJobs: 100,
  maxNodes: 10000,
  maxAssetEntries: 100,
};
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};
const reject = (promise, expected = "CAPTURE_INCOMPLETE") =>
  assert.rejects(promise, code(expected));
const projection = (options = {}) =>
  api.createApplicationBackupProjection({
    schemaProfile: "stage8-6264621",
    limits,
    ...options,
  });

// Retain the existing SQLite D1 helper, adding D1's optional first(column)
// projection so the concrete backup adapter counts real rows correctly.
function d1(sql) {
  const base = sqliteD1(sql);
  const wrap = (statement) => ({
    ...statement,
    bind(...bindings) {
      return wrap(statement.bind(...bindings));
    },
    async first(column) {
      const row = await statement.first();
      return row && column ? row[column] : row;
    },
  });
  return { ...base, prepare: (query) => wrap(base.prepare(query)) };
}

function database(t, complete = true) {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  t.after(() => sql.close());
  if (complete) {
    for (const name of [
      "schema.sql",
      "migrations/0001-task-sync-and-practice-archives.sql",
      "migrations/0002-isolated-account-preview.sql",
      "migrations/0003-owner-task-content.sql",
      "migrations/0004-student-email.sql",
      "migrations/0005-password-reset.sql",
    ])
      sql.exec(fs.readFileSync(path.join(app, "cloud", name), "utf8"));
    // Includes real trigger bodies and the reviewed stage 3 statement plan.
    if (complete !== "legacy")
      // Frozen C-class stage8-6264621 profile covers 0006–0011 only; the 1.0
      // launch backs up D1 by export instead, so 0012 stays outside it.
      for (const step of reviewedMigrationSteps().filter(
        (item) => item.id <= "0011",
      ))
        for (const definition of step.definitions) sql.exec(definition.sql);
  }
  return { sql, db: d1(sql) };
}

const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
function snapshot(sql) {
  const schema = sql
    .prepare(
      "SELECT type,name,tbl_name AS tableName,sql FROM sqlite_schema WHERE lower(name) NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL ORDER BY type,name",
    )
    .all()
    .map((row) => ({ ...row }));
  const tables = schema
    .filter((entry) => entry.type === "table")
    .map((entry) => {
      const columns = sql
        .prepare(`PRAGMA table_xinfo(${quote(entry.name)})`)
        .all()
        .map((row) => row.name);
      const rows = sql
        .prepare(`SELECT * FROM ${quote(entry.name)}`)
        .all()
        .map((row) => ({ ...row }))
        .sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1));
      return { name: entry.name, columns, rows };
    });
  return {
    schema,
    tables,
    foreignKeyViolations: sql.prepare("PRAGMA foreign_key_check").all().length,
  };
}
const table = (image, name) =>
  image.tables.find((entry) => entry.name === name);
const projectTable = (p, image, name) =>
  p.jobProjector({ table: name, ...table(image, name) });

const assetBytes = new Uint8Array([4, 8, 16]);
const previewBytes = new Uint8Array([5, 9, 17]);
const spareAssetBytes = new Uint8Array([6, 10, 18]);
const assetKey = `__private/files/${hash(assetBytes)}.bin`;
const previewKey = `__private/files/${hash(previewBytes)}.bin`;
const spareAssetKey = `__private/files/${hash(spareAssetBytes)}.bin`;
const assetSource = new Map([
  [assetKey, assetBytes],
  [previewKey, previewBytes],
  [spareAssetKey, spareAssetBytes],
]);

const assetEncryptionKey = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
assert.equal(assetEncryptionKey.extractable, false);
const assetEncryption = api.createWebCryptoBackupSealer({
  key: assetEncryptionKey,
  limits: {
    maxPlaintextBytes: 1024 * 1024,
    maxCiphertextBytes: 1024 * 1024 + 1024,
    maxAadBytes: 16384,
  },
});

// Synthetic standalone ASSETS evidence: full independent byte inventories and
// a private encrypted artifact are read by the module itself. No callback can
// assert completeness, and no production binding or admission is supplied.
function assetCoverage({
  omit = [],
  mutateManifest,
  corruptCiphertext = false,
  wrongScope = false,
  targetReadbackMismatch = false,
  targetPrefixMismatch = false,
  artifactRereadMismatch = false,
  sourceVersionDrift = false,
  targetPort,
  repositoryPort,
  epochPort,
  artifactPrefix = "asset-backups/",
  sourceNamespacePrefix = "__private/files/",
} = {}) {
  const serial = id();
  const source = new Map(
    [...assetSource].map(([key, content]) => [key, Uint8Array.from(content)]),
  );
  class TargetAssetMap extends Map {
    get(key) {
      return super.get(`assets/${key}`);
    }
    set(key, value) {
      return super.set(`assets/${key}`, value);
    }
    *[Symbol.iterator]() {
      for (const [key, value] of super.entries())
        yield [key.slice("assets/".length), value];
    }
  }
  const target = new TargetAssetMap(
    [...source].map(([key, content]) => [key, Uint8Array.from(content)]),
  );
  const records = new Map();
  const sourceVersion = "synthetic-assets-source-v1";
  const targetVersion = "synthetic-assets-target-v1";
  const epoch = {
    state: "closed",
    revision: id(),
    manifestHash: hash(bytes([serial, "synthetic-closed-assets-manifest"])),
    deploymentRevision: "synthetic_assets_stage9",
  };
  const inventory = (objects) =>
    [...objects].map(([key, content]) => ({
      key,
      sha256: hash(content),
      bytes: content.byteLength,
    }));
  const sourceIdentity = {
    handle: source,
    resourceId: `assets:synthetic:source:${serial}`,
    namespace: {
      prefix: sourceNamespacePrefix,
      evidenceRef: "synthetic:assets:source-inventory",
    },
  };
  const targetIdentity = targetPort?.identity ?? {
    handle: target,
    resourceId: `assets:synthetic:independent-target:${serial}`,
    namespace: {
      prefix: "assets/",
      evidenceRef: "synthetic:assets:target-inventory",
    },
  };
  const repository = repositoryPort ?? {
    identity: {
      handle: records,
      resourceId: `r2:synthetic:private-assets-backup:${serial}`,
      namespace: {
        prefix: "asset-backups/",
        evidenceRef: "synthetic:private:existing-backup-inventory",
      },
    },
    async put(ref, record) {
      const existing = records.get(ref);
      if (existing) {
        assert.deepEqual(existing, record);
        return;
      }
      records.set(ref, clone(record));
    },
    async read(ref) {
      const record = records.get(ref);
      return record ? clone(record) : null;
    },
  };
  const manifest = {
    format: "unnc-legacy-assets-v1",
    sourceResourceId: sourceIdentity.resourceId,
    targetResourceId: targetIdentity.resourceId,
    revision: sourceVersion,
    entries: inventory(source).filter((entry) => !omit.includes(entry.key)),
  };
  const calls = { capture: 0, verify: 0 };
  const versions = { source: 0 };
  const artifactReads = new Map();
  const port = {
    source: {
      identity: sourceIdentity,
      async version() {
        versions.source++;
        return sourceVersionDrift && versions.source > 1
          ? "synthetic-assets-source-v2"
          : sourceVersion;
      },
      async list() {
        return inventory(source);
      },
      async read(key) {
        const content = source.get(key);
        return content ? Uint8Array.from(content) : null;
      },
    },
    target: {
      identity: targetIdentity,
      async version() {
        return targetPort ? targetPort.version() : targetVersion;
      },
      async list() {
        // Count actual independent inventory/readback passes, not attestations.
        calls.verify++;
        if (targetPort) return targetPort.list();
        // Target ports expose actual physical keys, including their namespace.
        const listed = inventory(Map.prototype.entries.call(target));
        return targetPrefixMismatch
          ? listed.map((entry) => ({
              ...entry,
              key: entry.key.replace(/^assets\//, "outside/"),
            }))
          : listed;
      },
      async read(key) {
        const content = targetPort
          ? await targetPort.read(key)
          : key.startsWith("assets/")
            ? target.get(key.slice("assets/".length))
            : null;
        if (!content) return null;
        const result = Uint8Array.from(content);
        if (targetReadbackMismatch && result.length) result[0] ^= 1;
        return result;
      },
    },
    repository: {
      ...repository,
      async read(ref) {
        const count = (artifactReads.get(ref) ?? 0) + 1;
        artifactReads.set(ref, count);
        const record = await repository.read(ref);
        if (artifactRereadMismatch && count > 1 && record)
          record.ciphertext[record.ciphertext.length - 1] ^= 1;
        return record;
      },
    },
    crypto: assetEncryption,
    async epoch() {
      return epochPort ? epochPort() : clone(epoch);
    },
    async capture(snapshotSha256) {
      calls.capture++;
      const currentEpoch = await port.epoch();
      const currentSourceVersion = await port.source.version();
      const currentTargetVersion = await port.target.version();
      const artifactRef = `${artifactPrefix}${hash(
        bytes({
          snapshotSha256,
          manifest,
          sourceVersion: currentSourceVersion,
          targetVersion: currentTargetVersion,
          epoch: currentEpoch,
          repositoryResourceId: repository.identity.resourceId,
          sourceNamespace: sourceIdentity.namespace,
          targetNamespace: targetIdentity.namespace,
          repositoryNamespace: repository.identity.namespace,
        }),
      )}.backup`;
      const scope = await api.legacyAssetArtifactScope({
        snapshotSha256,
        manifest,
        sourceVersion: currentSourceVersion,
        targetVersion: currentTargetVersion,
        epoch: currentEpoch,
        repositoryResourceId: repository.identity.resourceId,
        artifactRef,
        sourceNamespace: sourceIdentity.namespace,
        targetNamespace: targetIdentity.namespace,
        repositoryNamespace: repository.identity.namespace,
      });
      if (!(await repository.read(artifactRef))) {
        const graph = {
          format: "unnc-legacy-assets-protected-v1",
          scope: wrongScope
            ? { ...scope, snapshotSha256: "f".repeat(64) }
            : scope,
          manifest: clone(manifest),
          objects: manifest.entries.map((entry) => ({
            key: entry.key,
            bytes: [...source.get(entry.key)],
          })),
        };
        const plaintext = bytes(graph);
        const aad = bytes(scope);
        const ciphertext = await assetEncryption.seal(plaintext, aad);
        // Update the outer hash too: AEAD, rather than a stale digest alone,
        // must reject this altered ciphertext.
        if (corruptCiphertext) ciphertext[ciphertext.length - 1] ^= 1;
        await repository.put(artifactRef, {
          ciphertext,
          metadata: {
            format: "unnc-protected-backup-v1",
            ciphertextSha256: hash(ciphertext),
            ciphertextBytes: ciphertext.byteLength,
            plaintextSha256: hash(plaintext),
            plaintextBytes: plaintext.byteLength,
            aadSha256: hash(aad),
          },
        });
      }
      const publicManifest = clone(manifest);
      mutateManifest?.(publicManifest);
      return { manifest: publicManifest, artifactRef };
    },
  };
  return { port, source, target, records, epoch, calls };
}

function fixture(t, { materials = false, work = false, assets = false } = {}) {
  const f = database(t);
  const ids = Object.fromEntries(
    [
      "owner",
      "course",
      "version",
      "material",
      "original",
      "intake",
      "session",
      "sessionRevision",
      "answer",
      "gradeOperation",
      "gradeAttempt",
      "materialAttempt",
      "modelOperation",
      "budgetAttempt",
      "unknownBudgetAttempt",
      "settledBudgetAttempt",
      "budgetOperation",
      "executionOperation",
      "executionAttempt",
      "legacyOperation",
      "legacyAttempt",
      "closedRevision",
      "releaseOperation",
    ].map((name) => [name, id()]),
  );
  const originalBytes = new Uint8Array([0, 255, 128, 42]);
  const cleanBytes = new Uint8Array([1, 2, 3, 4]);
  const originalKey = `original/${ids.owner}/${ids.original}`;
  const cleanKey = `clean/${ids.version}/synthetic-v1/1/${hash(cleanBytes)}`;
  f.sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_HASH_ONLY','user',1,NULL)",
    )
    .run(ids.owner, "Synthetic_A");
  if (materials || work) {
    f.sql.prepare("INSERT INTO course_catalog VALUES(?,?)").run(
      ids.course,
      canonical({
        courseId: ids.course,
        academicYear: "2026-2027",
        term: "semester_1",
        name: "Synthetic course",
        code: "SYNTH",
        aliases: [],
      }),
    );
    const version = {
      materialId: ids.material,
      materialVersionId: ids.version,
      courseId: ids.course,
      serverSha256: hash(originalBytes),
      canonicalSha256: hash(cleanBytes),
      byteLength: originalBytes.byteLength,
      mediaType: "application/pdf",
      sourceUnit: "page",
      pageCount: 1,
      revision: "synthetic-v1",
    };
    const manifest = {
      materialVersionId: ids.version,
      revision: version.revision,
      sanitizerVersion: "synthetic-only-v1",
      state: "ready",
      pages: [{ page: 1, state: "verified", cleanRef: cleanKey, reason: null }],
    };
    f.sql
      .prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)")
      .run(
        ids.version,
        ids.material,
        ids.course,
        version.serverSha256,
        version.revision,
        canonical({ version, manifest }),
      );
    f.sql.prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)").run(
      ids.original,
      ids.owner,
      ids.intake,
      "synthetic-original-v1",
      canonical({
        original: {
          originalId: ids.original,
          ownerId: ids.owner,
          serverSha256: hash(originalBytes),
          privateStorageKey: originalKey,
        },
        intakeId: ids.intake,
        revision: "synthetic-original-v1",
      }),
    );
    const status = {
      contractVersion: "unnc-stage2-v1",
      intakeId: ids.intake,
      revision: "synthetic-intake-v1",
      state: work ? "parsing" : "awaiting_confirmation",
      attempt: 2,
      receipt: null,
      draft: null,
      failure: null,
      retentionUntil: retention,
      ...(work
        ? {
            modelJob: {
              operationId: ids.modelOperation,
              state: "unknown",
              revision: "synthetic-model-v1",
              attempt: 3,
            },
          }
        : {}),
    };
    f.sql
      .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)")
      .run(
        ids.intake,
        ids.owner,
        status.state,
        status.revision,
        status.attempt,
        retention,
        canonical({ ownerId: ids.owner, status }),
      );
  }
  if (assets)
    f.sql.prepare("INSERT INTO workbench_snapshot VALUES('personal',?)").run(
      canonical({
        fileAssets: { synthetic: { url: `/${assetKey}` } },
        previewAssets: {
          synthetic: {
            url: `/api/local/file?path=${encodeURIComponent(previewKey)}`,
          },
        },
      }),
    );
  if (work) seedWork(f, ids);
  return {
    ...f,
    ids,
    originalKey,
    cleanKey,
    originalBytes,
    cleanBytes,
    snapshot: () => snapshot(f.sql),
  };
}

function seedWork(f, ids) {
  const flatMaterialResult = {
    attemptId: ids.materialAttempt,
    intakeId: ids.intake,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: time,
    approvalId: "platform-ai-budget",
    reservedCostMicros: 1000000,
    operationId: ids.modelOperation,
    finishedAt: later,
    durationMs: 10,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  f.sql
    .prepare("INSERT INTO material_model_calls VALUES(?,?,'complete',?)")
    .run(ids.materialAttempt, ids.intake, canonical(flatMaterialResult));
  const sourceFingerprint = hash(bytes("synthetic-private-source"));
  const requestHash = hash(bytes("synthetic-private-request"));
  const session = {
    ownerId: ids.owner,
    sessionId: ids.session,
    revision: ids.sessionRevision,
    source: {
      selection: {
        materialVersionId: ids.version,
        setId: id(),
        setRevision: "synthetic-set-v1",
        questionIds: ["SYN-Q1"],
      },
      fingerprint: sourceFingerprint,
      questions: [
        {
          questionId: "SYN-Q1",
          prompt: "Synthetic question",
          sources: [{ page: 1, excerptHash: hash(bytes("synthetic-excerpt")) }],
        },
      ],
    },
    answers: [
      {
        answerId: ids.answer,
        questionId: "SYN-Q1",
        text: "Synthetic private answer",
        savedAt: time,
        grade: null,
      },
    ],
    job: {
      operationId: ids.gradeOperation,
      attemptId: ids.gradeAttempt,
      requestHash,
      state: "unknown",
      answerIds: [ids.answer],
      delivery: "possibly_sent",
    },
    state: "active",
    createdAt: time,
    updatedAt: time,
    archivedAt: null,
    retentionUntil: null,
  };
  f.sql
    .prepare("INSERT INTO private_learning_sessions VALUES(?,?,?,?,?,?,?)")
    .run(
      ids.owner,
      ids.session,
      ids.sessionRevision,
      session.state,
      time,
      time,
      canonical(session),
    );
  const start = {
    attemptId: ids.gradeAttempt,
    resource: { kind: "learning_session", id: ids.session },
    ownerId: ids.owner,
    payloadHash: requestHash,
    sourceFingerprint,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: time,
    approvalId: "platform-ai-budget",
    reservedCostMicros: 1000000,
    operationId: ids.gradeOperation,
  };
  const result = {
    ...start,
    finishedAt: later,
    durationMs: 10,
    outcome: "failed",
    code: "UNAVAILABLE",
    billing: "unknown",
    usage: null,
    providerRequestId: null,
  };
  // The real frozen 0009 schema accepts the historical bridge's v1 record.
  const record = {
    version: 1,
    start,
    binding: {
      purpose: "private_learning_grade",
      budgetStage: "acceptance",
      contextCharacters: 10,
      inputBytes: 40,
      maxOutputTokens: 32,
      grantRevision: "synthetic-grant-v1",
      actorHash: hash(bytes("synthetic-actor")),
      budgetRequestHash: hash(bytes("synthetic-budget-request")),
    },
    result,
    resultHash: hash(bytes(result)),
  };
  f.sql
    .prepare(
      "INSERT INTO private_learning_model_calls VALUES(?,?,?,'unknown',?)",
    )
    .run(ids.gradeAttempt, ids.owner, ids.session, canonical(record));
  const budgetRequest = {
    attemptId: ids.budgetAttempt,
    intakeId: ids.intake,
    operationId: ids.budgetOperation,
    budgetStage: "acceptance",
    model: "deepseek-flash",
    inputBytes: 40,
    maxOutputTokens: 32,
  };
  const reservation = {
    ...budgetRequest,
    requestHash: hash(bytes(budgetRequest)),
    reservedCostMicros: 1000000,
    reservedAt: time,
    dispatchedAt: null,
    settledAt: null,
    state: "reserved",
    resultHash: null,
  };
  const settled = (attemptId, state) => {
    const request = { ...budgetRequest, attemptId };
    return {
      ...reservation,
      ...request,
      requestHash: hash(bytes(request)),
      state,
      dispatchedAt: time,
      settledAt: later,
      resultHash: hash(bytes({ attemptId, billing: state })),
    };
  };
  f.sql
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('stage2-budget:platform-ai-budget',?)",
    )
    .run(
      canonical({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: hash(bytes("synthetic-budget-policy")),
        revision: 3,
        reservations: [
          reservation,
          settled(ids.unknownBudgetAttempt, "unknown"),
          settled(ids.settledBudgetAttempt, "consumed"),
        ],
      }),
    );
  for (const [owner, operationId, attemptId, state] of [
    [ids.owner, ids.executionOperation, ids.executionAttempt, "unknown"],
    ["", ids.legacyOperation, ids.legacyAttempt, "claimed"],
  ])
    f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
      `stage2-budget:execution.${owner}.${operationId}`,
      canonical({
        requestHash: hash(bytes([operationId, "synthetic-execution"])),
        actorHash: hash(bytes([owner, "synthetic-actor"])),
        attemptId,
        state,
      }),
    );
}

test("real frozen SQLite schema is inspectable but absent ASSETS cannot authorize the reference projector", async (t) => {
  const f = fixture(t),
    image = f.snapshot(),
    p = projection();
  assert.ok(image.tables.length > 50);
  assert.ok(image.schema.some((entry) => entry.type === "trigger"));
  assert.equal(image.foreignKeyViolations, 0);
  const coverage = await p.inspectCoverage(image);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.snapshotSha256, hash(bytes(image)));
  assert.equal(coverage.rows, 1);
  assert.deepEqual(coverage.legacyAssets, { state: "not-covered" });
  assert.equal(coverage.grantsProductionAdmission, false);
  await reject(p.referenceProjector(image));
});

test("original and verified clean references are exact and source-row hashes bind the complete durable intake row", async (t) => {
  const f = fixture(t, { work: true }),
    image = f.snapshot(),
    assets = assetCoverage(),
    p = projection({ legacyAssets: assets.port });
  const refs = await p.referenceProjector(image);
  assert.deepEqual(
    [...refs.objectReferences].sort((a, b) => a.store.localeCompare(b.store)),
    [
      { store: "clean", key: f.cleanKey, sha256: hash(f.cleanBytes) },
      { store: "originals", key: f.originalKey, sha256: hash(f.originalBytes) },
    ],
  );
  const intake = table(image, "material_intakes").rows[0],
    jobs = await projectTable(p, image, "material_intakes");
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    assert.equal(job.state, "in-flight");
    assert.deepEqual(job.rowReferences, [
      { table: "material_intakes", sha256: hash(bytes(intake)) },
    ]);
    assert.deepEqual(decode(job.payloadBytes).row, intake);
    assert.ok(refs.jobReferences.includes(job.id));
  }
  assert.equal((await p.referenceProjector(image)).jobReferences.length, 9);
});

test("unknown object reference shapes fail closed instead of dropping a nested private object", async (t) => {
  const f = fixture(t),
    p = projection({ legacyAssets: assetCoverage().port });
  for (const raw of [
    { nested: { originalObjectKey: "original/synthetic/unknown" } },
    { nested: { cleanUrl: "/synthetic-unreviewed-clean" } },
    { original: { privateStorageKey: "original/not-a-uuid/not-a-uuid" } },
  ]) {
    f.sql
      .prepare("INSERT OR REPLACE INTO workbench_snapshot VALUES('personal',?)")
      .run(canonical(raw));
    await reject(p.referenceProjector(f.snapshot()));
  }
});

test("unknown application schema and changed trigger string literals are not treated as equivalent coverage", async (t) => {
  for (const ddl of [
    "CREATE TABLE future_private_rows(id TEXT PRIMARY KEY,payload TEXT)",
    "ALTER TABLE auth_users ADD COLUMN future_scope TEXT",
    "CREATE INDEX future_private_index ON workbench_snapshot(payload)",
  ]) {
    const f = fixture(t);
    f.sql.exec(ddl);
    await reject(projection().inspectCoverage(f.snapshot()));
  }
  for (const literal of ["owner\tconflict", "IF NOT EXISTS"]) {
    const f = fixture(t),
      row = f.sql
        .prepare(
          "SELECT sql FROM sqlite_schema WHERE name='native_owner_insert'",
        )
        .get();
    assert.ok(row.sql.includes("'owner conflict'"));
    f.sql.exec("DROP TRIGGER native_owner_insert");
    f.sql.exec(row.sql.replace("'owner conflict'", `'${literal}'`));
    await reject(projection().inspectCoverage(f.snapshot()));
  }
});

test("operation identity includes its route while unknown states, billing and incomplete execution receipts reject", async (t) => {
  const f = fixture(t, { work: true }),
    operationId = id(),
    requestHash = hash(bytes("synthetic-operation-request")),
    p = projection({ legacyAssets: assetCoverage().port });
  for (const route of [
    "/api/local/v2/intake/confirm",
    "/api/local/v2/intake/cancel",
  ])
    f.sql
      .prepare(
        "INSERT INTO material_intake_operations VALUES(?,?,?,?,'pending',NULL,?)",
      )
      .run(f.ids.owner, route, operationId, requestHash, f.ids.intake);
  const pristine = f.snapshot(),
    operations = await projectTable(p, pristine, "material_intake_operations");
  assert.equal(operations.length, 2);
  assert.equal(new Set(operations.map((job) => job.id)).size, 2);
  for (const job of operations) {
    assert.equal(job.operationId, operationId);
    assert.equal(job.requestHash, requestHash);
    assert.equal(job.state, "in-flight");
  }
  for (const change of [
    (image) => {
      const row = table(image, "material_intakes").rows[0],
        payload = JSON.parse(row.payload);
      row.state = payload.status.state = "future_unreviewed";
      row.payload = canonical(payload);
    },
    (image) => {
      const row = table(image, "private_learning_sessions").rows[0],
        payload = JSON.parse(row.payload);
      payload.job.state = "grading";
      row.payload = canonical(payload);
    },
    (image) => {
      const row = table(image, "private_learning_model_calls").rows[0],
        payload = JSON.parse(row.payload);
      payload.version = 2;
      row.payload = canonical(payload);
    },
    (image) => {
      const row = table(image, "material_model_calls").rows[0],
        payload = JSON.parse(row.payload);
      assert.equal(row.state, "complete");
      payload.billing = "future";
      row.payload = canonical(payload);
    },
    (image) => {
      const row = table(image, "private_learning_model_calls").rows[0],
        payload = JSON.parse(row.payload);
      row.state = "complete";
      payload.result.billing = "future";
      payload.resultHash = hash(bytes(payload.result));
      row.payload = canonical(payload);
    },
    ...["complete", "captured"].map((state) => (image) => {
      const row = table(image, "workbench_snapshot").rows.find(
          (entry) =>
            entry.id ===
            `stage2-budget:execution.${f.ids.owner}.${f.ids.executionOperation}`,
        ),
        payload = JSON.parse(row.payload);
      assert.equal(payload.result, undefined);
      assert.equal(payload.receipt, undefined);
      payload.state = state;
      row.payload = canonical(payload);
    }),
  ]) {
    const image = clone(pristine);
    change(image);
    await reject(p.inspectCoverage(image));
  }
});

test("complete material calls with flat unknown billing and real v1 private work remain in-flight", async (t) => {
  const f = fixture(t, { work: true }),
    image = f.snapshot(),
    p = projection({ legacyAssets: assetCoverage().port });
  for (const name of [
    "material_model_calls",
    "private_learning_sessions",
    "private_learning_model_calls",
  ]) {
    const jobs = await projectTable(p, image, name),
      row = table(image, name).rows[0];
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].state, "in-flight");
    assert.deepEqual(jobs[0].rowReferences, [
      { table: name, sha256: hash(bytes(row)) },
    ]);
    assert.deepEqual(decode(jobs[0].payloadBytes).row, row);
  }
  const materialRow = table(image, "material_model_calls").rows[0];
  assert.equal(materialRow.state, "complete");
  assert.equal(JSON.parse(materialRow.payload).billing, "unknown");
});

test("actual reviewed learning ledger v1 writes project to exact pending and uncertain durable rows", async (t) => {
  const f = fixture(t, { work: true });
  const original = f.sql
    .prepare("SELECT * FROM private_learning_model_calls")
    .get();
  const { start, result } = JSON.parse(original.payload);
  f.sql
    .prepare("DELETE FROM private_learning_model_calls WHERE attempt_id=?")
    .run(start.attemptId);
  f.sql
    .prepare(
      "UPDATE private_learning_sessions SET payload=json_set(payload,'$.job.state','running') WHERE session_id=?",
    )
    .run(start.resource.id);
  const ledger = api.createReviewedLearningModelLedger({
    database: f.db,
    transactionChecks: async () => [
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user') THEN 1 ELSE 0 END",
        bindings: [start.ownerId],
      },
    ],
  });
  const p = projection();
  const check = async (state) => {
    const image = f.snapshot();
    const row = table(image, "private_learning_model_calls").rows[0];
    assert.equal(row.state, state);
    assert.equal(JSON.parse(row.payload).version, 1);
    const jobs = await projectTable(p, image, "private_learning_model_calls");
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].state, "in-flight");
    assert.deepEqual(jobs[0].rowReferences, [
      { table: "private_learning_model_calls", sha256: hash(bytes(row)) },
    ]);
    assert.deepEqual(decode(jobs[0].payloadBytes).row, row);
    return row.payload;
  };
  await ledger.begin(start);
  const pending = await check("pending");
  await ledger.begin(start);
  await ledger.beforeSend(start);
  assert.equal(await check("pending"), pending);
  await ledger.finish(result);
  const uncertain = await check("unknown");
  await ledger.finish(result);
  assert.equal(await check("unknown"), uncertain);
});

test("budget reservations and account or legacy execution snapshots preserve uncertain work without resending", async (t) => {
  const f = fixture(t, { work: true }),
    image = f.snapshot(),
    p = projection({ legacyAssets: assetCoverage().port }),
    jobs = await projectTable(p, image, "workbench_snapshot");
  assert.equal(jobs.length, 4);
  assert.equal(jobs.filter((job) => job.state === "pending").length, 1);
  assert.equal(jobs.filter((job) => job.state === "in-flight").length, 3);
  const reservations = jobs.filter(
    (job) =>
      decode(job.payloadBytes).row.id === "stage2-budget:platform-ai-budget",
  );
  assert.equal(reservations.length, 2);
  assert.ok(
    reservations.some((job) => job.operationId === f.ids.budgetOperation),
  );
  for (const job of jobs) {
    const payload = decode(job.payloadBytes);
    assert.deepEqual(job.rowReferences, [
      { table: "workbench_snapshot", sha256: hash(bytes(payload.row)) },
    ]);
    assert.equal(payload.table, "workbench_snapshot");
  }
  assert.equal((await p.inspectCoverage(image)).jobs, 9);
});

test("pending original artifacts require a captured-object hash resolver bound to the complete source row", async (t) => {
  const f = fixture(t, { materials: true });
  f.sql
    .prepare(
      "INSERT INTO material_intake_artifacts VALUES(?,?,?,?,?,'pending',NULL)",
    )
    .run(id(), f.ids.intake, f.ids.owner, f.originalKey, retention);
  const image = f.snapshot(),
    row = table(image, "material_intake_artifacts").rows[0];
  await reject(
    projection({ legacyAssets: assetCoverage().port }).referenceProjector(
      image,
    ),
  );
  const requests = [],
    p = projection({
      legacyAssets: assetCoverage().port,
      async resolveObjectHash(request) {
        requests.push(clone(request));
        assert.deepEqual(request, {
          store: "originals",
          key: f.originalKey,
          rowSha256: hash(bytes(row)),
        });
        return hash(f.originalBytes);
      },
    });
  const result = await p.referenceProjector(image);
  assert.equal(result.objectReferences.length, 2);
  assert.equal(result.jobReferences.length, 1);
  assert.ok(requests.length > 0);
  await reject(
    projection({
      legacyAssets: assetCoverage().port,
      resolveObjectHash: async () => "unknown-object-hash",
    }).referenceProjector(image),
  );
});

test("ASSETS coverage includes unreferenced deployed bytes and only opaque independent readback completes coverage", async (t) => {
  const f = fixture(t, { assets: true }),
    assets = assetCoverage(),
    p = projection({ legacyAssets: assets.port }),
    coverage = await p.inspectCoverage(f.snapshot());
  assert.equal(coverage.complete, true);
  assert.equal(coverage.legacyAssets.state, "covered");
  assert.equal(coverage.legacyAssets.entries, 3);
  assert.equal(assets.target.size, 3);
  assert.equal(
    hash(assets.target.get(spareAssetKey)),
    hash(assetSource.get(spareAssetKey)),
  );
  assert.equal(assets.calls.capture, 1);
  assert.equal(assets.calls.verify, 2);
  assert.equal(coverage.grantsProductionAdmission, false);
  assert.deepEqual(await p.referenceProjector(f.snapshot()), {
    objectReferences: [],
    jobReferences: [],
  });
});

test("omitted file or preview asset URLs and remote URLs cannot be hidden by a manifest proof", async (t) => {
  const f = fixture(t, { assets: true });
  for (const key of [assetKey, previewKey])
    await reject(
      projection({
        legacyAssets: assetCoverage({ omit: [key] }).port,
      }).inspectCoverage(f.snapshot()),
    );
  f.sql
    .prepare("UPDATE workbench_snapshot SET payload=? WHERE id='personal'")
    .run(
      canonical({
        fileAssets: { remote: { url: "https://synthetic.invalid/private" } },
      }),
    );
  await reject(
    projection({ legacyAssets: assetCoverage().port }).inspectCoverage(
      f.snapshot(),
    ),
  );
});

test("manifest, ciphertext, protected scope and actual target changes fail ASSETS coverage and cloned proofs reject", async (t) => {
  const f = fixture(t, { assets: true });
  assert.throws(
    () => projection({ legacyAssets: { verify: async () => true } }),
    code("INVALID_PORT"),
  );
  for (const legacyAssets of [
    assetCoverage({
      mutateManifest: (manifest) =>
        (manifest.entries[0].sha256 = "f".repeat(64)),
    }).port,
    assetCoverage({
      mutateManifest: (manifest) =>
        (manifest.entries[2].sha256 = "f".repeat(64)),
    }).port,
    assetCoverage({ corruptCiphertext: true }).port,
    assetCoverage({ wrongScope: true }).port,
    assetCoverage({ targetReadbackMismatch: true }).port,
    assetCoverage({ targetPrefixMismatch: true }).port,
    assetCoverage({ sourceNamespacePrefix: "outside/" }).port,
    assetCoverage({ artifactPrefix: "outside/" }).port,
    assetCoverage({ artifactRereadMismatch: true }).port,
    assetCoverage({ sourceVersionDrift: true }).port,
  ])
    await reject(projection({ legacyAssets }).inspectCoverage(f.snapshot()));
  const assets = assetCoverage(),
    p = projection({ legacyAssets: assets.port }),
    image = f.snapshot(),
    proof = await p.captureCoverageProof(image),
    summary = api.applicationBackupCoverageProofSummary(proof);
  assert.equal(summary.complete, true);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.equal(
    summary.legacyAssets.evidence.snapshotSha256,
    hash(bytes(image)),
  );
  assert.deepEqual(await p.verifyCoverageProof(proof, image), summary);
  assert.equal(assets.records.size, 1);
  for (const foreign of [clone(proof), summary]) {
    await reject(p.verifyCoverageProof(foreign, image), "INVALID_PROOF");
    assert.throws(
      () => api.applicationBackupCoverageProofSummary(foreign),
      code("INVALID_PROOF"),
    );
  }
  await reject(
    projection({ legacyAssets: assetCoverage().port }).verifyCoverageProof(
      proof,
      image,
    ),
    "INVALID_PROOF",
  );
  const stored = assets.records.values().next().value;
  const firstCiphertextSha256 = stored.metadata.ciphertextSha256;
  await p.inspectCoverage(image);
  assert.equal(assets.records.size, 1);
  assert.equal(
    assets.records.values().next().value.metadata.ciphertextSha256,
    firstCiphertextSha256,
  );
  assets.target.set(assetKey, new Uint8Array([7, 7, 7]));
  await reject(p.verifyCoverageProof(proof, image));
});

test("final ASSETS inventories reject late additions and deletions with unchanged version labels", async (t) => {
  const f = fixture(t, { assets: true });
  for (const side of ["source", "target"])
    for (const mutation of ["add", "delete"]) {
      const assets = assetCoverage();
      const read = assets.port[side].read.bind(assets.port[side]);
      let changed = false;
      assets.port[side].read = async (key) => {
        const value = await read(key);
        if (!changed) {
          changed = true;
          if (mutation === "add")
            assets[side].set("late.bin", new Uint8Array([9]));
          else assets[side].delete(key);
        }
        return value;
      };
      const beforeVersion = await assets.port[side].version();
      const beforeEpoch = await assets.port.epoch();
      await reject(
        projection({ legacyAssets: assets.port }).captureCoverageProof(
          f.snapshot(),
        ),
      );
      assert.equal(changed, true);
      assert.equal(await assets.port[side].version(), beforeVersion);
      assert.deepEqual(await assets.port.epoch(), beforeEpoch);
    }
});

test("aggregate row, byte, traversal, job and deployed-asset limits reject oversized coverage", async (t) => {
  const f = fixture(t, { work: true, assets: true });
  for (const constrained of [
    { maxRows: 1 },
    { maxBytes: 1 },
    { maxNodes: 1 },
    { maxJobs: 1 },
    { maxAssetEntries: 1 },
  ])
    await reject(
      projection({
        legacyAssets: assetCoverage().port,
        limits: { ...limits, ...constrained },
      }).inspectCoverage(f.snapshot()),
      "CAPTURE_LIMIT",
    );
});

test("explicit pre-migration legacy profile captures real old jobs and assets while stage 8 rejects that schema", async (t) => {
  const f = database(t, "legacy"),
    operationId = id(),
    assets = assetCoverage();
  f.sql
    .prepare("INSERT INTO workbench_snapshot VALUES('personal',?)")
    .run(canonical({ fileAssets: { synthetic: { url: `/${assetKey}` } } }));
  f.sql
    .prepare(
      "INSERT INTO cloud_reviews VALUES('synthetic-review','failed',?,NULL,NULL,NULL,NULL,'synthetic-error')",
    )
    .run(time);
  f.sql
    .prepare(
      "INSERT INTO recall_followups VALUES('synthetic-basis','SYN-Q1','failed',?,NULL)",
    )
    .run(time);
  f.sql
    .prepare("INSERT INTO cloud_sync VALUES('synthetic-sync',?,NULL,NULL)")
    .run(time);
  f.sql
    .prepare(
      "INSERT INTO task_checks VALUES('synthetic-page','SYN-T1','Synthetic task','synthetic-source',?,NULL)",
    )
    .run(time);
  f.sql
    .prepare(
      "INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at,next_attempt_at,attempts,error,conflict,result_page_id) VALUES(?,'synthetic-task','update','synthetic-v1','{}','{}',?,'uncertain',?,?,NULL,3,'synthetic-uncertainty',NULL,NULL)",
    )
    .run(operationId, hash(bytes("synthetic-legacy-task")), time, time);
  const image = snapshot(f.sql),
    p = projection({
      schemaProfile: "legacy-0005-6264621",
      legacyAssets: assets.port,
    }),
    coverage = await p.inspectCoverage(image);
  assert.equal(image.tables.length, 22);
  assert.equal(image.schema.length, 29);
  assert.equal(coverage.schemaProfile, "legacy-0005-6264621");
  assert.equal(coverage.complete, true);
  assert.equal(coverage.jobs, 5);
  assert.equal(coverage.grantsProductionAdmission, false);
  const jobs = await p
    .createDurableJobsPort({
      db: f.db,
      resourceId: "d1:synthetic:legacy:jobs",
      limits: {
        maxRows: 100,
        maxJobs: 100,
        maxBytes: 1024 * 1024,
        pageRows: 20,
      },
    })
    .capture();
  assert.equal(jobs.length, 5);
  assert.equal(jobs.filter((job) => job.state === "in-flight").length, 4);
  assert.equal(jobs.filter((job) => job.state === "pending").length, 1);
  const refs = await p.referenceProjector(image);
  assert.deepEqual(
    new Set(refs.jobReferences),
    new Set(jobs.map((job) => job.id)),
  );
  const captured = await api
    .createD1BackupPort({
      db: f.db,
      resourceId: "d1:synthetic:legacy:source",
      limits: {
        maxTables: 128,
        maxRows: 100,
        maxSchemaEntries: 256,
        maxDatabaseBytes: 1024 * 1024,
        pageRows: 20,
      },
      referenceProjector: p.referenceProjector,
    })
    .capture();
  assert.equal(captured.tables.length, 22);
  assert.equal(captured.jobReferences.length, 5);
  await reject(
    projection({ legacyAssets: assets.port }).inspectCoverage(image),
  );
  const firstDraftTable = reviewedMigrationSteps()[0].definitions.find(
    (definition) => definition.type === "table",
  );
  f.sql.exec(firstDraftTable.sql);
  await reject(p.inspectCoverage(snapshot(f.sql)));
});

test("actual source R2 and a single independent target bucket restore the frozen SQLite graph through a protected artifact", async (t) => {
  const f = fixture(t, { work: true, assets: true }),
    target = database(t, false),
    serial = id(),
    counts = { outbound: 0, seals: 0, opens: 0 },
    mf = new Miniflare({
      modules: true,
      script:
        "export default {fetch(){return new Response('synthetic projection only')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      r2Buckets: {
        ORIGINALS: `stage9-source-original-${serial}`,
        CLEAN: `stage9-source-clean-${serial}`,
        TARGET: `stage9-independent-target-${serial}`,
      },
      r2Persist: false,
      outboundService() {
        counts.outbound++;
        throw Error("External projection IO forbidden");
      },
    });
  t.after(async () => {
    await mf.dispose();
    assert.equal(counts.outbound, 0);
  });
  const originals = await mf.getR2Bucket("ORIGINALS"),
    clean = await mf.getR2Bucket("CLEAN"),
    targetBucket = await mf.getR2Bucket("TARGET");
  const privateMetadata = {
    httpMetadata: {
      contentType: "application/octet-stream",
      cacheControl: "private, no-store",
    },
    customMetadata: { audience: "private", fixture: "synthetic-only" },
  };
  await originals.put(f.originalKey, f.originalBytes, privateMetadata);
  await clean.put(f.cleanKey, f.cleanBytes, privateMetadata);
  const unreferencedKey = "original/synthetic/unreferenced";
  const unreferencedBytes = new Uint8Array([99, 0, 255]);
  await originals.put(unreferencedKey, unreferencedBytes, privateMetadata);
  for (const [legacyKey, content] of assetSource)
    await targetBucket.put(`assets/${legacyKey}`, content, privateMetadata);
  const manifestHash = hash(bytes("synthetic-closed-manifest"));
  f.sql
    .prepare(
      "INSERT INTO release_maintenance VALUES(1,'closed',?,?,'synthetic_stage9','confirmed',?,?,?)",
    )
    .run(
      f.ids.closedRevision,
      manifestHash,
      f.ids.releaseOperation,
      hash(bytes("synthetic-release-request")),
      canonical({ status: "synthetic-only" }),
    );
  const readEpoch = async () => {
    const row = f.sql
      .prepare("SELECT * FROM release_maintenance WHERE singleton=1")
      .get();
    return {
      state: row.state,
      revision: row.revision,
      manifestHash: row.manifest_hash,
      deploymentRevision: row.deployment_revision,
    };
  };
  const assetsRepository = api.createR2ProtectedArtifactRepository({
    bucket: originals,
    resourceId: `r2:stage9:source:originals:${serial}`,
    prefix: "backups/",
    evidenceRef: "synthetic:existing-private-r2-backup-namespace",
    limits: {
      maxArtifactBytes: 2 * 1024 * 1024 + 1024,
      maxPlaintextBytes: 2 * 1024 * 1024,
    },
  });
  const assets = assetCoverage({
      epochPort: readEpoch,
      repositoryPort: assetsRepository,
      artifactPrefix: "backups/assets/",
      targetPort: {
        identity: {
          handle: targetBucket,
          resourceId: `r2:stage9:target:${serial}`,
          namespace: {
            prefix: "assets/",
            evidenceRef: "synthetic:scoped-inventory:assets/",
          },
        },
        async version() {
          return "synthetic-assets-target-v1";
        },
        async list() {
          const listed = await targetBucket.list({
            prefix: "assets/",
            include: ["httpMetadata", "customMetadata"],
          });
          assert.equal(listed.truncated, false);
          return Promise.all(
            listed.objects.map(async (entry) => {
              const actual = await targetBucket.get(entry.key);
              assert.ok(actual);
              assert.equal(
                actual.httpMetadata.cacheControl,
                "private, no-store",
              );
              assert.deepEqual(
                actual.customMetadata,
                privateMetadata.customMetadata,
              );
              const content = new Uint8Array(await actual.arrayBuffer());
              return {
                key: entry.key,
                sha256: hash(content),
                bytes: content.byteLength,
              };
            }),
          );
        },
        async read(physicalKey) {
          const actual = await targetBucket.get(physicalKey);
          return actual ? new Uint8Array(await actual.arrayBuffer()) : null;
        },
      },
    }),
    p = projection({ legacyAssets: assets.port }),
    d1Limits = {
      maxTables: 128,
      maxRows: 1000,
      maxSchemaEntries: 256,
      maxDatabaseBytes: 1024 * 1024,
      pageRows: 20,
    },
    jobsLimits = {
      maxRows: 1000,
      maxJobs: 100,
      maxBytes: 1024 * 1024,
      pageRows: 20,
    };
  const sourceDatabase = api.createD1BackupPort({
    db: f.db,
    resourceId: `d1:stage9:source:${serial}`,
    limits: d1Limits,
    referenceProjector: p.referenceProjector,
  });
  const targetDatabase = api.createD1BackupPort({
    db: target.db,
    resourceId: `d1:stage9:target:${serial}`,
    limits: d1Limits,
    referenceProjector(image) {
      // This exception is confined to a physically empty independent target.
      if (
        !image.schema.length &&
        !image.tables.length &&
        image.foreignKeyViolations === 0
      )
        return { objectReferences: [], jobReferences: [] };
      return p.referenceProjector(image);
    },
  });
  const targetJobs = p.createDurableJobsPort({
    db: target.db,
    resourceId: `d1:stage9:target:${serial}:jobs`,
    limits: jobsLimits,
  });
  const storageLimits = {
    maxObjects: 16,
    maxObjectBytes: 4096,
    maxTotalBytes: 8192,
    maxPages: 16,
    pageSize: 1,
  };
  const storage = (bucket, resourceId, prefix) =>
    api.createR2BackupStoragePort({
      bucket,
      resourceId,
      prefix,
      scope: "prefix",
      evidenceRef: `synthetic:scoped-inventory:${prefix}`,
      limits: storageLimits,
    });
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  assert.equal(key.extractable, false);
  const cryptoPort = api.createWebCryptoBackupSealer({
    key,
    limits: {
      maxPlaintextBytes: 2 * 1024 * 1024,
      maxCiphertextBytes: 2 * 1024 * 1024 + 1024,
      maxAadBytes: 16384,
    },
  });
  const artifactRef = "backups/synthetic/fixed.backup";
  const repository = api.createR2ProtectedArtifactRepository({
    bucket: originals,
    resourceId: `r2:stage9:source:originals:${serial}`,
    prefix: "backups/",
    evidenceRef: "synthetic:existing-private-r2-backup-namespace",
    limits: {
      maxArtifactBytes: 2 * 1024 * 1024 + 1024,
      maxPlaintextBytes: 2 * 1024 * 1024,
    },
  });
  const coordinator = api.createProtectedProductionBackupCoordinator({
    epoch: {
      read: readEpoch,
    },
    source: {
      database: sourceDatabase,
      originals: storage(
        originals,
        `r2:stage9:source:originals:${serial}`,
        "original/",
      ),
      clean: storage(clean, `r2:stage9:source:clean:${serial}`, "clean/"),
      jobs: p.createDurableJobsPort({
        db: f.db,
        resourceId: `d1:stage9:source:${serial}:jobs`,
        limits: jobsLimits,
      }),
    },
    target: {
      database: targetDatabase,
      originals: storage(
        targetBucket,
        `r2:stage9:target:${serial}`,
        "original/",
      ),
      clean: storage(targetBucket, `r2:stage9:target:${serial}`, "clean/"),
      jobs: {
        ...targetJobs,
        async capture(gate) {
          const empty =
            target.sql
              .prepare(
                "SELECT count(*) AS n FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL",
              )
              .get().n === 0;
          return empty ? [] : targetJobs.capture(gate);
        },
      },
    },
    artifact: {
      ref: artifactRef,
      repository,
      crypto: {
        ...cryptoPort,
        async seal(plaintext, aad) {
          counts.seals++;
          return cryptoPort.seal(plaintext, aad);
        },
        async open(ciphertext, aad) {
          counts.opens++;
          return cryptoPort.open(ciphertext, aad);
        },
      },
    },
  });
  const proof = await coordinator.captureAndRestore({ sourceRevision });
  const summary = await coordinator.verify(proof, {
    sourceRevision,
    closedRevision: f.ids.closedRevision,
    manifestHash,
  });
  assert.equal(summary.protectedArtifactPersisted, true);
  assert.equal(summary.actualIndependentReadback, true);
  assert.equal(summary.grantsProductionAdmission, false);
  assert.equal(summary.objectCount, 3);
  assert.equal(summary.jobCount, 9);
  assert.equal(counts.seals, 1);
  assert.ok(counts.opens >= 2);
  assert.deepEqual(snapshot(target.sql), f.snapshot());
  assert.equal(target.sql.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.deepEqual(
    await targetDatabase.capture(),
    await sourceDatabase.capture(),
  );
  for (const [objectKey, content] of [
    [f.originalKey, f.originalBytes],
    [f.cleanKey, f.cleanBytes],
    [unreferencedKey, unreferencedBytes],
  ]) {
    const object = await targetBucket.get(objectKey);
    assert.ok(object);
    assert.equal(
      hash(new Uint8Array(await object.arrayBuffer())),
      hash(content),
    );
    assert.equal(object.httpMetadata.cacheControl, "private, no-store");
    assert.deepEqual(object.customMetadata, privateMetadata.customMetadata);
  }
  assert.equal(
    (await originals.list({ prefix: "backups/synthetic/" })).objects.length,
    1,
  );
  const assetsProof = await p.captureCoverageProof(f.snapshot());
  const assetsSummary = await p.verifyCoverageProof(assetsProof, f.snapshot());
  assert.equal(assetsSummary.legacyAssets.entries, 3);
  assert.equal(
    assetsSummary.legacyAssets.evidence.targetResourceId,
    `r2:stage9:target:${serial}`,
  );
  assert.equal(
    assetsSummary.legacyAssets.evidence.targetNamespace.prefix,
    "assets/",
  );
  assert.equal(
    assetsSummary.legacyAssets.evidence.repositoryNamespace.prefix,
    "backups/",
  );
  assert.equal(
    assetsSummary.legacyAssets.evidence.closedRevision,
    summary.closedRevision,
  );
  assert.equal(
    assetsSummary.legacyAssets.evidence.manifestHash,
    summary.manifestHash,
  );
  assert.equal(
    assetsSummary.legacyAssets.evidence.artifact.repositoryResourceId,
    summary.protectedArtifact.repositoryResourceId,
  );
  assert.notEqual(
    assetsSummary.legacyAssets.evidence.artifact.ref,
    artifactRef,
  );
  assert.equal(
    (await originals.list({ prefix: "backups/assets/" })).objects.length,
    1,
  );
  assert.equal(
    (await originals.list({ prefix: "backups/" })).objects.length,
    2,
  );
  assert.equal(
    (await targetBucket.list({ prefix: "assets/" })).objects.length,
    3,
  );
  for (const [legacyKey, content] of assetSource) {
    const actual = await targetBucket.get(`assets/${legacyKey}`);
    assert.ok(actual);
    assert.equal(
      hash(new Uint8Array(await actual.arrayBuffer())),
      hash(content),
    );
  }
  assert.equal(
    (await targetBucket.list({ prefix: "backups/" })).objects.length,
    0,
  );
  const persisted = await repository.read(artifactRef);
  assert.ok(persisted);
  assert.equal(
    hash(persisted.ciphertext),
    summary.protectedArtifact.ciphertextSha256,
  );
  assert.equal(
    persisted.metadata.plaintextSha256,
    summary.protectedArtifact.plaintextSha256,
  );
  await reject(
    coordinator.verify(clone(proof), {
      sourceRevision,
      closedRevision: f.ids.closedRevision,
      manifestHash,
    }),
    "INVALID_PROOF",
  );
  const safeSummary = canonical(summary);
  assert.equal(safeSummary.includes("Synthetic private answer"), false);
  assert.equal(safeSummary.includes(f.originalKey), false);
  assert.equal(safeSummary.includes(f.cleanKey), false);
  const safeAssetsSummary = canonical(assetsSummary);
  assert.equal(safeAssetsSummary.includes("Synthetic private answer"), false);
  assert.equal(safeAssetsSummary.includes("rawResponse"), false);
  await targetBucket.put(
    `assets/${assetKey}`,
    new Uint8Array([7, 7, 7]),
    privateMetadata,
  );
  await reject(p.verifyCoverageProof(assetsProof, f.snapshot()));
  await reject(
    coordinator.verify(proof, {
      sourceRevision,
      closedRevision: f.ids.closedRevision,
      manifestHash,
    }),
  );
});
