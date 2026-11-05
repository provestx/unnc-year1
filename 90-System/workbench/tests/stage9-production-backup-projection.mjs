import { createTestSchema } from "./fixtures/test-schema.mjs";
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
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { personalMaterialsSchemaPlan } from "../scripts/personal-materials-schema-plan.mjs";
import { reviewedMigrationSteps } from "../scripts/production-migration-ledger.mjs";
import { taskMaterialSchemaPlan } from "../scripts/task-material-schema-plan.mjs";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";
import {
  sealSyntheticPlanCSource,
  sealSyntheticPlanCAssets,
  rehearseSyntheticPlanC,
} from "../scripts/plan-c-synthetic-restore.mjs";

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
      'export * from "./cloud/intake/dispatch-cutover.ts";',
      'export * from "./cloud/intake/visual-batch-state.ts";',
      'export {linkSiteTaskMaterial} from "./cloud/site-tasks.ts";',
      'export {readOwnTaskDetail} from "./cloud/task-details.ts";',
      'export * from "./cloud/learning/model-ledger.ts";',
      'export { SYNTHETIC_CAPTURE } from "./lib/learning/synthetic-capture-scope.ts";',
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

test("0015 local proposal is hash pinned and cannot replace older approval", () => {
  const plan = taskMaterialSchemaPlan();
  assert.equal(plan.dependsOn, "0014");
  assert.equal(plan.backupProfile, "task-material-0015-v1");
  assert.throws(
    () => taskMaterialSchemaPlan(() => plan.sql + " -- drift"),
    /hash drift/,
  );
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
  if (complete)
    sql.exec(
      createTestSchema({
        profile: complete === "legacy" ? "before-0006" : "before-0012",
      }).sql,
    );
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

function insertRow(sql, name, row) {
  const columns = Object.keys(row);
  sql
    .prepare(
      `INSERT INTO ${quote(name)}(${columns.map(quote).join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
    )
    .run(...columns.map((column) => row[column]));
}

function seedPersonalName(
  f,
  versionId = f.ids.version,
  name = "SYNTHETIC_PERSONAL_NAME",
) {
  const receiptId = id(),
    operationId = id(),
    revision = id(),
    requestHash = hash(bytes([operationId, name]));
  const receipt = {
    receiptId,
    accountId: f.ids.owner,
    intakeId: f.ids.intake,
    originalId: f.ids.original,
    materialVersionId: versionId,
    committedAt: time,
    revokedAt: null,
  };
  insertRow(f.sql, "material_upload_receipts", {
    receipt_id: receiptId,
    owner_id: f.ids.owner,
    intake_id: f.ids.intake,
    original_id: f.ids.original,
    version_id: versionId,
    committed_at: time,
    revoked_at: null,
    payload: canonical(receipt),
  });
  insertRow(f.sql, "material_display_names", {
    owner_id: f.ids.owner,
    version_id: versionId,
    display_name: name,
    revision,
    updated_at: time,
  });
  insertRow(f.sql, "material_name_operations", {
    owner_id: f.ids.owner,
    operation_id: operationId,
    request_hash: requestHash,
    receipt: canonical({
      operationId,
      requestHash,
      material: {
        materialVersionId: versionId,
        displayName: name,
        revision,
        originalFilename: "synthetic.pdf",
      },
    }),
  });
}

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

function fixture(
  t,
  {
    materials = false,
    work = false,
    assets = false,
    profile = "stage8-6264621",
  } = {},
) {
  const f = database(t);
  if (profile !== "stage8-6264621") {
    for (const d of reviewedMigrationSteps().find((s) => s.id === "0012")
      .definitions)
      f.sql.exec(d.sql);
  }
  if (
    [
      "personal-0013-v1",
      "review-0014-v1",
      "task-material-0015-v1",
      "email-0016-v1",
    ].includes(profile)
  ) {
    f.sql.exec("BEGIN");
    f.sql.exec(personalMaterialsSchemaPlan().sql);
    f.sql.exec("COMMIT");
  }
  if (
    ["review-0014-v1", "task-material-0015-v1", "email-0016-v1"].includes(
      profile,
    )
  )
    f.sql.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/0014-review-preferences.sql"),
        "utf8",
      ),
    );
  if (["task-material-0015-v1", "email-0016-v1"].includes(profile))
    f.sql.exec(taskMaterialSchemaPlan().sql);
  if (profile === "email-0016-v1")
    f.sql.exec(emailVerificationSchemaPlan().sql);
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

test("0015 backup profile refuses the newer 0016 schema", async (t) => {
  const f = fixture(t, { profile: "task-material-0015-v1" });
  f.sql.exec(emailVerificationSchemaPlan().sql);
  await reject(
    projection({ schemaProfile: "task-material-0015-v1" }).inspectCoverage(
      f.snapshot(),
    ),
  );
});

test("0016 capture retains identity evidence and strictly rejects unknown schema and orphan records", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" }),
    invite = id(),
    revision = id();
  f.sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(f.ids.owner, "fixture@synthetic.invalid", revision, 1);
  f.sql
    .prepare(
      "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
    )
    .run(
      invite,
      "a".repeat(64),
      "guest@synthetic.invalid",
      f.ids.owner,
      1,
      1000,
    );
  f.sql
    .prepare(
      "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
    )
    .run(id(), invite, f.ids.owner, 1);
  f.sql
    .prepare(
      "INSERT INTO email_verification_challenges(id,user_id,purpose,email,email_revision,session_hash,code_digest,created_at,expires_at) VALUES(?,?,'bind-email',?,?,?,?,?,?)",
    )
    .run(
      id(),
      f.ids.owner,
      "fixture@synthetic.invalid",
      id(),
      "b".repeat(64),
      "c".repeat(64),
      1,
      1000,
    );
  const p = projection({ schemaProfile: "email-0016-v1" });
  const captured = f.snapshot(),
    coverage = await p.inspectCoverage(captured);
  assert.equal(coverage.schemaProfile, "email-0016-v1");
  assert.equal(coverage.grantsProductionAdmission, false);
  assert.equal(table(captured, "verified_account_emails").rows.length, 1);
  assert.equal(table(captured, "email_verification_challenges").rows.length, 1);
  const wrong = clone(captured);
  table(wrong, "registration_email_invite_events").rows[0].invite_id = id();
  await reject(p.inspectCoverage(wrong));
  const missingRevocation = clone(captured);
  table(missingRevocation, "registration_email_invites").rows[0].revoked_at =
    20;
  table(missingRevocation, "registration_email_invites").rows[0].revocation_id =
    id();
  await reject(p.inspectCoverage(missingRevocation));
  f.sql.exec("CREATE TABLE synthetic_unknown_0016(id TEXT)");
  await reject(p.inspectCoverage(f.snapshot()));
});

test("plan C synthetic target remains valid under the exact 0016 application projection", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  f.sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(f.ids.owner, "old@synthetic.invalid", id(), 1);
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  current
    .prepare(
      "UPDATE auth_users SET password_hash='SYNTHETIC_CURRENT' WHERE id=?",
    )
    .run(f.ids.owner);
  current
    .prepare(
      "UPDATE verified_account_emails SET email=?,revision=? WHERE user_id=?",
    )
    .run("current@synthetic.invalid", id(), f.ids.owner);
  const backupProof = sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof = sealSyntheticPlanCSource(
      current,
      "current-identity",
    );
  const { target, receipt } = await rehearseSyntheticPlanC({
    backupProof,
    currentIdentityProof,
  });
  try {
    const coverage = await projection({
      schemaProfile: "email-0016-v1",
    }).inspectCoverage(snapshot(target));
    assert.equal(coverage.schemaProfile, "email-0016-v1");
    assert.equal(coverage.grantsProductionAdmission, false);
    assert.equal(receipt.grantsProductionAdmission, false);
    assert.equal(
      target.prepare("SELECT email FROM verified_account_emails").get().email,
      "current@synthetic.invalid",
    );
  } finally {
    target.close();
  }
});

test("plan C preserves a verified current dispatch fence and rejects unresolved permits", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  current
    .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
    .run("site:maintenance", '{"enabled":true}');
  await api.installDispatchFence(d1(current));
  current
    .prepare("DELETE FROM task_sync_state WHERE id=?")
    .run("site:maintenance");
  const args = {
    backupProof: sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof: sealSyntheticPlanCSource(current, "current-identity"),
  };
  const { target } = await rehearseSyntheticPlanC(args);
  try {
    assert.equal(
      target
        .prepare(
          "SELECT payload FROM workbench_snapshot WHERE id='model-dispatch-fence:v1'",
        )
        .get().payload,
      '{"version":1}',
    );
    assert.equal(
      target
        .prepare(
          "SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger' AND name LIKE 'model_dispatch_%'",
        )
        .get().n,
      4,
    );
    await projection({
      schemaProfile: "email-0016-v1",
      dispatchFence: true,
    }).inspectCoverage(snapshot(target));
  } finally {
    target.close();
  }
  const attempt = id(),
    principal = `native:${f.ids.owner}`,
    requestHash = "a".repeat(64);
  current
    .prepare("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)")
    .run(
      `model-dispatch-permit:${attempt}`,
      canonical({
        version: 1,
        attemptId: attempt,
        principalKey: principal,
        requestHash,
      }),
    );
  current
    .prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, 1, 'reserved')",
    )
    .run(attempt, principal, requestHash);
  await assert.rejects(
    rehearseSyntheticPlanC({
      backupProof: args.backupProof,
      currentIdentityProof: sealSyntheticPlanCSource(
        current,
        "current-identity",
      ),
    }),
  );
  current.exec("DROP TRIGGER model_dispatch_fence_update");
  assert.throws(() => sealSyntheticPlanCSource(current, "current-identity"));
});

test("plan C preserves the additive empty manual-unlink table", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  const { target } = await rehearseSyntheticPlanC({
    backupProof: sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof: sealSyntheticPlanCSource(current, "current-identity"),
  });
  try {
    await projection({ schemaProfile: "email-0016-v1" }).inspectCoverage(
      snapshot(target),
    );
    assert.equal(
      target
        .prepare("SELECT count(*) AS n FROM task_manual_material_unlinks")
        .get().n,
      0,
    );
  } finally {
    target.close();
  }
});

test("plan C refuses material object references without independently verified asset recovery", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1", materials: true });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  const backupProof = sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof = sealSyntheticPlanCSource(
      current,
      "current-identity",
    );
  await assert.rejects(
    () => rehearseSyntheticPlanC({ backupProof, currentIdentityProof }),
    (error) => error.code === "ASSET_COVERAGE_REQUIRED",
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) n FROM material_originals").get().n,
    1,
  );
});

test("plan C local R2 copy preserves both owners' data and verifies referenced bytes", async (t) => {
  const f = fixture(t, {
      profile: "email-0016-v1",
      materials: true,
      assets: true,
    }),
    bob = id();
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  f.sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',1)",
    )
    .run(bob, "fixture_bob", "SYNTHETIC_OLD");
  for (const [account, name] of [
    [f.ids.owner, "alice"],
    [bob, "bob"],
  ])
    f.sql
      .prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
      .run(
        account,
        canonical({ syntheticOwner: name, answer: "backed-up", score: 7 }),
      );
  f.sql
    .prepare("INSERT INTO user_files VALUES(?,?,?,?)")
    .run(
      bob,
      "synthetic-bob.txt",
      Buffer.from("synthetic bob content").toString("base64"),
      "text/plain",
    );
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  seedPersonalName(f);
  const unlinkOp = id(),
    unlinkTask = "site_l25_restore";
  f.sql
    .prepare("INSERT INTO task_manual_material_links VALUES(?,?,?,?)")
    .run(f.ids.owner, unlinkTask, f.ids.version, time);
  f.sql
    .prepare("INSERT INTO task_manual_material_unlinks VALUES(?,?,?,?,?,?)")
    .run(f.ids.owner, unlinkTask, f.ids.version, "unlinked", time, unlinkOp);
  f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `site-task-material-unlink-op:${f.ids.owner}:${unlinkOp}`,
    canonical({
      version: 1,
      ownerId: f.ids.owner,
      operationId: unlinkOp,
      requestHash: hash(bytes("synthetic-unlink")),
      saved: true,
      taskId: unlinkTask,
      materialVersionId: f.ids.version,
    }),
  );
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  current
    .prepare("UPDATE auth_users SET password_hash='SYNTHETIC_CURRENT'")
    .run();
  current
    .prepare("UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?")
    .run(
      canonical({ syntheticOwner: "bob", answer: "current", score: 9 }),
      bob,
    );
  const serial = id(),
    mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic-only')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      r2Buckets: {
        ORIGINALS: `plan-c-original-${serial}`,
        CLEAN: `plan-c-clean-${serial}`,
        LEGACY: `plan-c-legacy-${serial}`,
        TARGET_ORIGINALS: `plan-c-target-original-${serial}`,
        TARGET_CLEAN: `plan-c-target-clean-${serial}`,
        TARGET_LEGACY: `plan-c-target-legacy-${serial}`,
      },
      outboundService: () => {
        throw Error("external access forbidden");
      },
    });
  t.after(() => mf.dispose());
  const originals = await mf.getR2Bucket("ORIGINALS"),
    clean = await mf.getR2Bucket("CLEAN"),
    legacy = await mf.getR2Bucket("LEGACY");
  await originals.put(f.originalKey, f.originalBytes);
  await clean.put(f.cleanKey, f.cleanBytes);
  for (const [key, value] of assetSource) await legacy.put(key, value);
  const read = async (bucket, key) =>
    new Uint8Array(await (await bucket.get(key)).arrayBuffer());
  const source = {
    originals: new Map([[f.originalKey, await read(originals, f.originalKey)]]),
    clean: new Map([[f.cleanKey, await read(clean, f.cleanKey)]]),
    legacy: new Map(),
  };
  for (const key of assetSource.keys())
    source.legacy.set(key, await read(legacy, key));
  const backupProof = sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof = sealSyntheticPlanCSource(
      current,
      "current-identity",
    );
  const missing = sealSyntheticPlanCAssets({
    backup: { ...source, originals: new Map() },
    current: source,
  });
  await assert.rejects(
    () =>
      rehearseSyntheticPlanC({
        backupProof,
        currentIdentityProof,
        assetProof: missing,
      }),
    (error) => error.code === "ASSET_SOURCE_MISSING",
  );
  const corrupt = sealSyntheticPlanCAssets({
    backup: {
      ...source,
      originals: new Map([[f.originalKey, new Uint8Array([0])]]),
    },
    current: source,
  });
  await assert.rejects(
    () =>
      rehearseSyntheticPlanC({
        backupProof,
        currentIdentityProof,
        assetProof: corrupt,
      }),
    (error) => error.code === "ASSET_HASH_MISMATCH",
  );
  const conflictLegacy = new Map(source.legacy);
  conflictLegacy.set(spareAssetKey, new Uint8Array([42]));
  const conflict = sealSyntheticPlanCAssets({
    backup: source,
    current: { ...source, legacy: conflictLegacy },
  });
  await assert.rejects(
    () =>
      rehearseSyntheticPlanC({
        backupProof,
        currentIdentityProof,
        assetProof: conflict,
      }),
    (error) => error.code === "ASSET_SOURCE_CONFLICT",
  );
  const assetProof = sealSyntheticPlanCAssets({
    backup: source,
    current: source,
  });
  const { target, assets, receipt } = await rehearseSyntheticPlanC({
    backupProof,
    currentIdentityProof,
    assetProof,
  });
  try {
    assert.equal(
      target
        .prepare(
          "SELECT operation_id FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=?",
        )
        .get(f.ids.owner, unlinkTask).operation_id,
      unlinkOp,
    );
    assert.ok(
      target
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .get(`site-task-material-unlink-op:${f.ids.owner}:${unlinkOp}`),
    );
    assert.equal(receipt.assetCoverage, "synthetic-memory-readback");
    assert.equal(receipt.grantsProductionAdmission, false);
    for (const [account, name] of [
      [f.ids.owner, "alice"],
      [bob, "bob"],
    ]) {
      const row = target
          .prepare(
            "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
          )
          .get(account),
        payload = JSON.parse(row.payload);
      assert.equal(payload.syntheticOwner, name);
      assert.equal(payload.answer, "backed-up");
      assert.equal(payload.score, 7);
      assert.equal(
        target
          .prepare("SELECT password_hash FROM auth_users WHERE id=?")
          .get(account).password_hash,
        "SYNTHETIC_CURRENT",
      );
    }
    assert.equal(
      Buffer.from(
        target
          .prepare("SELECT content_base64 FROM user_files WHERE user_id=?")
          .get(bob).content_base64,
        "base64",
      ).toString(),
      "synthetic bob content",
    );
    const targets = {
      originals: await mf.getR2Bucket("TARGET_ORIGINALS"),
      clean: await mf.getR2Bucket("TARGET_CLEAN"),
      legacy: await mf.getR2Bucket("TARGET_LEGACY"),
    };
    const first = [...assets.originals.entries()][0];
    await targets.originals.put(first[0], first[1]);
    // A simulated interrupted copy is still isolated; replay copies the same
    // bytes and verifies readback before an external integrator could proceed.
    assert.equal(receipt.state, "isolated");
    assert.equal(receipt.grantsProductionAdmission, false);
    for (const [store, entries] of Object.entries(assets))
      for (const [key, value] of entries) {
        await targets[store].put(key, value);
        assert.equal(hash(await read(targets[store], key)), hash(value));
      }
    assert.ok(await targets.legacy.get(spareAssetKey));
  } finally {
    target.close();
  }
});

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

test("review-0014 captures preferences, receipts and new learning/task payloads while retaining frozen profiles", async (t) => {
  const f = fixture(t, { profile: "review-0014-v1", work: true });
  const revision = id(),
    operationId = id(),
    requestHash = hash(bytes("synthetic-preference"));
  const preferences = { revision, maxItems: 10, maxMinutes: 25 };
  const receipt = {
    ownerId: f.ids.owner,
    operationId,
    requestHash,
    preferences,
  };
  f.sql
    .prepare(
      "INSERT INTO private_learning_review_preferences VALUES(?,?,?,?,?)",
    )
    .run(f.ids.owner, revision, 10, 25, time);
  f.sql
    .prepare(
      "INSERT INTO private_learning_review_preference_ops VALUES(?,?,?,?)",
    )
    .run(f.ids.owner, operationId, requestHash, canonical(receipt));
  const stored = f.sql
    .prepare("SELECT payload FROM private_learning_sessions WHERE session_id=?")
    .get(f.ids.session);
  const session = JSON.parse(stored.payload);
  const basis = { sessionId: id(), answerId: id() };
  session.mode = "recall";
  session.reviewBasis = basis;
  session.reviewLegacyTask = {
    taskId: `site_${basis.answerId}`,
    receiptHash: hash(bytes("old")),
    receiptDigest: hash(bytes("old receipt")),
  };
  session.answers[0].condition = "independent";
  f.sql
    .prepare(
      "UPDATE private_learning_sessions SET payload=? WHERE session_id=?",
    )
    .run(canonical(session), f.ids.session);
  const taskOp = id(),
    taskId = `site_${taskOp}`;
  const link = {
    version: 1,
    ...session.source.selection,
    questionId: "SYN-Q1",
    ...basis,
  };
  delete link.questionIds;
  const task = {
    id: taskId,
    pageId: taskId,
    version: id(),
    title: "Synthetic review",
    reviewLink: link,
  };
  f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `site-tasks:${f.ids.owner}`,
    canonical({
      version: 1,
      ownerId: f.ids.owner,
      tasks: [task],
      legacyPending: 0,
      updatedAt: time,
    }),
  );
  f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `site-task-op:${f.ids.owner}:${taskOp}`,
    canonical({
      version: 1,
      ownerId: f.ids.owner,
      saved: true,
      task,
      operationId: taskOp,
      requestHash: hash(bytes("synthetic-task")),
    }),
  );
  const image = f.snapshot(),
    p = projection({
      schemaProfile: "review-0014-v1",
      legacyAssets: assetCoverage().port,
    });
  assert.equal((await p.inspectCoverage(image)).complete, true);
  await p.referenceProjector(image);
  assert.equal(
    (await projectTable(p, image, "private_learning_sessions")).length,
    1,
  );
  await reject(
    projection({ schemaProfile: "personal-0013-v1" }).inspectCoverage(image),
  );
  await reject(
    p.inspectCoverage(fixture(t, { profile: "personal-0013-v1" }).snapshot()),
  );
  for (const change of [
    (copy) => {
      copy.schema = copy.schema.filter(
        (row) =>
          row.name !== "private_learning_review_preference_ops_no_delete",
      );
    },
    (copy) => {
      copy.schema.find(
        (row) =>
          row.name === "private_learning_review_preference_ops_no_replace",
      ).sql += " /* altered */";
    },
    (copy) => {
      table(copy, "private_learning_review_preferences").columns.reverse();
    },
    (copy) => {
      table(copy, "private_learning_review_preferences").rows[0].max_items = 11;
    },
    (copy) => {
      table(
        copy,
        "private_learning_review_preference_ops",
      ).rows[0].request_hash = "f".repeat(64);
    },
  ]) {
    const invalid = clone(image);
    change(invalid);
    await reject(p.inspectCoverage(invalid));
  }
});

for (const profile of ["daily-0012-v1", "personal-0013-v1"])
  test(`${profile}: exact DDL, columns and triggers reject unknown schema prefixes and incomplete authority`, async (t) => {
    const f = fixture(t, { profile }),
      image = f.snapshot(),
      p = projection({ schemaProfile: profile });
    const coverage = await p.inspectCoverage(image);
    assert.equal(coverage.schemaProfile, profile);
    assert.equal(coverage.complete, false);
    assert.equal(coverage.grantsProductionAdmission, false);
    assert.deepEqual(coverage.legacyAssets, { state: "not-covered" });
    await reject(p.referenceProjector(image));
    // A new explicit profile never broadens either frozen predecessor.
    await reject(projection().inspectCoverage(image));
    await reject(
      projection({ schemaProfile: "legacy-0005-6264621" }).inspectCoverage(
        image,
      ),
    );
    for (const prefix of ["material_", "ai_", "workbench_"]) {
      const invalid = clone(image),
        name = `${prefix}future_private_rows`;
      invalid.schema.push({
        type: "table",
        name,
        tableName: name,
        sql: `CREATE TABLE ${name}(id TEXT PRIMARY KEY,payload TEXT)`,
      });
      invalid.tables.push({ name, columns: ["id", "payload"], rows: [] });
      await reject(p.inspectCoverage(invalid));
    }
    const changedTable =
      profile === "personal-0013-v1"
        ? "material_display_names"
        : "ai_daily_usage";
    for (const change of [
      (copy) => {
        table(copy, changedTable).columns.reverse();
      },
      (copy) => {
        table(copy, changedTable).columns.push("future_scope");
      },
      (copy) => {
        copy.schema.find((s) => s.name === changedTable).sql +=
          " /* future DDL */";
      },
      (copy) => {
        copy.schema.find((s) => s.name === "native_owner_insert").sql =
          copy.schema
            .find((s) => s.name === "native_owner_insert")
            .sql.replace("'owner conflict'", "'owner\tconflict'");
      },
      (copy) => {
        copy.schema = copy.schema.filter(
          (s) => s.name !== "native_owner_insert",
        );
      },
    ]) {
      const invalid = clone(image);
      change(invalid);
      await reject(p.inspectCoverage(invalid));
    }
    if (profile === "personal-0013-v1") {
      const daily = fixture(t, { profile: "daily-0012-v1" }).snapshot(),
        invalid = clone(image);
      const oldVersions = daily.schema.find(
        (s) => s.name === "material_versions",
      );
      assert.match(oldVersions.sql, /UNIQUE\(course_id,server_hash\)/);
      invalid.schema.find((s) => s.name === "material_versions").sql =
        oldVersions.sql;
      await reject(p.inspectCoverage(invalid));
      await reject(p.inspectCoverage(daily));
      await reject(
        projection({ schemaProfile: "daily-0012-v1" }).inspectCoverage(image),
      );
    }
    assert.deepEqual(
      f.snapshot(),
      image,
      "inspection never changes typed source rows",
    );
  });

test("personal profile rejects marker, name and operation receipt contradictions without repairing source rows", async (t) => {
  const f = fixture(t, { profile: "personal-0013-v1", materials: true });
  seedPersonalName(f);
  const image = f.snapshot(),
    p = projection({ schemaProfile: "personal-0013-v1" });
  assert.equal((await p.inspectCoverage(image)).complete, false);
  const changeRow = (name, field, value) => (copy) => {
    table(copy, name).rows[0][field] = value;
  };
  const changeReceipt = (mutate) => (copy) => {
    const row = table(copy, "material_name_operations").rows[0],
      receipt = JSON.parse(row.receipt);
    mutate(receipt);
    row.receipt = canonical(receipt);
  };
  for (const change of [
    (copy) => {
      table(copy, "material_personal_schema").rows = [];
    },
    (copy) => {
      table(copy, "material_personal_schema").rows.push({ version: 1 });
    },
    changeRow("material_personal_schema", "version", 2),
    changeRow("material_display_names", "owner_id", id()),
    changeRow("material_display_names", "version_id", id()),
    changeRow("material_display_names", "display_name", " padded "),
    changeRow("material_display_names", "display_name", " "),
    changeRow("material_display_names", "display_name", "x".repeat(201)),
    changeRow("material_display_names", "revision", "invalid-revision"),
    changeRow("material_display_names", "updated_at", "invalid-date"),
    (copy) => {
      table(copy, "material_upload_receipts").rows = [];
    },
    (copy) => {
      table(copy, "material_originals").rows = [];
    },
    changeRow("material_name_operations", "owner_id", id()),
    changeRow("material_name_operations", "operation_id", id()),
    changeRow("material_name_operations", "request_hash", "f".repeat(64)),
    changeRow("material_name_operations", "receipt", "{invalid"),
    changeReceipt((r) => {
      r.material.materialVersionId = id();
    }),
    changeReceipt((r) => {
      r.material.revision = "invalid-revision";
    }),
    changeReceipt((r) => {
      r.futureField = "unknown";
    }),
    changeRow("material_display_names", "futureField", "unknown"),
  ]) {
    const invalid = clone(image),
      before = clone(invalid);
    change(invalid);
    const changed = clone(invalid);
    await reject(p.inspectCoverage(invalid));
    assert.deepEqual(
      invalid,
      changed,
      "rejection never normalizes or deletes evidence",
    );
    assert.notDeepEqual(invalid, before);
  }
  assert.deepEqual(f.snapshot(), image);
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

test("backup preserves Luna provider and price identity in uncertain model records", async (t) => {
  const f = fixture(t, { work: true });
  const image = f.snapshot();
  const material = table(image, "material_model_calls").rows[0];
  const m = JSON.parse(material.payload);
  Object.assign(m, {
    provider: "openai",
    model: "gpt-6-luna",
    priceRevision: "synthetic-fx-v1",
    fxRevision: "synthetic-fx-v1",
    fxCnyMicrosPerUsdUpper: 7_000_000,
  });
  material.payload = canonical(m);
  const learning = table(image, "private_learning_model_calls").rows[0];
  const l = JSON.parse(learning.payload);
  Object.assign(l.start, {
    provider: "openai",
    model: "gpt-6-luna",
    priceRevision: "synthetic-fx-v1",
    fxRevision: "synthetic-fx-v1",
    fxCnyMicrosPerUsdUpper: 7_000_000,
  });
  Object.assign(l.result, {
    provider: "openai",
    model: "gpt-6-luna",
    priceRevision: "synthetic-fx-v1",
    fxRevision: "synthetic-fx-v1",
    fxCnyMicrosPerUsdUpper: 7_000_000,
  });
  l.resultHash = hash(bytes(l.result));
  learning.payload = canonical(l);
  const p = projection({ legacyAssets: assetCoverage().port });
  for (const name of ["material_model_calls", "private_learning_model_calls"]) {
    const jobs = await projectTable(p, image, name);
    assert.equal(jobs[0].state, "in-flight");
  }
  l.result.model = "deepseek-flash";
  l.resultHash = hash(bytes(l.result));
  learning.payload = canonical(l);
  await reject(projectTable(p, image, "private_learning_model_calls"));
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

test("backup validates bound returned learning captures and rejects altered bytes", async (t) => {
  const f = fixture(t),
    image = f.snapshot();
  const owner = id(),
    session = id(),
    operation = id(),
    attempt = id();
  const requestHash = "a".repeat(64),
    source = "b".repeat(64),
    rawResponse = '{"synthetic":true}';
  const start = {
    attemptId: attempt,
    resource: { kind: "learning_session", id: session },
    ownerId: owner,
    payloadHash: "c".repeat(64),
    sourceFingerprint: source,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: time,
    approvalId: "platform-ai-budget",
    reservedCostMicros: 1000000,
    operationId: operation,
  };
  const usage = {
    provider: "deepseek",
    model: "deepseek-flash",
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    cacheHitTokens: null,
    cacheMissTokens: null,
    reasoningTokens: null,
  };
  const payload = {
    requestHash,
    actorHash: "d".repeat(64),
    attemptId: attempt,
    state: "returned",
    start,
    returnedLearningCapture: {
      requestHash,
      attemptId: attempt,
      requestBodySha256: "e".repeat(64),
      sourceSha256: "f".repeat(64),
      originalSha256: source,
      responseSha256: hash(new TextEncoder().encode(rawResponse)),
      rawResponse,
      providerRequestId: null,
      usage,
      settlement: {
        currency: "CNY",
        chargedCostMicros: 10,
        settlementRef: "synthetic-settlement",
      },
    },
  };
  const row = {
    id: `stage2-budget:execution.${owner}.${operation}`,
    payload: canonical(payload),
  };
  table(image, "workbench_snapshot").rows.push(row);
  const p = projection({ legacyAssets: assetCoverage().port });
  assert.ok(
    (await projectTable(p, image, "workbench_snapshot")).some(
      (job) => decode(job.payloadBytes).row.id === row.id,
    ),
  );
  const completed = clone(image),
    completedRow = table(completed, "workbench_snapshot").rows.find(
      (r) => r.id === row.id,
    ),
    output = { synthetic: true };
  const captured = payload.returnedLearningCapture;
  completedRow.payload = canonical({
    requestHash,
    actorHash: payload.actorHash,
    attemptId: attempt,
    state: "complete",
    start,
    result: {
      ...start,
      finishedAt: later,
      durationMs: 10,
      outcome: "failed",
      code: "UNSAFE_OUTPUT",
      billing: "reported",
      usage,
      providerRequestId: null,
    },
    receipt: {
      requestHash,
      attemptId: attempt,
      output,
      realm: "reviewed",
      capture: {
        requestHash,
        requestBodySha256: captured.requestBodySha256,
        requestParameters: {
          model: "deepseek-flash",
          thinkingType: "enabled",
          reasoningEffort: "low",
        },
        sourceSha256: captured.sourceSha256,
        originalSha256: source,
        responseSha256: captured.responseSha256,
        rawResponse,
        outputSha256: hash(bytes(output)),
        providerRequestId: null,
        evidenceRef: "synthetic-evidence",
        settlementRef: "synthetic-settlement",
        chargedCostMicros: 10,
      },
    },
  });
  await projectTable(p, completed, "workbench_snapshot");
  const bad = clone(image),
    changed = table(bad, "workbench_snapshot").rows.find(
      (r) => r.id === row.id,
    ),
    altered = JSON.parse(changed.payload);
  altered.returnedLearningCapture.rawResponse += " ";
  changed.payload = canonical(altered);
  await reject(projectTable(p, bad, "workbench_snapshot"));
});

test("backup accepts only bounded synthetic diagnostic captures", async (t) => {
  const f = fixture(t),
    s = api.SYNTHETIC_CAPTURE;
  const image = f.snapshot();
  const capture = {
    version: 1,
    sessionId: s.sessionId,
    operationId: s.operationIds[0],
    sourceFingerprint: s.sourceFingerprint,
    reason: "json_expected_separator",
    model: "deepseek-flash",
    responseFormat: "json_object",
    thinking: "enabled",
    reasoningEffort: "low",
    maxTokens: 8192,
    finishReason: "stop",
    content: '{"synthetic":1',
  };
  const payload = {
    requestHash: "a".repeat(64),
    actorHash: "b".repeat(64),
    attemptId: id(),
    state: "unknown",
    result: { billing: "reported" },
    failurePhase: "response_validation",
    failureDiagnostic: {
      validationStage: "inner_json",
      reason: capture.reason,
    },
    syntheticCapture: capture,
  };
  const row = {
    id: `stage2-budget:execution.${s.ownerId}.${s.operationIds[0]}`,
    payload: canonical(payload),
  };
  table(image, "workbench_snapshot").rows.push(row);
  const p = projection({ legacyAssets: assetCoverage().port });
  const jobs = await projectTable(p, image, "workbench_snapshot");
  assert.ok(jobs.some((job) => decode(job.payloadBytes).row.id === row.id));
  const planned = clone(image);
  const plannedRow = table(planned, "workbench_snapshot").rows.find(
    (r) => r.id === row.id,
  );
  const plannedPayload = JSON.parse(plannedRow.payload);
  plannedPayload.syntheticCapture.maxTokens = 6144;
  plannedRow.payload = canonical(plannedPayload);
  assert.ok(
    (await projectTable(p, planned, "workbench_snapshot")).some(
      (job) => decode(job.payloadBytes).row.id === row.id,
    ),
  );
  for (const change of [
    (r) => {
      r.id = `stage2-budget:execution.${id()}.${s.operationIds[0]}`;
    },
    (r) => {
      r.id = `stage2-budget:execution.${s.ownerId}.${id()}`;
    },
    (r, p) => {
      p.syntheticCapture.sessionId = id();
    },
    (r, p) => {
      p.syntheticCapture.sourceFingerprint = "0".repeat(64);
    },
    (r, p) => {
      p.syntheticCapture.content = "界".repeat(11000);
    },
    (r, p) => {
      p.result.billing = "unknown";
    },
    (r, p) => {
      p.syntheticCapture.unexpected = "extra";
    },
    (r, p) => {
      p.syntheticCapture.maxTokens = 4096;
    },
  ]) {
    const bad = clone(image);
    const changed = table(bad, "workbench_snapshot").rows.find(
      (r) => r.id === row.id,
    );
    const value = JSON.parse(changed.payload);
    change(changed, value);
    changed.payload = canonical(value);
    await reject(projectTable(p, bad, "workbench_snapshot"));
  }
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

for (const profile of [
  "stage8-6264621",
  "daily-0012-v1",
  "personal-0013-v1",
  "review-0014-v1",
  "task-material-0015-v1",
  "email-0016-v1",
])
  test(`${profile}: actual R2 and independent target restore through persisted protected artifact`, async (t) => {
    const f = fixture(t, { work: true, assets: true, profile }),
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
          REOPENED: `stage9-reopened-artifact-${serial}`,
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
    if (profile === "email-0016-v1") {
      const invite = id();
      f.sql
        .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
        .run(f.ids.owner, "fixture@synthetic.invalid", id(), 1);
      f.sql
        .prepare(
          "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
        )
        .run(
          invite,
          "a".repeat(64),
          "guest@synthetic.invalid",
          f.ids.owner,
          1,
          1000,
        );
      f.sql
        .prepare(
          "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
        )
        .run(id(), invite, f.ids.owner, 1);
      f.sql
        .prepare(
          "INSERT INTO email_verification_challenges(id,user_id,purpose,email,email_revision,session_hash,code_digest,created_at,expires_at) VALUES(?,?,'bind-email',?,?,?,?,?,?)",
        )
        .run(
          id(),
          f.ids.owner,
          "fixture@synthetic.invalid",
          id(),
          "b".repeat(64),
          "c".repeat(64),
          1,
          1000,
        );
    }
    let artifactAad;
    if (profile !== "stage8-6264621") {
      f.sql
        .prepare(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?,?,?,'practice',?,2,123,'unknown')",
        )
        .run(id(), "2026-10-25", "account:" + f.ids.owner, "d".repeat(64));
    }
    if (
      [
        "personal-0013-v1",
        "review-0014-v1",
        "task-material-0015-v1",
        "email-0016-v1",
      ].includes(profile)
    ) {
      seedPersonalName(f);
      const version = {
          ...f.sql.prepare("SELECT * FROM material_versions").get(),
        },
        payload = JSON.parse(version.payload);
      version.version_id = id();
      version.material_id = id();
      payload.version.materialVersionId = version.version_id;
      payload.version.materialId = version.material_id;
      payload.manifest.materialVersionId = version.version_id;
      f.extraCleanKey = `clean/${version.version_id}/synthetic-v1/1/${hash(f.cleanBytes)}`;
      payload.manifest.pages[0].cleanRef = f.extraCleanKey;
      version.payload = canonical(payload);
      insertRow(f.sql, "material_versions", version);
      seedPersonalName(
        f,
        version.version_id,
        "SYNTHETIC_INDEPENDENT_SAME_HASH_NAME",
      );
      const versions = table(f.snapshot(), "material_versions").rows;
      assert.equal(versions.length, 2);
      assert.equal(new Set(versions.map((v) => v.server_hash)).size, 1);
      assert.equal(new Set(versions.map((v) => v.version_id)).size, 2);
    }
    if (
      ["review-0014-v1", "task-material-0015-v1", "email-0016-v1"].includes(
        profile,
      )
    ) {
      const revision = id(),
        operationId = id(),
        requestHash = hash(bytes("restore preference"));
      const receipt = {
        ownerId: f.ids.owner,
        operationId,
        requestHash,
        preferences: { revision, maxItems: 12, maxMinutes: 30 },
      };
      f.sql
        .prepare(
          "INSERT INTO private_learning_review_preferences VALUES(?,?,?,?,?)",
        )
        .run(f.ids.owner, revision, 12, 30, time);
      f.sql
        .prepare(
          "INSERT INTO private_learning_review_preference_ops VALUES(?,?,?,?)",
        )
        .run(f.ids.owner, operationId, requestHash, canonical(receipt));
    }
    if (["task-material-0015-v1", "email-0016-v1"].includes(profile)) {
      const otherOwner = id(),
        operationId = id();
      f.otherOwner = otherOwner;
      f.otherTaskVersion = "site:" + id();
      f.manualTaskId = id().toUpperCase();
      f.manualInput = {
        kind: "link-material",
        opId: operationId,
        pageId: f.manualTaskId,
        baseVersion: "site:" + id(),
        materialVersionId: f.ids.version,
      };
      f.sql
        .prepare(
          "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_HASH_ONLY','user',1,NULL)",
        )
        .run(otherOwner, "Synthetic_B");
      for (const [owner, taskId] of [
        [f.ids.owner, f.manualTaskId],
        [otherOwner, "site_other"],
      ])
        f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
          `site-tasks:${owner}`,
          canonical({
            version: 1,
            ownerId: owner,
            tasks: [
              {
                id: taskId,
                pageId: taskId,
                title: "Synthetic task",
                completed: false,
                version:
                  owner === otherOwner
                    ? f.otherTaskVersion
                    : f.manualInput.baseVersion,
              },
            ],
            legacyPending: 0,
            updatedAt: time,
          }),
        );
      const intake = f.sql
        .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
        .get(f.ids.intake);
      const intakePayload = JSON.parse(intake.payload);
      intakePayload.status.state = "committed";
      f.sql
        .prepare(
          "UPDATE material_intakes SET state='committed',payload=? WHERE intake_id=?",
        )
        .run(canonical(intakePayload), f.ids.intake);
      await api.linkSiteTaskMaterial(
        { DB: f.db },
        { tasks: [], courses: [] },
        f.manualInput,
        { ownerId: f.ids.owner, source: "provided" },
        [{ sql: "SELECT 1", bindings: [] }],
      );
      assert.equal(
        f.sql.prepare("SELECT task_id FROM task_manual_material_links").get()
          .task_id,
        f.manualTaskId.replaceAll("-", "").toLowerCase(),
      );
      const otherIntake = id(),
        otherOriginal = id(),
        otherReceipt = id();
      f.otherVersionId = id();
      f.otherOriginalKey = `original/${otherOwner}/${otherOriginal}`;
      f.otherCleanKey = `clean/${f.otherVersionId}/synthetic-v1/1/${hash(f.cleanBytes)}`;
      const otherVersion = {
        ...f.sql
          .prepare("SELECT * FROM material_versions WHERE version_id=?")
          .get(f.ids.version),
      };
      const otherVersionPayload = JSON.parse(otherVersion.payload);
      otherVersion.version_id = f.otherVersionId;
      otherVersion.material_id = id();
      otherVersionPayload.version.materialVersionId = f.otherVersionId;
      otherVersionPayload.version.materialId = otherVersion.material_id;
      otherVersionPayload.manifest.materialVersionId = f.otherVersionId;
      otherVersionPayload.manifest.pages[0].cleanRef = f.otherCleanKey;
      otherVersion.payload = canonical(otherVersionPayload);
      insertRow(f.sql, "material_versions", otherVersion);
      const otherPayload = structuredClone(intakePayload);
      otherPayload.ownerId = otherOwner;
      otherPayload.status.intakeId = otherIntake;
      const otherStatus = otherPayload.status;
      f.sql
        .prepare("INSERT INTO material_intakes VALUES(?,?,?,?,?,?,?,NULL)")
        .run(
          otherIntake,
          otherOwner,
          "committed",
          otherStatus.revision,
          otherStatus.attempt,
          otherStatus.retentionUntil,
          canonical(otherPayload),
        );
      f.sql.prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)").run(
        otherOriginal,
        otherOwner,
        otherIntake,
        "synthetic-original-v1",
        canonical({
          original: {
            originalId: otherOriginal,
            ownerId: otherOwner,
            serverSha256: hash(f.originalBytes),
            privateStorageKey: f.otherOriginalKey,
          },
          intakeId: otherIntake,
          revision: "synthetic-original-v1",
        }),
      );
      f.sql
        .prepare("INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,?,?,?)")
        .run(
          otherReceipt,
          otherOwner,
          otherIntake,
          otherOriginal,
          f.otherVersionId,
          time,
          null,
          canonical({
            receiptId: otherReceipt,
            accountId: otherOwner,
            intakeId: otherIntake,
            originalId: otherOriginal,
            materialVersionId: f.otherVersionId,
            committedAt: time,
            revokedAt: null,
          }),
        );
      f.otherManualInput = {
        kind: "link-material",
        opId: id(),
        pageId: "site_other",
        baseVersion: f.otherTaskVersion,
        materialVersionId: f.otherVersionId,
      };
      await api.linkSiteTaskMaterial(
        { DB: f.db },
        { tasks: [], courses: [] },
        f.otherManualInput,
        { ownerId: otherOwner, source: "provided" },
        [{ sql: "SELECT 1", bindings: [] }],
      );
      const image = f.snapshot();
      const p = projection({
        schemaProfile: profile,
        legacyAssets: assetCoverage().port,
      });
      assert.equal((await p.inspectCoverage(image)).complete, true);
      const unlinkImage = clone(image),
        unlinkOp = id();
      const unlinkSql = fs
        .readFileSync(
          new URL(
            "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
            import.meta.url,
          ),
          "utf8",
        )
        .replace(/--[^\n]*/g, "")
        .trim();
      unlinkImage.schema.push({
        type: "table",
        name: "task_manual_material_unlinks",
        tableName: "task_manual_material_unlinks",
        sql: unlinkSql,
      });
      unlinkImage.tables.push({
        name: "task_manual_material_unlinks",
        columns: [
          "owner_id",
          "task_id",
          "material_version_id",
          "state",
          "updated_at",
          "operation_id",
        ],
        rows: [
          {
            owner_id: f.ids.owner,
            task_id: f.manualTaskId.replaceAll("-", "").toLowerCase(),
            material_version_id: f.ids.version,
            state: "unlinked",
            updated_at: time,
            operation_id: unlinkOp,
          },
        ],
      });
      table(unlinkImage, "workbench_snapshot").rows.push({
        id: `site-task-material-unlink-op:${f.ids.owner}:${unlinkOp}`,
        payload: canonical({
          version: 1,
          ownerId: f.ids.owner,
          operationId: unlinkOp,
          requestHash: hash(bytes("unlink")),
          saved: true,
          taskId: f.manualTaskId,
          materialVersionId: f.ids.version,
        }),
      });
      assert.equal((await p.inspectCoverage(unlinkImage)).complete, true);
      const relinkImage = clone(unlinkImage);
      const linkedState = table(relinkImage, "task_manual_material_unlinks")
        .rows[0];
      linkedState.state = "linked";
      linkedState.operation_id = operationId;
      assert.equal((await p.inspectCoverage(relinkImage)).complete, true);
      const badUnlink = clone(unlinkImage);
      table(badUnlink, "task_manual_material_unlinks").rows[0].owner_id =
        otherOwner;
      await reject(p.inspectCoverage(badUnlink));
      const badUnlinkSchema = clone(unlinkImage);
      badUnlinkSchema.schema.find(
        (entry) => entry.name === "task_manual_material_unlinks",
      ).sql += " -- unexpected";
      await reject(p.inspectCoverage(badUnlinkSchema));
      await reject(
        projection({ schemaProfile: "review-0014-v1" }).inspectCoverage(image),
      );
      const wrongOwner = clone(image);
      table(wrongOwner, "task_manual_material_links").rows.find(
        (row) => row.owner_id === f.ids.owner,
      ).owner_id = otherOwner;
      await reject(p.inspectCoverage(wrongOwner));
      const forgedReceipt = clone(image);
      table(forgedReceipt, "workbench_snapshot").rows.find((row) =>
        row.id.startsWith("site-task-material-op:"),
      ).payload = canonical({
        version: 1,
        ownerId: f.ids.owner,
        operationId,
        requestHash: hash(bytes(f.manualInput)),
        saved: true,
        taskId: "site_other",
        materialVersionId: f.ids.version,
      });
      await reject(p.inspectCoverage(forgedReceipt));
      const unknown = clone(image);
      unknown.schema.push({
        type: "table",
        name: "unknown_synthetic",
        tableName: "unknown_synthetic",
        sql: "CREATE TABLE unknown_synthetic(id TEXT)",
      });
      await reject(p.inspectCoverage(unknown));
    }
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
    if (f.otherOriginalKey)
      await originals.put(f.otherOriginalKey, f.originalBytes, privateMetadata);
    await clean.put(f.cleanKey, f.cleanBytes, privateMetadata);
    if (f.extraCleanKey)
      await clean.put(f.extraCleanKey, f.cleanBytes, privateMetadata);
    if (f.otherCleanKey)
      await clean.put(f.otherCleanKey, f.cleanBytes, privateMetadata);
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
      p = projection({ schemaProfile: profile, legacyAssets: assets.port }),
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
            artifactAad = Uint8Array.from(aad);
            return cryptoPort.seal(plaintext, aad);
          },
          async open(ciphertext, aad) {
            counts.opens++;
            return cryptoPort.open(ciphertext, aad);
          },
        },
      },
    });
    if (profile !== "stage8-6264621") {
      for (const [bucket, objectKey, content] of [
        [originals, f.originalKey, f.originalBytes],
        [clean, f.cleanKey, f.cleanBytes],
      ]) {
        await bucket.delete(objectKey);
        await reject(coordinator.captureAndRestore({ sourceRevision }));
        assert.equal(snapshot(target.sql).tables.length, 0);
        assert.equal(
          counts.seals,
          0,
          "missing R2 objects never produce a protected backup",
        );
        await bucket.put(objectKey, content, privateMetadata);
      }
    }
    const proof = await coordinator.captureAndRestore({ sourceRevision });
    const summary = await coordinator.verify(proof, {
      sourceRevision,
      closedRevision: f.ids.closedRevision,
      manifestHash,
    });
    assert.equal(summary.protectedArtifactPersisted, true);
    assert.equal(summary.actualIndependentReadback, true);
    assert.equal(summary.grantsProductionAdmission, false);
    assert.equal(
      summary.objectCount,
      ["task-material-0015-v1", "email-0016-v1"].includes(profile)
        ? 6
        : f.extraCleanKey
          ? 4
          : 3,
    );
    assert.equal(summary.jobCount, 9);
    assert.equal(counts.seals, 1);
    assert.ok(counts.opens >= 2);
    assert.deepEqual(snapshot(target.sql), f.snapshot());
    if (profile === "personal-0013-v1") {
      for (const name of [
        "material_versions",
        "material_display_names",
        "material_name_operations",
        "material_upload_receipts",
        "material_personal_schema",
        "ai_daily_usage",
      ])
        assert.deepEqual(
          table(snapshot(target.sql), name),
          table(f.snapshot(), name),
        );
      const usage = target.sql.prepare("SELECT * FROM ai_daily_usage").get();
      assert.equal(usage.state, "unknown");
      assert.equal(usage.charged_cost_micros, null);
      assert.equal(usage.reserved_cost_micros, 123);
      const materialCall = target.sql
        .prepare("SELECT payload FROM material_model_calls")
        .get();
      assert.equal(JSON.parse(materialCall.payload).billing, "unknown");
    }
    assert.equal(
      target.sql.prepare("PRAGMA foreign_key_check").all().length,
      0,
    );
    assert.deepEqual(
      await targetDatabase.capture(),
      await sourceDatabase.capture(),
    );
    for (const [objectKey, content] of [
      [f.originalKey, f.originalBytes],
      [f.cleanKey, f.cleanBytes],
      ...(f.extraCleanKey ? [[f.extraCleanKey, f.cleanBytes]] : []),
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
    const assetsSummary = await p.verifyCoverageProof(
      assetsProof,
      f.snapshot(),
    );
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
    // Independently open the bytes read from R2, without the sealer's open or
    // coordinator's in-memory graph, and rebuild a third disposable database.
    const header = new TextEncoder().encode("unnc-aes-256-gcm-v1\0");
    assert.deepEqual(persisted.ciphertext.slice(0, header.length), header);
    assert.equal(hash(artifactAad), persisted.metadata.aadSha256);
    const independentlyDecrypt = (ciphertext, additionalData = artifactAad) =>
      crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: ciphertext.slice(header.length, header.length + 12),
          additionalData,
          tagLength: 128,
        },
        key,
        ciphertext.slice(header.length + 12),
      );
    const plaintext = new Uint8Array(
      await independentlyDecrypt(persisted.ciphertext),
    );
    assert.equal(hash(plaintext), persisted.metadata.plaintextSha256);
    assert.equal(plaintext.byteLength, persisted.metadata.plaintextBytes);
    const view = new DataView(
        plaintext.buffer,
        plaintext.byteOffset,
        plaintext.byteLength,
      ),
      headerLength = view.getUint32(0),
      bufferCount = view.getUint32(4),
      layout = decode(plaintext.slice(8, 8 + headerLength)),
      buffers = [];
    assert.equal(layout.format, "unnc-protected-graph-v1");
    let offset = 8 + headerLength;
    for (let n = 0; n < bufferCount; n++) {
      const length = view.getUint32(offset);
      offset += 4;
      buffers.push(plaintext.slice(offset, offset + length));
      offset += length;
    }
    assert.equal(offset, plaintext.byteLength);
    const reopened = database(t, false),
      reopenedDatabase = api.createD1BackupPort({
        db: reopened.db,
        resourceId: `d1:stage9:reopened:${serial}`,
        limits: d1Limits,
        referenceProjector: p.referenceProjector,
      });
    await reopenedDatabase.restore(
      {
        schemaBytes: buffers[layout.database.schema],
        tables: layout.database.tables.map(({ rows, ...metadata }) => ({
          ...metadata,
          rowsBytes: buffers[rows],
        })),
        objectReferences: layout.database.objectReferences,
        jobReferences: layout.database.jobReferences,
        foreignKeyViolations: layout.database.foreignKeyViolations,
      },
      { run: (mutation) => mutation() },
    );
    assert.deepEqual(snapshot(reopened.sql), f.snapshot());
    if (["task-material-0015-v1", "email-0016-v1"].includes(profile)) {
      const scope = { ownerId: f.ids.owner, source: "provided" };
      const replay = () =>
        api.linkSiteTaskMaterial(
          { DB: reopened.db },
          { tasks: [], courses: [] },
          f.manualInput,
          scope,
          [{ sql: "SELECT 1", bindings: [] }],
        );
      const [first, repeated] = await Promise.all([replay(), replay()]);
      assert.deepEqual(first, repeated);
      assert.equal(first.materialVersionId, f.ids.version);
      const replayOther = () =>
        api.linkSiteTaskMaterial(
          { DB: reopened.db },
          { tasks: [], courses: [] },
          f.otherManualInput,
          { ownerId: f.otherOwner, source: "provided" },
          [{ sql: "SELECT 1", bindings: [] }],
        );
      const [otherFirst, otherRepeated] = await Promise.all([
        replayOther(),
        replayOther(),
      ]);
      assert.deepEqual(otherFirst, otherRepeated);
      assert.equal(otherFirst.materialVersionId, f.otherVersionId);
      const taskA = JSON.parse(
        reopened.sql
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .get(`site-tasks:${f.ids.owner}`).payload,
      ).tasks[0];
      const taskB = JSON.parse(
        reopened.sql
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .get(`site-tasks:${f.otherOwner}`).payload,
      ).tasks[0];
      assert.equal(
        (await api.readOwnTaskDetail(reopened.db, f.otherOwner, taskA, null))
          .source.materials.length,
        0,
      );
      assert.equal(
        (await api.readOwnTaskDetail(reopened.db, f.ids.owner, taskB, null))
          .source.materials.length,
        0,
      );
      await assert.rejects(
        api.linkSiteTaskMaterial(
          { DB: reopened.db },
          { tasks: [], courses: [] },
          {
            ...f.manualInput,
            opId: id(),
            pageId: "site_other",
            baseVersion: f.otherTaskVersion,
          },
          { ownerId: f.otherOwner, source: "provided" },
          [{ sql: "SELECT 1", bindings: [] }],
        ),
        /资料不存在或不可用/,
      );
      await assert.rejects(
        api.linkSiteTaskMaterial(
          { DB: reopened.db },
          { tasks: [], courses: [] },
          { ...f.manualInput, opId: id(), materialVersionId: f.otherVersionId },
          { ownerId: f.ids.owner, source: "provided" },
          [{ sql: "SELECT 1", bindings: [] }],
        ),
        /资料不存在或不可用/,
      );
      assert.equal(
        reopened.sql
          .prepare("SELECT count(*) AS n FROM task_manual_material_links")
          .get().n,
        2,
      );
    }
    const reopenedBucket = await mf.getR2Bucket("REOPENED");
    for (const store of [layout.originals, layout.clean]) {
      assert.equal(store.state, "present");
      for (const object of store.objects) {
        const content = buffers[object.content];
        assert.equal(hash(content), object.sha256);
        await reopenedBucket.put(object.key, content, {
          httpMetadata: object.metadata?.http,
          customMetadata: object.metadata?.custom,
        });
        const actual = await reopenedBucket.get(object.key);
        assert.equal(
          hash(new Uint8Array(await actual.arrayBuffer())),
          object.sha256,
        );
        assert.equal(actual.httpMetadata.cacheControl, "private, no-store");
        assert.deepEqual(actual.customMetadata, privateMetadata.customMetadata);
      }
    }
    const sourceJobs = await p
      .createDurableJobsPort({
        db: f.db,
        resourceId: `d1:stage9:source:${serial}:reopen-check`,
        limits: jobsLimits,
      })
      .capture();
    const reopenedJobs = await p
      .createDurableJobsPort({
        db: reopened.db,
        resourceId: `d1:stage9:reopened:${serial}:jobs`,
        limits: jobsLimits,
      })
      .capture();
    assert.deepEqual(reopenedJobs, sourceJobs);
    assert.equal(
      reopenedJobs.filter((job) => job.state === "in-flight").length,
      8,
    );
    assert.deepEqual(
      layout.jobs
        .map(({ payload, ...metadata }) => ({
          ...metadata,
          payloadBytes: buffers[payload],
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      [...sourceJobs].sort((a, b) => a.id.localeCompare(b.id)),
    );
    const tamperedCiphertext = Uint8Array.from(persisted.ciphertext);
    tamperedCiphertext[tamperedCiphertext.length - 1] ^= 1;
    await assert.rejects(independentlyDecrypt(tamperedCiphertext));
    await assert.rejects(
      independentlyDecrypt(persisted.ciphertext, bytes("wrong-scope")),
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
    if (profile === "stage8-6264621") {
      const restored = await personalReleaseFixture(t, { database: target.db });
      await restored.runner().apply();
      const upgraded = projection({ schemaProfile: "personal-0013-v1" });
      const coverage = await upgraded.inspectCoverage(snapshot(target.sql));
      assert.equal(coverage.schemaProfile, "personal-0013-v1");
      assert.equal(
        coverage.complete,
        false,
        "raw profile/restore never grants admission without current ASSETS proof",
      );
      assert.deepEqual(
        table(snapshot(target.sql), "material_versions").rows,
        table(f.snapshot(), "material_versions").rows,
      );
    }
  });

test("dispatch fence metadata is bound to matching ledger rows in backup", async (t) => {
  const f = fixture(t, { profile: "daily-0012-v1" });
  f.sql
    .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
    .run("site:maintenance", '{"enabled":true}');
  await api.installDispatchFence(f.db);
  const image = f.snapshot();
  const owner = id(),
    attempt = id(),
    legacyAttempt = id(),
    hashValue = "a".repeat(64);
  const principalKey = `native:${owner}`;
  table(image, "workbench_snapshot").rows.push(
    {
      id: `model-dispatch-permit:${attempt}`,
      payload: canonical({
        version: 1,
        attemptId: attempt,
        principalKey,
        requestHash: hashValue,
      }),
    },
    {
      id: `model-dispatch-legacy:${legacyAttempt}`,
      payload: canonical({
        version: 1,
        attemptId: legacyAttempt,
        principalKey,
        requestHash: hashValue,
        state: "unknown",
        reservedCostMicros: 123,
      }),
    },
  );
  for (const [attemptId, cost] of [
    [attempt, 100],
    [legacyAttempt, 123],
  ])
    table(image, "ai_daily_usage").rows.push({
      attempt_id: attemptId,
      day: "2026-11-05",
      principal_key: principalKey,
      purpose: "upload",
      request_hash: hashValue,
      questions: 0,
      reserved_cost_micros: cost,
      charged_cost_micros: null,
      state: "unknown",
      budget_binding: null,
      reserved_at: null,
      sent_at: null,
      settled_at: null,
      result_hash: null,
    });
  const p = projection({ schemaProfile: "daily-0012-v1", dispatchFence: true });
  await p.inspectCoverage(image);
  await reject(
    projection({ schemaProfile: "daily-0012-v1" }).inspectCoverage(image),
  );
  const changed = clone(image);
  table(changed, "ai_daily_usage").rows.find(
    (r) => r.attempt_id === attempt,
  ).principal_key = `native:${id()}`;
  await reject(p.inspectCoverage(changed));
  const missing = clone(image);
  table(missing, "workbench_snapshot").rows = table(
    missing,
    "workbench_snapshot",
  ).rows.filter((r) => r.id !== "model-dispatch-fence:v1");
  await reject(p.inspectCoverage(missing));
});

test("automatic runner slots are exact bounded in-flight backup records", async (t) => {
  const image = fixture(t).snapshot(),
    p = projection();
  const slots = [
    "automatic-upload-runner:v1",
    "automatic-upload-runner:v1:slot:1",
  ];
  const parentToken = id();
  for (const key of slots)
    table(image, "workbench_snapshot").rows.push({
      id: key,
      payload: canonical({
        schemaVersion: "automatic-upload-runner-v1",
        token: key === slots[0] ? parentToken : id(),
        until: "2026-10-29T00:00:00.000Z",
        ...(key === slots[1] ? { parentToken } : {}),
      }),
    });
  const jobs = await projectTable(p, image, "workbench_snapshot");
  for (const key of slots)
    assert.ok(
      jobs.some(
        (job) =>
          decode(job.payloadBytes).row.id === key && job.state === "in-flight",
      ),
    );
  for (const invalid of [
    {
      id: "automatic-upload-runner:v1:slot:2",
      payload: canonical({
        schemaVersion: "automatic-upload-runner-v1",
        token: id(),
        until: "2026-10-29T00:00:00.000Z",
      }),
    },
    {
      id: slots[0],
      payload: canonical({
        schemaVersion: "automatic-upload-runner-v1",
        token: id(),
        until: "invalid",
      }),
    },
  ]) {
    const bad = fixture(t).snapshot();
    table(bad, "workbench_snapshot").rows.push(invalid);
    await reject(projectTable(p, bad, "workbench_snapshot"));
  }
});

test("durable scan slots with unknown work project as in-flight", async (t) => {
  const image = fixture(t).snapshot(),
    p = projection();
  const key = "stage2-budget:scan-batch-slots-v1";
  table(image, "workbench_snapshot").rows.push({
    id: key,
    payload: canonical({
      schemaVersion: "scan-batch-slots-v1",
      slots: [
        {
          ownerId: id(),
          intakeId: id(),
          operationId: id(),
          attemptId: id(),
          token: id(),
          state: "unknown",
        },
        null,
      ],
    }),
  });
  const jobs = await projectTable(p, image, "workbench_snapshot");
  assert.ok(
    jobs.some(
      (job) =>
        decode(job.payloadBytes).row.id === key && job.state === "in-flight",
    ),
  );
});

test("grading sweep cursor is a bounded backup-compatible hint, never a model job", async (t) => {
  const f = fixture(t),
    image = f.snapshot(),
    p = projection({ legacyAssets: assetCoverage().port });
  const cursor = {
    id: "learning-grade-sweep-cursor:v1",
    payload: canonical({
      updated_at: "2026-10-29T00:00:00.000Z",
      session_id: id(),
    }),
  };
  table(image, "workbench_snapshot").rows.push(cursor);
  const jobs = await projectTable(p, image, "workbench_snapshot");
  assert.equal(
    jobs.some((job) => decode(job.payloadBytes).row.id === cursor.id),
    false,
  );
  for (const invalid of [
    { updated_at: "invalid", session_id: id() },
    { updated_at: "2026-10-29T00:00:00.000Z", session_id: id(), extra: true },
  ]) {
    const bad = clone(image);
    table(bad, "workbench_snapshot").rows.find(
      (row) => row.id === cursor.id,
    ).payload = canonical(invalid);
    await reject(projectTable(p, bad, "workbench_snapshot"));
  }
});

test("backup accepts only the exact optional paging and operation indexes", async (t) => {
  const f = fixture(t),
    p = projection();
  await p.inspectCoverage(f.snapshot());
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/lifecycle-trash-page-index.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const image = f.snapshot();
  await p.inspectCoverage(image);
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/performance-operation-lookup.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const both = f.snapshot();
  await p.inspectCoverage(both);
  const wrongOperation = clone(both);
  wrongOperation.schema.find(
    (entry) => entry.name === "private_learning_ops_owner_session_route",
  ).sql =
    "CREATE INDEX private_learning_ops_owner_session_route ON private_learning_operations (session_id, owner_id, route)";
  await reject(p.inspectCoverage(wrongOperation));
  const bad = clone(image);
  const item = bad.schema.find(
    (entry) => entry.name === "material_lifecycle_trash_cursor",
  );
  item.sql = item.sql.replace("version_id ASC", "version_id DESC");
  await reject(p.inspectCoverage(bad));
  const duplicate = clone(image);
  duplicate.schema.push(
    clone(
      duplicate.schema.find(
        (entry) => entry.name === "material_lifecycle_trash_cursor",
      ),
    ),
  );
  await reject(p.inspectCoverage(duplicate));
});

test("visual continuation artifacts are captured with owner, intake and content hash binding", async (t) => {
  const f = fixture(t, { materials: true });
  const imageBytes = new Uint8Array([1, 2, 3, 4]);
  const imageHash = hash(imageBytes);
  const key = `visual/${f.ids.owner}/${f.ids.intake}/continuation/9-${imageHash}`;
  f.sql
    .prepare(
      "INSERT INTO material_intake_artifacts VALUES(?,?,?,?,?,'temporary',NULL)",
    )
    .run(id(), f.ids.intake, f.ids.owner, key, retention);
  const image = f.snapshot();
  const p = projection({
    legacyAssets: assetCoverage().port,
    async resolveObjectHash(request) {
      return request.key === key ? imageHash : hash(f.originalBytes);
    },
  });
  const result = await p.referenceProjector(image);
  assert.ok(
    result.objectReferences.some(
      (ref) =>
        ref.store === "originals" &&
        ref.key === key &&
        ref.sha256 === imageHash,
    ),
  );
  const wrong = clone(image);
  table(wrong, "material_intake_artifacts").rows[0].private_ref = key.replace(
    imageHash,
    "f".repeat(64),
  );
  await reject(p.referenceProjector(wrong));
});

test("OCR revision and screenshot survive independent D1/R2 restore without executing unknown work", async (t) => {
  const f = fixture(t, { materials: true });
  f.sql.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
      ),
      "utf8",
    ),
  );
  const receiptId = id(),
    revisionId = id(),
    operationId = id(),
    rowRevision = id(),
    imageBytes = new Uint8Array([11, 22, 33, 44]),
    imageHash = hash(imageBytes);
  const original = JSON.parse(
    f.sql
      .prepare("SELECT payload FROM material_originals WHERE original_id=?")
      .get(f.ids.original).payload,
  ).original;
  const receipt = {
    receiptId,
    intakeId: f.ids.intake,
    accountId: f.ids.owner,
    serverSha256: hash(f.originalBytes),
    byteLength: f.originalBytes.length,
    originalId: f.ids.original,
    verifiedAt: time,
    materialVersionId: f.ids.version,
    committedAt: time,
    revokedAt: null,
  };
  insertRow(f.sql, "material_upload_receipts", {
    receipt_id: receiptId,
    owner_id: f.ids.owner,
    intake_id: f.ids.intake,
    original_id: f.ids.original,
    version_id: f.ids.version,
    committed_at: time,
    revoked_at: null,
    payload: canonical(receipt),
  });
  const intake = JSON.parse(
    f.sql
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .get(f.ids.intake).payload,
  );
  const statusReceipt = { ...receipt };
  delete statusReceipt.revokedAt;
  intake.original = original;
  intake.byteLength = f.originalBytes.length;
  intake.pages = [{ page: 1, unit: "page", text: "" }];
  intake.status = {
    ...intake.status,
    state: "committed",
    receipt: statusReceipt,
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 1,
    },
  };
  f.sql
    .prepare(
      "UPDATE material_intakes SET state='committed',payload=? WHERE intake_id=?",
    )
    .run(canonical(intake), f.ids.intake);
  const image = {
    page: 1,
    sha256: imageHash,
    byteLength: imageBytes.length,
    mediaType: "image/png",
  };
  const sourceHash = hash(bytes(intake.pages));
  let plan = await api.createVisualBatchState({
    ownerId: f.ids.owner,
    intakeId: f.ids.intake,
    parentOperationId: operationId,
    workingRevision: revisionId,
    originalSha256: hash(f.originalBytes),
    sourceHash,
    originalByteLength: f.originalBytes.length,
    images: [image],
  });
  plan = await api.advanceVisualBatch(plan, f.originalBytes.length, 0, {
    kind: "unknown",
  });
  const key = `visual/${f.ids.owner}/ocr/${revisionId}/1-${imageHash}`;
  const revision = {
    revisionId,
    ownerId: f.ids.owner,
    versionId: f.ids.version,
    receiptId,
    intakeId: f.ids.intake,
    originalId: f.ids.original,
    originalSha256: hash(f.originalBytes),
    originalByteLength: f.originalBytes.length,
    pageCount: 1,
    operationId,
    grantRevision: "g:ungranted.o:-",
    sourceHash,
    rowRevision,
    state: "unknown",
    createdAt: time,
    workDeadline: null,
    checkpoint: {
      version: 1,
      pageCount: 1,
      originalByteLength: f.originalBytes.length,
      images: [{ ...image, privateRef: key }],
      plan,
    },
  };
  insertRow(f.sql, "material_ocr_revisions", {
    revision_id: revisionId,
    owner_id: f.ids.owner,
    version_id: f.ids.version,
    receipt_id: receiptId,
    intake_id: f.ids.intake,
    original_id: f.ids.original,
    original_sha256: revision.originalSha256,
    operation_id: operationId,
    source_hash: sourceHash,
    state: "unknown",
    row_revision: rowRevision,
    payload: canonical(revision),
  });
  insertRow(f.sql, "material_ocr_artifacts", {
    revision_id: revisionId,
    owner_id: f.ids.owner,
    page: 1,
    sha256: imageHash,
    byte_length: imageBytes.length,
    media_type: "image/png",
    private_ref: key,
    state: "staged",
    created_at: time,
  });
  const imageSnapshot = f.snapshot(),
    assets = assetCoverage(),
    p = projection({ archivedOcr: true, legacyAssets: assets.port });
  await reject(
    projection({ legacyAssets: assetCoverage().port }).inspectCoverage(
      imageSnapshot,
    ),
  );
  const refs = await p.referenceProjector(imageSnapshot);
  assert.ok(
    refs.objectReferences.some(
      (ref) =>
        ref.store === "originals" &&
        ref.key === key &&
        ref.sha256 === imageHash,
    ),
  );
  assert.equal(refs.jobReferences.length, 1);
  const forged = clone(imageSnapshot);
  table(forged, "material_ocr_artifacts").rows[0].owner_id = id();
  await reject(p.inspectCoverage(forged));
  const pending = clone(imageSnapshot),
    pendingRow = table(pending, "material_ocr_revisions").rows[0],
    pendingRevision = JSON.parse(pendingRow.payload);
  pendingRevision.state = "preparing";
  pendingRevision.checkpoint = null;
  pendingRow.state = "preparing";
  pendingRow.payload = canonical(pendingRevision);
  table(pending, "material_ocr_artifacts").rows[0].state = "pending";
  await reject(p.referenceProjector(pending));
  assert.throws(
    () =>
      projection({ schemaProfile: "legacy-0005-6264621", archivedOcr: true }),
    code("INVALID_PORT"),
  );
  const missing = projection({
    archivedOcr: true,
    legacyAssets: assetCoverage().port,
    resolveObjectHash: async (request) => {
      if (request.key === key) {
        assert.equal(
          request.rowSha256,
          hash(bytes(table(pending, "material_ocr_artifacts").rows[0])),
        );
        return null;
      }
      return hash(f.originalBytes);
    },
  });
  const missingRefs = await missing.referenceProjector(pending);
  assert.equal(
    missingRefs.objectReferences.some((ref) => ref.key === key),
    false,
  );
  assert.equal(missingRefs.jobReferences.length, 2);
  const present = projection({
    archivedOcr: true,
    legacyAssets: assetCoverage().port,
    resolveObjectHash: async (request) =>
      request.key === key ? imageHash : hash(f.originalBytes),
  });
  assert.ok(
    (await present.referenceProjector(pending)).objectReferences.some(
      (ref) => ref.key === key && ref.sha256 === imageHash,
    ),
  );
  await reject(
    projection({
      archivedOcr: true,
      legacyAssets: assetCoverage().port,
      resolveObjectHash: async () => "f".repeat(64),
    }).referenceProjector(pending),
  );
  const completed = clone(imageSnapshot),
    completedRow = table(completed, "material_ocr_revisions").rows[0],
    completedRevision = JSON.parse(completedRow.payload);
  completedRevision.state = "complete";
  completedRow.state = "complete";
  completedRevision.checkpoint.plan.batches[0].state = "complete";
  completedRevision.checkpoint.plan.batches[0].outputHash = "a".repeat(64);
  completedRevision.checkpoint.result = {
    pages: [{ page: 1, unit: "page", text: "Synthetic recognized source." }],
    draft: {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: null,
        academicYear: null,
        term: null,
        officialWeek: null,
        materialType: "lecture",
        title: "Synthetic",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
      warnings: [],
      recallQuestions: [
        {
          prompt: "What is the source?",
          sources: [
            { page: 1, unit: "page", excerpt: "Synthetic recognized source." },
          ],
        },
      ],
    },
  };
  completedRow.payload = canonical(completedRevision);
  assert.equal((await p.inspectCoverage(completed)).archivedOcr, true);
  const validCompleted = clone(completed);
  completedRevision.checkpoint.result.pages[0].text = "Wrong source";
  completedRow.payload = canonical(completedRevision);
  await reject(p.inspectCoverage(completed));
  const target = database(t, false),
    gate = { run: async (io) => io() };
  const dbLimits = {
    maxTables: 128,
    maxRows: 1000,
    maxSchemaEntries: 256,
    maxDatabaseBytes: 1024 * 1024,
    pageRows: 20,
  };
  const sourcePort = api.createD1BackupPort({
    db: f.db,
    resourceId: "d1:ocr-source",
    limits: dbLimits,
    referenceProjector: p.referenceProjector,
  });
  const targetPort = api.createD1BackupPort({
    db: target.db,
    resourceId: "d1:ocr-target",
    limits: dbLimits,
    referenceProjector: p.referenceProjector,
  });
  const captured = await sourcePort.capture(gate);
  await targetPort.restore(captured, gate);
  assert.deepEqual(snapshot(target.sql), imageSnapshot);
  const jobsLimits = {
    maxRows: 1000,
    maxJobs: 100,
    maxBytes: 1024 * 1024,
    pageRows: 20,
  };
  const sourceJobs = p.createDurableJobsPort({
    db: f.db,
    resourceId: "d1:ocr-source:jobs",
    limits: jobsLimits,
  });
  const targetJobs = p.createDurableJobsPort({
    db: target.db,
    resourceId: "d1:ocr-target:jobs",
    limits: jobsLimits,
  });
  const jobs = await sourceJobs.capture(gate);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].state, "in-flight");
  assert.ok(
    jobs[0].objectReferences.some(
      (ref) => ref.key === key && ref.sha256 === imageHash,
    ),
  );
  assert.ok(
    jobs[0].objectReferences.some(
      (ref) =>
        ref.key === f.originalKey && ref.sha256 === hash(f.originalBytes),
    ),
  );
  await targetJobs.restore(jobs, gate);
  const restored = JSON.parse(
    target.sql
      .prepare("SELECT payload FROM material_ocr_revisions WHERE revision_id=?")
      .get(revisionId).payload,
  );
  assert.equal(restored.state, "unknown");
  assert.equal(
    restored.checkpoint.plan.batches[0].operationId,
    plan.batches[0].operationId,
  );
  const completedStored = table(validCompleted, "material_ocr_revisions")
    .rows[0];
  f.sql
    .prepare(
      "UPDATE material_ocr_revisions SET state=?,payload=? WHERE revision_id=?",
    )
    .run("complete", completedStored.payload, revisionId);
  const completeTarget = database(t, false),
    completePort = api.createD1BackupPort({
      db: completeTarget.db,
      resourceId: "d1:ocr-complete-target",
      limits: dbLimits,
      referenceProjector: p.referenceProjector,
    });
  const completeImage = await sourcePort.capture(gate);
  await completePort.restore(completeImage, gate);
  const completeRestored = JSON.parse(
    completeTarget.sql
      .prepare("SELECT payload FROM material_ocr_revisions WHERE revision_id=?")
      .get(revisionId).payload,
  );
  assert.equal(
    completeRestored.checkpoint.result.pages[0].text,
    "Synthetic recognized source.",
  );
  assert.equal(
    completeRestored.checkpoint.result.draft.recallQuestions[0].sources[0]
      .excerpt,
    "Synthetic recognized source.",
  );
  const mf = new Miniflare({
    modules: true,
    compatibilityDate: "2026-05-15",
    script: "export default {fetch(){return new Response('synthetic')}}",
    r2Buckets: ["SOURCE", "TARGET"],
    outboundService: () => {
      throw Error("network disabled");
    },
  });
  t.after(() => mf.dispose());
  const sourceBucket = await mf.getR2Bucket("SOURCE"),
    targetBucket = await mf.getR2Bucket("TARGET");
  await sourceBucket.put(key, imageBytes, {
    httpMetadata: { cacheControl: "private, no-store" },
  });
  const r2Limits = {
    maxObjects: 8,
    maxObjectBytes: 1024,
    maxTotalBytes: 4096,
    maxPages: 8,
    pageSize: 8,
  };
  const sourceR2 = api.createR2BackupStoragePort({
    bucket: sourceBucket,
    resourceId: "r2:ocr-source",
    scope: "bucket",
    prefix: "",
    evidenceRef: "synthetic:source",
    limits: r2Limits,
  });
  const targetR2 = api.createR2BackupStoragePort({
    bucket: targetBucket,
    resourceId: "r2:ocr-target",
    scope: "bucket",
    prefix: "",
    evidenceRef: "synthetic:target",
    limits: r2Limits,
  });
  for (const item of await sourceR2.list(gate))
    await targetR2.put(
      item.key,
      await sourceR2.read(item.key, gate),
      item.metadata,
    );
  assert.deepEqual(await targetR2.list(gate), await sourceR2.list(gate));
  assert.deepEqual(await targetR2.read(key, gate), imageBytes);
});

test("backup accepts both exact course preference tables and rejects partial schema", async (t) => {
  const f = fixture(t),
    p = projection();
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const course = {
    courseId: f.ids.course,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "Synthetic",
    code: "SYN",
    aliases: [],
  };
  const placeholder = {
    ...course,
    academicYear: "2000-2001",
    term: "other",
    name: "Private course",
    code: "PRIVATE",
  };
  const revision = id(),
    operation = id();
  f.sql
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(f.ids.course, canonical(placeholder));
  f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `private-course:${f.ids.course}`,
    canonical({
      courseId: f.ids.course,
      ownerId: f.ids.owner,
      requestHash: "a".repeat(64),
      course,
    }),
  );
  const payload = canonical({ course, hidden: false, revision });
  f.sql
    .prepare("INSERT INTO private_course_preferences VALUES(?,?,?,?)")
    .run(f.ids.owner, f.ids.course, revision, payload);
  f.sql
    .prepare("INSERT INTO private_course_preference_receipts VALUES(?,?,?,?,?)")
    .run(f.ids.owner, operation, f.ids.course, "b".repeat(64), payload);
  const image = f.snapshot();
  await p.inspectCoverage(image);
  const foreign = clone(image);
  table(foreign, "private_course_preferences").rows[0].owner_id = id();
  await reject(p.inspectCoverage(foreign));
  const partial = clone(image);
  partial.tables = partial.tables.filter(
    (x) => x.name !== "private_course_preference_receipts",
  );
  partial.schema = partial.schema.filter(
    (x) => x.name !== "private_course_preference_receipts",
  );
  await reject(p.inspectCoverage(partial));
  const bad = clone(image);
  bad.schema.find((x) => x.name === "private_course_preferences").sql +=
    " -- unexpected";
  await reject(p.inspectCoverage(bad));
});

test("plan C preserves course preferences and their receipts", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  f.sql.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const course = {
    courseId: f.ids.course,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "Synthetic",
    code: "SYN",
    aliases: [],
  };
  const placeholder = {
    ...course,
    academicYear: "2000-2001",
    term: "other",
    name: "Private course",
    code: "PRIVATE",
  };
  const revision = id(),
    operation = id(),
    payload = canonical({ course, hidden: false, revision });
  f.sql
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(f.ids.course, canonical(placeholder));
  f.sql.prepare("INSERT INTO workbench_snapshot VALUES(?,?)").run(
    `private-course:${f.ids.course}`,
    canonical({
      courseId: f.ids.course,
      ownerId: f.ids.owner,
      requestHash: "a".repeat(64),
      course,
    }),
  );
  f.sql
    .prepare("INSERT INTO private_course_preferences VALUES(?,?,?,?)")
    .run(f.ids.owner, f.ids.course, revision, payload);
  f.sql
    .prepare("INSERT INTO private_course_preference_receipts VALUES(?,?,?,?,?)")
    .run(f.ids.owner, operation, f.ids.course, "b".repeat(64), payload);
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  t.after(() => current.close());
  const { target } = await rehearseSyntheticPlanC({
    backupProof: sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof: sealSyntheticPlanCSource(current, "current-identity"),
  });
  try {
    assert.equal(
      target.prepare("SELECT payload FROM private_course_preferences").get()
        .payload,
      payload,
    );
    assert.equal(
      target
        .prepare(
          "SELECT result_payload FROM private_course_preference_receipts",
        )
        .get().result_payload,
      payload,
    );
  } finally {
    target.close();
  }
});

test("plan C upgrades an older backup with empty current-only course preference tables", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  f.sql
    .prepare("UPDATE auth_users SET username='fixture_alice' WHERE id=?")
    .run(f.ids.owner);
  const current = new DatabaseSync(":memory:");
  current.deserialize(f.sql.serialize());
  current.exec("PRAGMA foreign_keys=ON");
  current.exec(
    fs.readFileSync(
      new URL(
        "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  t.after(() => current.close());
  const { target } = await rehearseSyntheticPlanC({
    backupProof: sealSyntheticPlanCSource(f.sql, "backup"),
    currentIdentityProof: sealSyntheticPlanCSource(current, "current-identity"),
  });
  try {
    assert.equal(
      target.prepare("SELECT count(*) n FROM private_course_preferences").get()
        .n,
      0,
    );
    assert.equal(
      target
        .prepare("SELECT count(*) n FROM private_course_preference_receipts")
        .get().n,
      0,
    );
  } finally {
    target.close();
  }
});
test("course preference backup profile preserves private course state and rejects mismatched ownership", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1" });
  for (const name of [
    "0017-invitation-verification.sql",
    "0018-tutorial-completion.sql",
    "0019-registration-email-verification.sql",
    "0020-scoped-shared-email.sql",
    "stage3-drafts/private-course-preferences.sql",
  ])
    f.sql.exec(
      fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
    );
  f.sql.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/stage3-drafts/private-course-preferences.sql",
      ),
      "utf8",
    ),
  );
  const courseId = id(),
    revision = id(),
    operation = id(),
    course = {
      courseId,
      academicYear: "2026-2027",
      term: "other",
      name: "Synthetic",
      code: "",
      aliases: [],
    };
  const placeholder = {
    ...course,
    academicYear: "2000-2001",
    name: "Private course",
    code: "PRIVATE",
  };
  insertRow(f.sql, "course_catalog", {
    course_id: courseId,
    payload: JSON.stringify(placeholder),
  });
  insertRow(f.sql, "workbench_snapshot", {
    id: `private-course:${courseId}`,
    payload: JSON.stringify({
      courseId,
      ownerId: f.ids.owner,
      requestHash: "a".repeat(64),
      course,
    }),
  });
  const preference = JSON.stringify({ course, hidden: true, revision });
  insertRow(f.sql, "private_course_preferences", {
    owner_id: f.ids.owner,
    course_id: courseId,
    revision,
    payload: preference,
  });
  insertRow(f.sql, "private_course_preference_receipts", {
    owner_id: f.ids.owner,
    operation_id: operation,
    course_id: courseId,
    request_hash: "b".repeat(64),
    result_payload: preference,
  });
  const image = f.snapshot(),
    p = projection({ schemaProfile: "course-preferences-v1" });
  const result = await p.inspectCoverage(image);
  assert.equal(result.schemaProfile, "course-preferences-v1");
  // The exact pair is also accepted as an additive schema extension when
  // reading older scoped-email profiles during migration and recovery.
  await projection({ schemaProfile: "scoped-email-0020-v1" }).inspectCoverage(
    image,
  );
  const damaged = clone(image);
  table(damaged, "private_course_preference_receipts").rows[0].owner_id = id();
  await reject(p.inspectCoverage(damaged));
  const altered = clone(image);
  table(altered, "private_course_preferences").rows[0].revision = id();
  await reject(p.inspectCoverage(altered));
  const covered = projection({
    schemaProfile: "course-preferences-v1",
    legacyAssets: assetCoverage().port,
  });
  const backupLimits = {
    maxTables: 128,
    maxRows: 1000,
    maxSchemaEntries: 256,
    maxDatabaseBytes: 1024 * 1024,
    pageRows: 20,
  };
  const source = api.createD1BackupPort({
    db: f.db,
    resourceId: "synthetic-course-source",
    limits: backupLimits,
    referenceProjector: covered.referenceProjector,
  });
  const captured = await source.capture();
  const target = database(t, false);
  const destination = api.createD1BackupPort({
    db: target.db,
    resourceId: "synthetic-course-target",
    limits: backupLimits,
    referenceProjector: covered.referenceProjector,
  });
  await destination.restore(captured, { run: (work) => work() });
  assert.deepEqual(
    table(snapshot(target.sql), "private_course_preferences").rows,
    table(image, "private_course_preferences").rows,
  );
  assert.deepEqual(
    table(snapshot(target.sql), "private_course_preference_receipts").rows,
    table(image, "private_course_preference_receipts").rows,
  );
  for (const name of [
    "0021-learning-operation-and-lifecycle-indexes.sql",
    "0022-private-course-and-manual-unlinks.sql",
    "0023-archived-ocr-revisions.sql",
  ])
    f.sql.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage3-drafts", name),
        "utf8",
      ),
    );
  const combined = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    legacyAssets: assetCoverage().port,
  });
  const combinedImage = f.snapshot();
  const combinedCoverage = await combined.inspectCoverage(combinedImage);
  assert.equal(combinedCoverage.schemaProfile, "course-preferences-v1");
  assert.equal(combinedCoverage.archivedOcr, true);
  const combinedSource = api.createD1BackupPort({
    db: f.db,
    resourceId: "synthetic-combined-source",
    limits: backupLimits,
    referenceProjector: combined.referenceProjector,
  });
  const combinedTarget = database(t, false);
  const combinedDestination = api.createD1BackupPort({
    db: combinedTarget.db,
    resourceId: "synthetic-combined-target",
    limits: backupLimits,
    referenceProjector: combined.referenceProjector,
  });
  await combinedDestination.restore(await combinedSource.capture(), {
    run: (work) => work(),
  });
  for (const name of [
    "private_course_preferences",
    "private_course_preference_receipts",
    "task_manual_material_unlinks",
    "material_ocr_revisions",
    "material_ocr_artifacts",
  ])
    assert.deepEqual(
      table(snapshot(combinedTarget.sql), name).rows,
      table(combinedImage, name).rows,
    );
  f.sql.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  const large = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    largeUploads: true,
    legacyAssets: assetCoverage().port,
  });
  const emptyLarge = f.snapshot();
  await reject(combined.inspectCoverage(emptyLarge));
  assert.equal((await large.inspectCoverage(emptyLarge)).largeUploads, true);
  const restoreTarget = database(t, false);
  const sourceLarge = api.createD1BackupPort({
    db: f.db,
    resourceId: "synthetic-large-source",
    limits: backupLimits,
    referenceProjector: large.referenceProjector,
  });
  const targetLarge = api.createD1BackupPort({
    db: restoreTarget.db,
    resourceId: "synthetic-large-target",
    limits: backupLimits,
    referenceProjector: large.referenceProjector,
  });
  await targetLarge.restore(await sourceLarge.capture(), {
    run: (work) => work(),
  });
  assert.deepEqual(
    table(snapshot(restoreTarget.sql), "material_large_upload_operations").rows,
    [],
  );
  const largeOperation = id(),
    largeRequestHash = "a".repeat(64),
    largeRevision = id();
  const state = {
    ownerId: f.ids.owner,
    operationId: largeOperation,
    requestHash: largeRequestHash,
    revision: largeRevision,
    originalSha256: "b".repeat(64),
    filename: "synthetic.pdf",
    courseId,
    generateExercises: false,
    reviewBeforeArchive: true,
    createdAt: time,
    byteLength: 1024,
    attemptId: id(),
    uploadId: null,
    state: "starting",
    publishedIntakeId: null,
    parts: [],
    pending: null,
  };
  insertRow(f.sql, "material_large_upload_operations", {
    owner_id: state.ownerId,
    operation_id: largeOperation,
    request_hash: largeRequestHash,
    revision: largeRevision,
    state: state.state,
    payload: canonical(state),
  });
  await reject(large.inspectCoverage(f.snapshot()));
  const restartable = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    largeUploads: true,
    restartIncompleteUploads: true,
    legacyAssets: assetCoverage().port,
  });
  assert.equal(
    (await restartable.inspectCoverage(f.snapshot())).restartIncompleteUploads,
    true,
  );
  state.state = "unknown";
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  await reject(large.inspectCoverage(f.snapshot()));
  state.state = "complete";
  state.uploadId = "synthetic-upload";
  state.parts = [
    {
      partNumber: 1,
      etag: "synthetic",
      sha256: "b".repeat(64),
      byteLength: state.byteLength,
    },
  ];
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  const completeImage = f.snapshot();
  const completeRefs = await large.referenceProjector(completeImage);
  assert.ok(
    completeRefs.objectReferences.some(
      (ref) =>
        ref.key ===
          `upload-staging/${state.ownerId}/${largeOperation}/${state.attemptId}` &&
        ref.sha256 === state.originalSha256,
    ),
  );
  assert.ok(
    (await restartable.referenceProjector(completeImage)).objectReferences.some(
      (ref) =>
        ref.key ===
          `upload-staging/${state.ownerId}/${largeOperation}/${state.attemptId}` &&
        ref.sha256 === state.originalSha256,
    ),
  );
  state.state = "unknown";
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  await reject(restartable.inspectCoverage(f.snapshot()));
  state.state = "complete";
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  const completeTarget = database(t, false);
  const completeDestination = api.createD1BackupPort({
    db: completeTarget.db,
    resourceId: "synthetic-complete-target",
    limits: backupLimits,
    referenceProjector: large.referenceProjector,
  });
  await completeDestination.restore(await sourceLarge.capture(), {
    run: (work) => work(),
  });
  assert.deepEqual(
    table(snapshot(completeTarget.sql), "material_large_upload_operations")
      .rows,
    table(completeImage, "material_large_upload_operations").rows,
  );
  for (const kind of ["docx", "pptx", "png", "jpeg"]) {
    state.filename = `synthetic.${kind}`;
    f.sql
      .prepare(
        "UPDATE material_large_upload_operations SET payload=? WHERE operation_id=?",
      )
      .run(canonical(state), largeOperation);
    const officeImage = f.snapshot();
    assert.equal((await large.inspectCoverage(officeImage)).largeUploads, true);
    assert.ok(
      (await large.referenceProjector(officeImage)).objectReferences.some(
        (ref) =>
          ref.key ===
            `upload-staging/${state.ownerId}/${largeOperation}/${state.attemptId}` &&
          ref.sha256 === state.originalSha256,
      ),
    );
  }
  state.filename = "synthetic.gif";
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET payload=? WHERE operation_id=?",
    )
    .run(canonical(state), largeOperation);
  await reject(large.inspectCoverage(f.snapshot()));
  state.filename = "synthetic.pdf";
  state.byteLength = 5 * 1024 * 1024 + 512;
  state.state = "writing";
  state.parts = [
    {
      partNumber: 1,
      etag: "synthetic",
      sha256: "a".repeat(64),
      byteLength: 5 * 1024 * 1024,
    },
  ];
  state.pending = { partNumber: 2, sha256: "b".repeat(64), byteLength: 512 };
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  await reject(large.inspectCoverage(f.snapshot()));
  assert.equal(
    (await restartable.inspectCoverage(f.snapshot())).restartIncompleteUploads,
    true,
  );
  assert.equal(
    (await restartable.referenceProjector(f.snapshot())).objectReferences.some(
      (ref) => ref.key.startsWith("upload-parts/"),
    ),
    false,
  );
  state.state = "completing";
  state.parts.push({
    partNumber: 2,
    etag: "synthetic-last",
    sha256: "b".repeat(64),
    byteLength: 512,
  });
  state.pending = null;
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  await reject(restartable.inspectCoverage(f.snapshot()));
  state.state = "writing";
  state.parts.pop();
  state.pending = { partNumber: 2, sha256: "b".repeat(64), byteLength: 512 };
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  const mirrored = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    largeUploads: true,
    mirroredUploads: true,
    legacyAssets: assetCoverage().port,
  });
  const mirroredRefs = (await mirrored.referenceProjector(f.snapshot()))
    .objectReferences;
  for (const part of [...state.parts, state.pending])
    assert.ok(
      mirroredRefs.some(
        (ref) =>
          ref.key ===
            `upload-parts/${state.ownerId}/${largeOperation}/${state.attemptId}/${part.partNumber}` &&
          ref.sha256 === part.sha256,
      ),
    );
  assert.equal(
    (await mirrored.inspectCoverage(f.snapshot())).mirroredUploads,
    true,
  );
  state.state = "unknown";
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET state=?,payload=? WHERE operation_id=?",
    )
    .run(state.state, canonical(state), largeOperation);
  assert.equal(
    (await mirrored.inspectCoverage(f.snapshot())).mirroredUploads,
    true,
  );
  state.pending = null;
  f.sql
    .prepare(
      "UPDATE material_large_upload_operations SET payload=? WHERE operation_id=?",
    )
    .run(canonical(state), largeOperation);
  await reject(mirrored.inspectCoverage(f.snapshot()));
});

test("large-upload backup preserves a published operation and rejects an unbound original", async (t) => {
  const f = fixture(t, { profile: "email-0016-v1", materials: true });
  for (const name of [
    "0017-invitation-verification.sql",
    "0018-tutorial-completion.sql",
    "0019-registration-email-verification.sql",
    "0020-scoped-shared-email.sql",
    "stage3-drafts/private-course-preferences.sql",
    "stage3-drafts/0021-learning-operation-and-lifecycle-indexes.sql",
    "stage3-drafts/0022-private-course-and-manual-unlinks.sql",
    "stage3-drafts/0023-archived-ocr-revisions.sql",
    "stage2-drafts/0024-large-upload.sql",
  ])
    f.sql.exec(
      fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
    );
  const intake = JSON.parse(
    f.sql
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .get(f.ids.intake).payload,
  );
  intake.byteLength = f.originalBytes.length;
  intake.original = {
    ownerId: f.ids.owner,
    originalId: f.ids.original,
    serverSha256: hash(f.originalBytes),
    privateStorageKey: f.originalKey,
  };
  f.sql
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(canonical(intake), f.ids.intake);
  const state = {
    ownerId: f.ids.owner,
    operationId: id(),
    requestHash: "a".repeat(64),
    revision: id(),
    originalSha256: hash(f.originalBytes),
    filename: "synthetic.pdf",
    courseId: f.ids.course,
    generateExercises: false,
    reviewBeforeArchive: true,
    createdAt: time,
    byteLength: f.originalBytes.length,
    attemptId: id(),
    uploadId: "synthetic-upload",
    state: "published",
    publishedIntakeId: f.ids.intake,
    parts: [
      {
        partNumber: 1,
        etag: "synthetic",
        sha256: hash(f.originalBytes),
        byteLength: f.originalBytes.length,
      },
    ],
    pending: null,
  };
  insertRow(f.sql, "material_large_upload_operations", {
    owner_id: state.ownerId,
    operation_id: state.operationId,
    request_hash: state.requestHash,
    revision: state.revision,
    state: state.state,
    payload: canonical(state),
  });
  const p = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    largeUploads: true,
    legacyAssets: assetCoverage().port,
  });
  const image = f.snapshot();
  assert.equal((await p.inspectCoverage(image)).largeUploads, true);
  const imageHash = hash(new Uint8Array([1, 2, 3, 4]));
  const firstPageKey = `visual/${f.ids.owner}/${f.ids.intake}/continuation/1-${imageHash}`;
  const withDerived = clone(image);
  table(withDerived, "material_intake_artifacts").rows.push({
    artifact_id: id(),
    intake_id: f.ids.intake,
    owner_id: f.ids.owner,
    private_ref: firstPageKey,
    retention_until: retention,
    state: "temporary",
    formal_ref: null,
  });
  const withDerivedProjection = projection({
    schemaProfile: "course-preferences-v1",
    archivedOcr: true,
    largeUploads: true,
    legacyAssets: assetCoverage().port,
    async resolveObjectHash(request) {
      return request.key === firstPageKey ? imageHash : hash(f.originalBytes);
    },
  });
  const derivedRefs =
    await withDerivedProjection.referenceProjector(withDerived);
  assert.ok(
    derivedRefs.objectReferences.some(
      (ref) => ref.key === firstPageKey && ref.sha256 === imageHash,
    ),
  );
  const target = database(t, false),
    backupLimits = {
      maxTables: 128,
      maxRows: 1000,
      maxSchemaEntries: 256,
      maxDatabaseBytes: 1024 * 1024,
      pageRows: 20,
    };
  const sourcePort = api.createD1BackupPort({
    db: f.db,
    resourceId: "synthetic-published-source",
    limits: backupLimits,
    referenceProjector: p.referenceProjector,
  });
  const targetPort = api.createD1BackupPort({
    db: target.db,
    resourceId: "synthetic-published-target",
    limits: backupLimits,
    referenceProjector: p.referenceProjector,
  });
  await targetPort.restore(await sourcePort.capture(), {
    run: (work) => work(),
  });
  assert.deepEqual(
    table(snapshot(target.sql), "material_large_upload_operations").rows,
    table(image, "material_large_upload_operations").rows,
  );
  const isolatedImage = clone(image),
    isolatedKey = `original/large/${f.ids.owner}/${f.ids.original}`;
  for (const tableImage of isolatedImage.tables)
    for (const record of tableImage.rows)
      for (const [name, value] of Object.entries(record))
        if (typeof value === "string" && value.includes(f.originalKey))
          record[name] = value.replaceAll(f.originalKey, isolatedKey);
  const isolatedRefs = await p.referenceProjector(isolatedImage);
  assert.ok(
    isolatedRefs.objectReferences.some(
      (ref) => ref.key === isolatedKey && ref.sha256 === state.originalSha256,
    ),
  );
  assert.equal(
    isolatedRefs.objectReferences.some((ref) => ref.key === f.originalKey),
    false,
  );
  const forged = clone(image),
    row = table(forged, "material_large_upload_operations").rows[0],
    payload = JSON.parse(row.payload);
  payload.originalSha256 = "c".repeat(64);
  row.payload = canonical(payload);
  await reject(p.inspectCoverage(forged));
});
