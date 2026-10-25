// Reviewed successor epoch, injected DB/root ports only; importing performs no IO.
// No reverse transform or automatic maintenance opening exists.
import { z } from "zod";
import {
  migrationCatalog,
  migrationDataSnapshot,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
  reviewedMigrationJournalDefinitions,
} from "./production-migration-ledger.mjs";
import {
  reviewedPersonalTransform,
  personalSchemaProfiles,
  personalCatalogHash,
} from "./personal-materials-transform.mjs";
const fail = (reason) => {
  throw Error("Personal migration closed: " + reason);
};
const equal = (a, b) => migrationDigest(a) === migrationDigest(b);
const sha = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const commit = (v) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const locator = (v) =>
  typeof v === "string" && /^[A-Za-z0-9:._-]{1,200}$/.test(v);
const journal = "workbench_migration_journal";
const columns = [
  "migration_id",
  "sql_hash",
  "approval_hash",
  "operation_hash",
  "before_schema_hash",
  "after_schema_hash",
  "closed_revision",
  "receipt",
];
const normalize = (s) =>
  s
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
const shape = (rows) =>
  rows
    .filter(
      (r) =>
        !r.name.startsWith("sqlite_") &&
        !["_cf_KV", "_cf_METADATA"].includes(r.name) &&
        !reviewedMigrationJournalDefinitions().some((d) => d.name === r.name),
    )
    .map(({ name, type, sql }) => ({ name, type, sql: normalize(sql) }))
    .sort((a, b) => a.name.localeCompare(b.name));
const rootSchema = z
  .object({
    schemaVersion: z.literal("unnc-reviewed-personal-migration-v1"),
    approvalId: z.string(),
    resourceId: z.string(),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    assemblyApprovalId: z.string(),
    approvedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    migration: z
      .object({
        id: z.literal("0013"),
        sha256: z.string(),
        statementHashes: z.array(z.string()).length(11),
      })
      .strict(),
    beforeCatalogHash: z.string(),
    afterCatalogHash: z.string(),
    beforeDataHash: z.string(),
    predecessor: z
      .object({
        approvalId: z.string(),
        approvalHash: z.string(),
        terminalDigest: z.string(),
      })
      .strict(),
    closedEpoch: z
      .object({
        state: z.literal("closed"),
        revision: z.string().uuid(),
        manifestHash: z.string(),
        deploymentRevision: z.string(),
        resourceId: z.string(),
      })
      .strict(),
    closeOperationId: z.string().uuid(),
    lease: z
      .object({
        owner: z.string(),
        expiresAt: z.number().int(),
        runId: z.string().regex(/^[0-9]+-[0-9]+$/),
      })
      .strict(),
    protection: z
      .object({
        artifactRef: z.string().min(1).max(1024),
        artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
        restoreEvidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
        sourceResourceId: z.string(),
        targetResourceId: z.string(),
        sourceSnapshotSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict();
function history(anchor, entries) {
  const steps = reviewedMigrationSteps();
  if (
    anchor?.schemaVersion !== "unnc-reviewed-migrations-v1" ||
    !commit(anchor.sourceRevision) ||
    anchor.baselineMigration !== "0005" ||
    !Array.isArray(anchor.initialCatalog) ||
    !sha(anchor.initialSchemaHash) ||
    migrationSchemaHash(anchor.initialCatalog) !== anchor.initialSchemaHash ||
    !equal(
      anchor.migrations,
      steps.map(({ id, sha256 }) => ({ id, sha256 })),
    ) ||
    entries.length !== steps.length
  )
    fail("incomplete predecessor");
  const hash = migrationDigest(anchor);
  let profile = shape(anchor.initialCatalog);
  for (const [i, step] of steps.entries()) {
    const before = migrationDigest(profile);
    for (const d of step.definitions) {
      const old = profile.find((r) => r.name === d.name);
      if (old && !equal(old, { ...d, sql: normalize(d.sql) }))
        fail("predecessor definition drift");
      if (!old) profile.push({ ...d, sql: normalize(d.sql) });
    }
    profile.sort((a, b) => a.name.localeCompare(b.name));
    const operationHash = migrationDigest({
      approvalHash: hash,
      migration: step.id,
    });
    const receipt = {
      migrationId: step.id,
      sqlHash: step.sha256,
      approvalHash: hash,
      operationHash,
      beforeSchemaHash: before,
      afterSchemaHash: migrationDigest(profile),
      closedRevision: anchor.closedEpoch?.revision,
      ...(anchor.firstInstall
        ? { fenceState: step.id >= "0011" ? "closed" : "first-install" }
        : {}),
    };
    const row = entries[i];
    let saved;
    try {
      saved = JSON.parse(row.receipt);
    } catch {
      fail("predecessor receipt");
    }
    if (
      !equal(saved, receipt) ||
      !equal(
        Object.fromEntries(
          columns.filter((c) => c !== "receipt").map((c) => [c, row[c]]),
        ),
        {
          migration_id: step.id,
          sql_hash: step.sha256,
          approval_hash: hash,
          operation_hash: operationHash,
          before_schema_hash: before,
          after_schema_hash: migrationDigest(profile),
          closed_revision: anchor.closedEpoch.revision,
        },
      )
    )
      fail("predecessor journal drift");
  }
  return { anchorHash: hash, terminalDigest: migrationDigest(entries) };
}
// Unlike the additive v1 check, this is scoped only to the exact 0013 schema pair.
function assertPersonalDataPreserved(before, after) {
  if (
    before?.encoding !== "sqlite-storage-values-v1" ||
    after?.encoding !== before.encoding ||
    !Array.isArray(before.tables) ||
    !Array.isArray(after.tables) ||
    !Array.isArray(before.objects) ||
    !Array.isArray(after.objects)
  )
    fail("complete preservation snapshots required");
  for (const row of before.objects) {
    const actual = after.objects.find((x) => x.name === row.name);
    if (row.name === "material_versions") {
      if (!actual || actual.type !== "table") fail("versions missing");
    } else if (!equal(row, actual ?? null)) fail("old object changed");
  }
  for (const row of before.tables) {
    const actual = after.tables.find((x) => x.name === row.name);
    if (!actual) fail("old table missing");
    if (row.name === journal) {
      if (
        row.schemaHash !== actual.schemaHash ||
        actual.rowCount !== row.rowCount + 1
      )
        fail("journal preservation");
    } else if (row.name === "material_versions") {
      if (
        row.rowCount !== actual.rowCount ||
        row.contentHash !== actual.contentHash
      )
        fail("versions rows changed");
    } else if (!equal(row, actual)) fail("old rows changed");
  }
}
export function createReviewedPersonalMigrationRunner({
  db,
  resourceId,
  sourceRevision,
  assemblyApprovalId,
  approvalId,
  approvalRoot,
  closedFence,
  lease,
  readReviewedSql,
  verification,
  now = Date.now,
} = {}) {
  // Validate immutable SQL and fixed profiles BEFORE invoking even prepare.
  const step = reviewedPersonalTransform(readReviewedSql),
    profiles = personalSchemaProfiles();
  if (
    typeof db?.prepare !== "function" ||
    typeof db.batch !== "function" ||
    !locator(resourceId) ||
    !commit(sourceRevision) ||
    !locator(assemblyApprovalId) ||
    !locator(approvalId) ||
    typeof approvalRoot?.read !== "function" ||
    closedFence?.database !== db ||
    typeof closedFence.read !== "function" ||
    typeof closedFence.check !== "function" ||
    !/^[0-9]+-[0-9]+$/.test(lease?.runId ?? "") ||
    lease.owner !== "publish-" + lease.runId ||
    verification?.database !== db ||
    typeof verification.assembly !== "function" ||
    typeof verification.protection !== "function" ||
    !Number.isSafeInteger(lease.expiresAt) ||
    typeof now !== "function"
  )
    fail("independent root, assembly, DB fence and exact lease required");
  const capturedLease = structuredClone(lease);
  let pinned;
  const force = (sql, values = []) =>
    db
      .prepare(
        `SELECT CASE WHEN (${sql})=1 THEN 1 ELSE json('personal-migration-fence-failed') END`,
      )
      .bind(...values);
  async function gate(complete = false) {
    const parsed = rootSchema.safeParse(await approvalRoot.read(approvalId));
    if (!parsed.success) fail("strict successor approval required");
    const anchor = parsed.data;
    if (
      anchor?.schemaVersion !== "unnc-reviewed-personal-migration-v1" ||
      anchor.approvalId !== approvalId ||
      anchor.resourceId !== resourceId ||
      anchor.sourceRevision !== sourceRevision ||
      anchor.assemblyApprovalId !== assemblyApprovalId ||
      !Number.isSafeInteger(anchor.expiresAt) ||
      anchor.expiresAt <= now() ||
      anchor.approvedAt > now() ||
      anchor.approvedAt >= anchor.expiresAt ||
      !equal(anchor.migration, {
        id: step.id,
        sha256: step.sha256,
        statementHashes: step.statementHashes,
      }) ||
      anchor.beforeCatalogHash !== profiles.beforeCatalogHash ||
      anchor.afterCatalogHash !== profiles.afterCatalogHash ||
      !sha(anchor.beforeDataHash) ||
      !locator(anchor.predecessor?.approvalId) ||
      !sha(anchor.predecessor?.approvalHash) ||
      !sha(anchor.predecessor?.terminalDigest) ||
      !equal(anchor.lease, capturedLease) ||
      capturedLease.expiresAt <= now() ||
      capturedLease.expiresAt > now() + 45 * 60 * 1000 + 1000
    )
      fail("missing, expired or mismatched successor approval");
    if (
      anchor.protection.sourceResourceId !== resourceId ||
      anchor.protection.targetResourceId === resourceId ||
      !locator(anchor.protection.targetResourceId) ||
      (await verification.assembly(structuredClone(anchor))) !== true ||
      (await verification.protection(structuredClone(anchor), { complete })) !==
        true
    )
      fail("independent assembly or protected restore proof required");
    const epoch = anchor.closedEpoch;
    if (
      epoch?.state !== "closed" ||
      epoch.resourceId !== resourceId ||
      !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(
        epoch.revision ?? "",
      ) ||
      !sha(epoch.manifestHash) ||
      !locator(epoch.deploymentRevision) ||
      !equal(await closedFence.read(), epoch)
    )
      fail("closed epoch mismatch");
    if (pinned && !equal(pinned, anchor)) fail("successor root changed");
    pinned ??= structuredClone(anchor);
    const check = closedFence.check(epoch);
    if (
      !check ||
      !/^\s*SELECT\b/i.test(check.sql) ||
      !Array.isArray(check.bindings)
    )
      fail("atomic closed fence required");
    const leaseSql =
      "SELECT (SELECT count(*) FROM study_writer_lease)=1 AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))";
    return {
      anchor,
      check: force(
        `SELECT (${check.sql})=1 AND (${leaseSql})=1 AND EXISTS(SELECT 1 FROM release_maintenance WHERE singleton=1 AND operation_id=?)`,
        [
          ...check.bindings,
          capturedLease.owner,
          capturedLease.expiresAt,
          anchor.closeOperationId,
        ],
      ),
    };
  }
  async function state() {
    const catalog = await migrationCatalog(db);
    for (const d of reviewedMigrationJournalDefinitions()) {
      const found = catalog.find((r) => r.name === d.name);
      if (
        !found ||
        found.type !== d.type ||
        normalize(found.sql) !== normalize(d.sql)
      )
        fail("partial or changed journal");
    }
    const read = await db
      .prepare(`SELECT * FROM ${journal} ORDER BY migration_id`)
      .all();
    if (read.success !== true || !Array.isArray(read.results))
      fail("journal read");
    const entries = read.results;
    if (entries.length < 7 || entries.length > 8) fail("journal prefix");
    const { anchor } = await gate(entries.length === 8),
      previous = await approvalRoot.read(anchor.predecessor.approvalId);
    if (
      previous?.resourceId !== resourceId ||
      previous.approvalId !== anchor.predecessor.approvalId
    )
      fail("predecessor target");
    const checked = history(previous, entries.slice(0, 7));
    if (
      checked.anchorHash !== anchor.predecessor.approvalHash ||
      checked.terminalDigest !== anchor.predecessor.terminalDigest
    )
      fail("predecessor binding");
    const hash = personalCatalogHash(catalog),
      complete = entries.length === 8;
    if (
      hash !==
      (complete ? profiles.afterCatalogHash : profiles.beforeCatalogHash)
    )
      fail("unreviewed terminal catalog");
    const approvalHash = migrationDigest(anchor),
      operationHash = migrationDigest({
        approvalHash,
        migration: step.id,
        predecessor: checked.terminalDigest,
      });
    const receipt = {
      migrationId: step.id,
      sqlHash: step.sha256,
      approvalHash,
      operationHash,
      beforeSchemaHash: profiles.beforeCatalogHash,
      afterSchemaHash: profiles.afterCatalogHash,
      closedRevision: anchor.closedEpoch.revision,
      predecessorDigest: checked.terminalDigest,
      beforeDataHash: anchor.beforeDataHash,
      protectionHash: migrationDigest(anchor.protection),
      runId: capturedLease.runId,
      closeOperationId: anchor.closeOperationId,
    };
    if (complete) {
      const marker = await db
        .prepare(
          "SELECT count(*) n FROM material_personal_schema WHERE version=1",
        )
        .first();
      if (marker?.n !== 1) fail("personal marker missing");
      const row = entries[7];
      let parsed;
      try {
        parsed = JSON.parse(row.receipt);
      } catch {
        fail("receipt JSON");
      }
      if (
        !equal(parsed, receipt) ||
        !equal(
          Object.fromEntries(
            columns.filter((c) => c !== "receipt").map((c) => [c, row[c]]),
          ),
          {
            migration_id: step.id,
            sql_hash: step.sha256,
            approval_hash: approvalHash,
            operation_hash: operationHash,
            before_schema_hash: profiles.beforeCatalogHash,
            after_schema_hash: profiles.afterCatalogHash,
            closed_revision: anchor.closedEpoch.revision,
          },
        )
      )
        fail("successor receipt drift");
    }
    return { catalog, entries, complete, receipt, anchor };
  }
  function catalogFence(catalog, entries) {
    const list = catalog
      .filter(
        (r) =>
          !r.name.startsWith("sqlite_") &&
          !["_cf_KV", "_cf_METADATA"].includes(r.name),
      )
      .map(({ name, type, sql }) => ({ name, type, sql }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const rows = entries.map((r) =>
      Object.fromEntries(columns.map((c) => [c, r[c]])),
    );
    return force(
      `SELECT (SELECT json_group_array(json_object('name',name,'type',type,'sql',sql)) FROM (SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name))=? AND (SELECT json_group_array(json_object(${columns.map((c) => `'${c}',${c}`).join(",")})) FROM (SELECT * FROM ${journal} ORDER BY migration_id))=?`,
      [JSON.stringify(list), JSON.stringify(rows)],
    );
  }
  async function inspect() {
    const s = await state();
    await gate(s.complete);
    return Object.freeze({
      sourceRevision,
      resourceId,
      complete: s.complete,
      next: s.complete ? null : step.id,
      approvalHash: migrationDigest(s.anchor),
      predecessorDigest: s.anchor.predecessor.terminalDigest,
    });
  }
  async function apply() {
    const initial = await state();
    if (initial.complete) return Object.freeze(initial.receipt);
    const before = await migrationDataSnapshot(db);
    if (migrationDigest(before) !== initial.anchor.beforeDataHash)
      fail("prestate data changed");
    const captured = [];
    for (const table of before.tables) {
      const q = (name) => '"' + name.replaceAll('"', '""') + '"';
      const cols = await db
        .prepare(`PRAGMA table_xinfo(${q(table.name)})`)
        .all();
      if (cols.success !== true || !cols.results?.length)
        fail("preservation columns");
      const cell = (name) => {
        const n = q(name);
        return `json_array(typeof(${n}),CASE typeof(${n}) WHEN 'null' THEN NULL WHEN 'integer' THEN CAST(${n} AS TEXT) WHEN 'real' THEN printf('%!.26g',${n}) ELSE hex(${n}) END)`;
      };
      const query = `SELECT json_group_array(v) encoded FROM (SELECT json_array(${cols.results.map((c) => cell(c.name)).join(",")}) v FROM ${q(table.name)} ORDER BY v)`;
      const read = await db.prepare(query).all();
      if (
        read.success !== true ||
        read.results?.length !== 1 ||
        typeof read.results[0].encoded !== "string"
      )
        fail("preservation rows");
      captured.push({
        name: table.name,
        sql: `SELECT (${query})=?`,
        value: read.results[0].encoded,
      });
    }
    if (
      migrationDigest(await migrationDataSnapshot(db)) !==
      initial.anchor.beforeDataHash
    )
      fail("prestate changed during capture");
    const rowFences = (tail) =>
      captured
        .filter((c) => !tail || c.name !== journal)
        .map((c) => force(c.sql, [c.value]));
    const expectedCatalog = initial.catalog.filter(
      (d) => d.name !== "material_versions",
    );
    expectedCatalog.push({
      name: "material_versions",
      type: "table",
      sql: step.statements[2].replace(
        "CREATE TABLE material_versions_personal",
        'CREATE TABLE "material_versions"',
      ),
    });
    for (const [index, name] of [
      [7, "material_personal_schema"],
      [9, "material_display_names"],
      [10, "material_name_operations"],
    ])
      expectedCatalog.push({
        name,
        type: "table",
        sql: step.statements[index],
      });
    if (personalCatalogHash(expectedCatalog) !== profiles.afterCatalogHash)
      fail("compiled post catalog drift");
    const r = initial.receipt;
    // Correlate rows with the in-transaction copy rather than trusting counts only.
    const unchanged =
      "SELECT NOT EXISTS(SELECT * FROM material_versions EXCEPT SELECT * FROM material_versions_snapshot) AND NOT EXISTS(SELECT * FROM material_versions_snapshot EXCEPT SELECT * FROM material_versions)";
    const statements = [];
    for (const [i, sql] of step.statements.entries()) {
      // Check equality while the exact copy still exists, before its DROP.
      if (i === 6) statements.push(force(unchanged));
      statements.push(db.prepare(sql));
    }
    const fk = force(
      "SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
    );
    const insert = db
      .prepare(`INSERT INTO ${journal} VALUES(?,?,?,?,?,?,?,?)`)
      .bind(
        step.id,
        step.sha256,
        r.approvalHash,
        r.operationHash,
        r.beforeSchemaHash,
        r.afterSchemaHash,
        r.closedRevision,
        JSON.stringify(r),
      );
    const expectedEntries = [
      ...initial.entries,
      {
        migration_id: step.id,
        sql_hash: step.sha256,
        approval_hash: r.approvalHash,
        operation_hash: r.operationHash,
        before_schema_hash: r.beforeSchemaHash,
        after_schema_hash: r.afterSchemaHash,
        closed_revision: r.closedRevision,
        receipt: JSON.stringify(r),
      },
    ];
    let error;
    try {
      const results = await db.batch([
        (await gate()).check,
        catalogFence(initial.catalog, initial.entries),
        ...rowFences(false),
        ...statements,
        ...rowFences(true),
        fk,
        insert,
        ...rowFences(true),
        catalogFence(expectedCatalog, expectedEntries),
        force(
          "SELECT (SELECT count(*) FROM material_personal_schema)=1 AND EXISTS(SELECT 1 FROM material_personal_schema WHERE version=1) AND NOT EXISTS(SELECT 1 FROM material_display_names) AND NOT EXISTS(SELECT 1 FROM material_name_operations)",
        ),
        force("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
        (await gate()).check,
      ]);
      if (!Array.isArray(results) || results.some((x) => x.success !== true))
        fail("batch rejected");
    } catch (e) {
      error = e;
    }
    // Unknown response: only read back this exact receipt; never issue another batch.
    const saved = await state();
    if (!saved.complete) {
      if (error) throw error;
      fail("receipt not read back");
    }
    const after = await migrationDataSnapshot(db);
    assertPersonalDataPreserved(before, after);
    await gate(true);
    return Object.freeze(saved.receipt);
  }
  return Object.freeze({ inspect, apply });
}
