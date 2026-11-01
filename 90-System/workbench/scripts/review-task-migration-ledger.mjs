// Exact 0013 -> 0014 -> 0015 successor. No CLI, remote discovery or default
// approval root: an operator must supply independently verified ports.
import {
  personalMigrationDatabaseId,
  personalMigrationRecoverySchema,
} from "../lib/release/personal-migration-contract.mjs";
import {
  personalCatalogHash,
  personalSchemaProfiles,
  reviewedPersonalTransform,
} from "./personal-materials-transform.mjs";
import {
  migrationCatalog,
  migrationDataSnapshot,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
  reviewedMigrationJournalDefinitions,
} from "./production-migration-ledger.mjs";
import { reviewTaskSuccessorPlans } from "./task-material-schema-plan.mjs";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";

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
const same = (a, b) => migrationDigest(a) === migrationDigest(b);
const hash = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const commit = (s) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
const symbol = (s) =>
  typeof s === "string" && /^[A-Za-z0-9:._-]{1,200}$/.test(s);
const closed = (message) => {
  throw Error("Review task migration closed: " + message);
};
const normalize = (s) =>
  s
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  same(Object.keys(value).sort(), [...keys].sort());

function fixedDefinitions() {
  return reviewTaskSuccessorPlans().map((step) => ({
    ...step,
    definitions: stage3SchemaPlan(
      step.path.split("/").at(-1),
      step.sql,
    ).statements.map((sql) => {
      const match =
        /^CREATE\s+(TABLE|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)/i.exec(
          sql,
        );
      if (!match) closed("unexpected fixed SQL");
      return { name: match[2], type: match[1].toLowerCase(), sql };
    }),
  }));
}

function verifyPredecessor(entries, baseCatalog, resourceId) {
  const steps = reviewedMigrationSteps();
  if (entries.length !== 8 || steps.length !== 7) closed("0013 journal prefix");
  for (const [index, step] of steps.entries()) {
    const row = entries[index];
    let receipt;
    try {
      receipt = JSON.parse(row.receipt);
    } catch {
      closed("predecessor receipt");
    }
    if (
      row.migration_id !== step.id ||
      row.sql_hash !== step.sha256 ||
      ![
        row.approval_hash,
        row.operation_hash,
        row.before_schema_hash,
        row.after_schema_hash,
      ].every(hash) ||
      !symbol(row.closed_revision) ||
      !same(
        [
          receipt.migrationId,
          receipt.sqlHash,
          receipt.approvalHash,
          receipt.operationHash,
          receipt.beforeSchemaHash,
          receipt.afterSchemaHash,
          receipt.closedRevision,
        ],
        columns.slice(0, -1).map((key) => row[key]),
      )
    )
      closed("predecessor journal drift");
  }
  const row = entries[7];
  let receipt;
  try {
    receipt = JSON.parse(row.receipt);
  } catch {
    closed("0013 receipt");
  }
  const personal = reviewedPersonalTransform();
  const profiles = personalSchemaProfiles();
  const pair = [profiles, ...(profiles.compatibleCatalogs ?? [])].find(
    (item) => item.afterCatalogHash === personalCatalogHash(baseCatalog),
  );
  const recovery = personalMigrationRecoverySchema.safeParse(receipt?.recovery);
  if (
    !pair ||
    !recovery.success ||
    !commit(receipt.sourceRevision) ||
    receipt.resourceId !== resourceId ||
    !receipt.lease ||
    !symbol(receipt.lease.owner) ||
    !symbol(receipt.lease.runId) ||
    !Number.isSafeInteger(receipt.lease.expiresAt) ||
    receipt.recovery.snapshotHash !== receipt.recovery.replayedSnapshotHash
  )
    closed("0013 predecessor contract");
  const predecessorDigest = migrationDigest(entries.slice(0, 7));
  const contractHash = migrationDigest({
    resourceId,
    sourceRevision: receipt.sourceRevision,
    lease: receipt.lease,
    recovery: receipt.recovery,
  });
  const expected = {
    migrationId: personal.id,
    sqlHash: personal.sha256,
    contractHash,
    operationHash: migrationDigest({
      contractHash,
      migration: personal.id,
      predecessorDigest,
    }),
    beforeSchemaHash: pair.beforeCatalogHash,
    afterSchemaHash: pair.afterCatalogHash,
    predecessorDigest,
    beforeDataHash: receipt.recovery.snapshotHash,
    resourceId,
    sourceRevision: receipt.sourceRevision,
    recovery: receipt.recovery,
    lease: receipt.lease,
    runId: receipt.lease.runId,
  };
  if (
    !same(receipt, expected) ||
    !same(
      columns.slice(0, -1).map((key) => row[key]),
      [
        personal.id,
        personal.sha256,
        contractHash,
        expected.operationHash,
        pair.beforeCatalogHash,
        pair.afterCatalogHash,
        receipt.lease.runId,
      ],
    )
  )
    closed("0013 receipt mismatch");
}

// Verify the committed 0013 -> 0015 lineage without reading learning data.
// The fixed 0013 profile, every immutable journal definition and both exact
// successor schemas must match. Receipt digests bind each row to its prefix.
export async function verifyCompletedReviewTaskPredecessor(
  db,
  { catalog, entries } = {},
) {
  if (
    !Array.isArray(catalog) ||
    !Array.isArray(entries) ||
    entries.length !== 10
  )
    closed("completed predecessor required");
  for (const definition of reviewedMigrationJournalDefinitions()) {
    const found = catalog.find((row) => row.name === definition.name);
    if (
      !found ||
      found.type !== definition.type ||
      normalize(found.sql) !== normalize(definition.sql)
    )
      closed("journal schema drift");
  }
  const steps = fixedDefinitions();
  const names = new Set(
    steps.flatMap((step) => step.definitions.map((d) => d.name)),
  );
  const base = catalog.filter((row) => !names.has(row.name));
  verifyPredecessor(entries.slice(0, 8), base, personalMigrationDatabaseId);
  const marker = await db
    .prepare("SELECT count(*) n FROM material_personal_schema WHERE version=1")
    .first();
  if (marker?.n !== 1) closed("0013 marker missing");
  let expected = base;
  for (const [i, step] of steps.entries()) {
    const before = migrationSchemaHash(expected);
    for (const definition of step.definitions) {
      if (base.some((row) => row.name === definition.name))
        closed("schema collision");
      const found = catalog.find((row) => row.name === definition.name);
      if (
        !found ||
        found.type !== definition.type ||
        normalize(found.sql) !== normalize(definition.sql)
      )
        closed("successor schema drift");
    }
    expected = [...expected, ...step.definitions];
    const after = migrationSchemaHash(expected),
      row = entries[8 + i];
    let receipt;
    try {
      receipt = JSON.parse(row.receipt);
    } catch {
      closed("successor receipt");
    }
    const predecessorDigest = migrationDigest(entries.slice(0, 8 + i));
    const expectedOperation = migrationDigest({
      contractHash: row.approval_hash,
      migration: step.id,
      predecessorDigest,
    });
    if (
      row.migration_id !== step.id ||
      row.sql_hash !== step.sha256 ||
      !hash(row.approval_hash) ||
      !hash(row.operation_hash) ||
      row.before_schema_hash !== before ||
      row.after_schema_hash !== after ||
      row.operation_hash !== expectedOperation ||
      !symbol(row.closed_revision) ||
      !exact(receipt, [
        "migrationId",
        "sqlHash",
        "contractHash",
        "operationHash",
        "beforeSchemaHash",
        "afterSchemaHash",
        "predecessorDigest",
        "initialDataHash",
        "resourceId",
        "sourceRevision",
        "runId",
      ]) ||
      receipt.migrationId !== step.id ||
      receipt.sqlHash !== step.sha256 ||
      receipt.contractHash !== row.approval_hash ||
      receipt.operationHash !== row.operation_hash ||
      receipt.beforeSchemaHash !== before ||
      receipt.afterSchemaHash !== after ||
      receipt.predecessorDigest !== predecessorDigest ||
      !hash(receipt.initialDataHash) ||
      receipt.resourceId !== personalMigrationDatabaseId ||
      !commit(receipt.sourceRevision) ||
      receipt.runId !== row.closed_revision
    )
      closed("successor receipt mismatch");
  }
  if (migrationSchemaHash(expected) !== migrationSchemaHash(catalog))
    closed("unreviewed schema profile");
}

// A pre-existing 0014/0015 schema may have been installed without journal
// entries. Verify its exact catalog against the same frozen profiles without
// inventing historical receipts; existing early history remains mandatory.
export async function verifyExistingReviewTaskSchema(
  db,
  { catalog, entries } = {},
) {
  if (!Array.isArray(catalog) || !Array.isArray(entries))
    closed("predecessor required");
  for (const definition of reviewedMigrationJournalDefinitions()) {
    const found = catalog.find((row) => row.name === definition.name);
    if (
      !found ||
      found.type !== definition.type ||
      normalize(found.sql) !== normalize(definition.sql)
    )
      closed("journal schema drift");
  }
  // SQLite preserves whitespace immediately inside the outer table
  // parentheses. Only this known 0015 definition admits that difference;
  // all tokens, expressions, string literals and other objects remain exact.
  const normalizeExisting = (name, sql) => {
    const value = normalize(sql);
    return name === "task_manual_material_links"
      ? value
          .replace(
            /^CREATE TABLE task_manual_material_links \(\s*/,
            "CREATE TABLE task_manual_material_links (",
          )
          .replace(/\s*\)$/, ")")
      : value;
  };
  const steps = fixedDefinitions();
  const names = new Set(
    steps.flatMap((step) => step.definitions.map((d) => d.name)),
  );
  const base = catalog.filter((row) => !names.has(row.name));
  const prefix = entries.filter((row) => row.migration_id < "0014");
  verifyPredecessor(prefix, base, personalMigrationDatabaseId);
  if (
    (
      await db
        .prepare(
          "SELECT count(*) n FROM material_personal_schema WHERE version=1",
        )
        .first()
    )?.n !== 1
  )
    closed("0013 marker missing");
  let expected = base;
  for (const step of steps) {
    const before = migrationSchemaHash(expected);
    for (const definition of step.definitions) {
      const found = catalog.find((row) => row.name === definition.name);
      if (
        !found ||
        found.type !== definition.type ||
        normalizeExisting(definition.name, found.sql) !==
          normalizeExisting(definition.name, definition.sql)
      )
        closed("successor schema drift");
    }
    // Hash the actual SQL after validating it against the fixed definitions.
    // This preserves real catalog/journal hashes without changing the global
    // hashing rules or inventing historical records.
    expected = [
      ...expected,
      ...step.definitions.map((definition) =>
        catalog.find((row) => row.name === definition.name),
      ),
    ];
    const after = migrationSchemaHash(expected),
      row = entries.find((item) => item.migration_id === step.id);
    if (row) {
      let receipt;
      try {
        receipt = JSON.parse(row.receipt);
      } catch {
        closed("successor receipt");
      }
      if (
        row.sql_hash !== step.sha256 ||
        row.before_schema_hash !== before ||
        row.after_schema_hash !== after ||
        !hash(row.approval_hash) ||
        !hash(row.operation_hash) ||
        !symbol(row.closed_revision) ||
        receipt?.migrationId !== step.id ||
        receipt.sqlHash !== row.sql_hash ||
        receipt.contractHash !== row.approval_hash ||
        receipt.operationHash !== row.operation_hash ||
        receipt.beforeSchemaHash !== before ||
        receipt.afterSchemaHash !== after ||
        receipt.resourceId !== personalMigrationDatabaseId ||
        receipt.runId !== row.closed_revision
      )
        closed("existing successor receipt mismatch");
    }
  }
  if (
    entries.some((row) => row.migration_id > "0015") ||
    migrationSchemaHash(expected) !== migrationSchemaHash(catalog)
  )
    closed("unreviewed schema profile");
}

// Root evidence must bind an independently checked local recovery replay and the
// exact predecessor snapshot. It cannot be derived from an old 0013 approval.
export function createReviewTaskMigrationRunner({
  db,
  resourceId,
  sourceRevision,
  lease,
  approvalId,
  approvalRoot,
  databaseIdentity,
  now = Date.now,
} = {}) {
  const steps = fixedDefinitions();
  if (
    typeof db?.prepare !== "function" ||
    typeof db?.batch !== "function" ||
    resourceId !== personalMigrationDatabaseId ||
    !commit(sourceRevision) ||
    !exact(lease, ["owner", "runId", "expiresAt"]) ||
    !symbol(lease.owner) ||
    !symbol(lease.runId) ||
    !Number.isSafeInteger(lease.expiresAt) ||
    !symbol(approvalId) ||
    typeof approvalRoot?.read !== "function" ||
    databaseIdentity?.database !== db ||
    typeof databaseIdentity?.read !== "function" ||
    typeof now !== "function"
  )
    closed("explicit fixed target, lease and independent approval required");
  lease = structuredClone(lease);
  let anchorHash;
  const currentTime = () => {
    const value = now();
    if (!Number.isSafeInteger(value)) closed("clock unavailable");
    return value;
  };
  const force = (sql, values = []) =>
    db
      .prepare(
        `SELECT CASE WHEN (${sql})=1 THEN 1 ELSE json('review-task-migration-fence-failed') END`,
      )
      .bind(...values);
  const gate = () => {
    if (lease.expiresAt <= currentTime()) closed("lease expired");
    return force(
      `SELECT EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='true' ELSE 0 END) AND (SELECT count(*) FROM study_writer_lease)=1 AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))`,
      [lease.owner, lease.expiresAt],
    );
  };
  const baseStepCount = (anchor) =>
    anchor.schemaVersion === "unnc-review-task-successor-confirmation-v1"
      ? 2
      : anchor.schemaVersion === "unnc-review-task-successor-continuation-v1"
        ? 1
        : 0;
  async function authority() {
    if (databaseIdentity.database !== db)
      closed("database identity binding changed");
    const identity = await databaseIdentity.read();
    if (!exact(identity, ["resourceId"]) || identity.resourceId !== resourceId)
      closed("database identity mismatch");
    const raw = await approvalRoot.read(approvalId);
    const continuation =
      raw?.schemaVersion === "unnc-review-task-successor-continuation-v1";
    const confirmation =
      raw?.schemaVersion === "unnc-review-task-successor-confirmation-v1";
    if (
      !exact(raw, [
        "schemaVersion",
        "approvalId",
        "resourceId",
        "sourceRevision",
        "lease",
        "expiresAt",
        "recovery",
        "initialDataSnapshot",
        "predecessorJournalDigest",
        "profiles",
        ...(continuation || confirmation ? ["priorApproval"] : []),
      ]) ||
      (!continuation &&
        !confirmation &&
        raw.schemaVersion !== "unnc-review-task-successor-v1") ||
      raw.approvalId !== approvalId ||
      raw.resourceId !== resourceId ||
      raw.sourceRevision !== sourceRevision ||
      !same(raw.lease, lease) ||
      !Number.isSafeInteger(raw.expiresAt) ||
      raw.expiresAt <= currentTime() ||
      raw.expiresAt > lease.expiresAt ||
      !personalMigrationRecoverySchema.safeParse(raw.recovery).success ||
      raw.recovery.snapshotHash !== raw.recovery.replayedSnapshotHash ||
      migrationDigest(raw.initialDataSnapshot) !== raw.recovery.snapshotHash ||
      !hash(raw.predecessorJournalDigest) ||
      !Array.isArray(raw.profiles)
    )
      closed("missing, expired or mismatched successor approval");
    if (continuation || confirmation) {
      const validatePrior = (prior, allowContinuation) => {
        const previousContinuation =
          prior?.schemaVersion === "unnc-review-task-successor-continuation-v1";
        if (
          !exact(prior, [
            "schemaVersion",
            "approvalId",
            "resourceId",
            "sourceRevision",
            "lease",
            "expiresAt",
            "recovery",
            "initialDataSnapshot",
            "predecessorJournalDigest",
            "profiles",
            ...(previousContinuation ? ["priorApproval"] : []),
          ]) ||
          (prior.schemaVersion !== "unnc-review-task-successor-v1" &&
            !(allowContinuation && previousContinuation)) ||
          !symbol(prior.approvalId) ||
          prior.resourceId !== resourceId ||
          prior.sourceRevision !== sourceRevision ||
          !exact(prior.lease, ["owner", "runId", "expiresAt"]) ||
          !symbol(prior.lease.owner) ||
          !symbol(prior.lease.runId) ||
          !Number.isSafeInteger(prior.lease.expiresAt) ||
          !Number.isSafeInteger(prior.expiresAt) ||
          prior.expiresAt > prior.lease.expiresAt ||
          !personalMigrationRecoverySchema.safeParse(prior.recovery).success ||
          prior.recovery.snapshotHash !== prior.recovery.replayedSnapshotHash ||
          migrationDigest(prior.initialDataSnapshot) !==
            prior.recovery.snapshotHash ||
          prior.predecessorJournalDigest !== raw.predecessorJournalDigest ||
          !same(prior.profiles, raw.profiles)
        )
          closed("invalid prior successor approval");
        if (previousContinuation) {
          validatePrior(prior.priorApproval, false);
          preserve(
            prior.priorApproval.initialDataSnapshot,
            prior.initialDataSnapshot,
            1,
            true,
          );
        }
      };
      const prior = raw.priorApproval;
      validatePrior(prior, confirmation);
      const priorBase = baseStepCount(prior);
      preserve(
        prior.initialDataSnapshot,
        raw.initialDataSnapshot,
        baseStepCount(raw) - priorBase,
        true,
        priorBase,
      );
    }
    const current = migrationDigest(raw);
    if (anchorHash && anchorHash !== current) closed("approval changed");
    anchorHash = current;
    return structuredClone(raw);
  }
  async function state(anchor) {
    const catalog = await migrationCatalog(db);
    for (const definition of reviewedMigrationJournalDefinitions()) {
      const found = catalog.find((row) => row.name === definition.name);
      if (
        !found ||
        found.type !== definition.type ||
        normalize(found.sql) !== normalize(definition.sql)
      )
        closed("journal schema drift");
    }
    const read = await db
      .prepare(`SELECT * FROM ${journal} ORDER BY migration_id`)
      .all();
    if (
      read.success !== true ||
      !Array.isArray(read.results) ||
      read.results.length < 8 ||
      read.results.length > 10
    )
      closed("journal sequence");
    const entries = read.results,
      count = entries.length - 8;
    if (count < baseStepCount(anchor))
      closed("approval requires committed predecessor steps");
    const names = new Set(
      steps.flatMap((step) => step.definitions.map((d) => d.name)),
    );
    const base = catalog.filter((row) => !names.has(row.name));
    verifyPredecessor(entries.slice(0, 8), base, resourceId);
    if (
      migrationDigest(entries.slice(0, 8)) !== anchor.predecessorJournalDigest
    )
      closed("predecessor journal changed");
    if (
      !(
        await db
          .prepare(
            "SELECT count(*) n FROM material_personal_schema WHERE version=1",
          )
          .first()
      )?.n
    )
      closed("0013 marker missing");
    let expected = base;
    const profiles = [];
    for (const [i, step] of steps.entries()) {
      const beforeSchemaHash = migrationSchemaHash(expected);
      for (const definition of step.definitions) {
        if (base.some((row) => row.name === definition.name))
          closed("schema collision");
        const found = catalog.find((row) => row.name === definition.name);
        if (
          i < count
            ? !found ||
              found.type !== definition.type ||
              normalize(found.sql) !== normalize(definition.sql)
            : Boolean(found)
        )
          closed("successor schema drift");
      }
      expected = [...expected, ...step.definitions];
      profiles.push({
        id: step.id,
        sha256: step.sha256,
        beforeSchemaHash,
        afterSchemaHash: migrationSchemaHash(expected),
      });
    }
    if (
      !same(profiles, anchor.profiles) ||
      migrationSchemaHash(catalog) !==
        (count
          ? profiles[count - 1].afterSchemaHash
          : profiles[0].beforeSchemaHash)
    )
      closed("unreviewed schema profile");
    const contractHash = migrationDigest(anchor);
    const receipts = [];
    for (let i = 0; i < count; i++) {
      const row = entries[8 + i],
        step = steps[i],
        profile = profiles[i];
      const predecessorDigest = migrationDigest(entries.slice(0, 8 + i));
      let stepAnchor = anchor;
      if (anchor.schemaVersion === "unnc-review-task-successor-confirmation-v1")
        stepAnchor = anchor.priorApproval;
      if (
        i === 0 &&
        stepAnchor.schemaVersion ===
          "unnc-review-task-successor-continuation-v1"
      )
        stepAnchor = stepAnchor.priorApproval;
      const stepContractHash = migrationDigest(stepAnchor);
      const receipt = {
        migrationId: step.id,
        sqlHash: step.sha256,
        contractHash: stepContractHash,
        operationHash: migrationDigest({
          contractHash: stepContractHash,
          migration: step.id,
          predecessorDigest,
        }),
        beforeSchemaHash: profile.beforeSchemaHash,
        afterSchemaHash: profile.afterSchemaHash,
        predecessorDigest,
        initialDataHash: stepAnchor.recovery.snapshotHash,
        resourceId,
        sourceRevision,
        runId: stepAnchor.lease.runId,
      };
      let recorded;
      try {
        recorded = JSON.parse(row.receipt);
      } catch {
        closed("successor receipt");
      }
      if (
        !same(recorded, receipt) ||
        !same(
          columns.slice(0, -1).map((key) => row[key]),
          [
            step.id,
            step.sha256,
            stepContractHash,
            receipt.operationHash,
            profile.beforeSchemaHash,
            profile.afterSchemaHash,
            stepAnchor.lease.runId,
          ],
        )
      )
        closed("successor receipt mismatch");
      receipts.push(receipt);
    }
    return { catalog, entries, count, profiles, contractHash, receipts };
  }
  function preserve(before, after, count, renewedLease = false, baseCount = 0) {
    if (
      before?.encoding !== "sqlite-storage-values-v1" ||
      after?.encoding !== before.encoding ||
      !Array.isArray(before.objects) ||
      !Array.isArray(before.tables)
    )
      closed("backup snapshot incomplete");
    for (const section of ["objects", "tables"])
      for (const row of before[section]) {
        const current = after[section].find((item) => item.name === row.name);
        if (section === "tables" && row.name === journal) {
          if (
            !current ||
            current.schemaHash !== row.schemaHash ||
            current.rowCount !== row.rowCount + count
          )
            closed("journal preservation");
        } else if (
          !(
            renewedLease &&
            section === "tables" &&
            row.name === "study_writer_lease"
          ) &&
          !same(row, current ?? null)
        )
          closed("original data changed");
      }
    const addedTables = steps
      .slice(baseCount, baseCount + count)
      .flatMap((step) =>
        step.definitions.filter((d) => d.type === "table").map((d) => d.name),
      );
    for (const name of addedTables)
      if (after.tables.find((row) => row.name === name)?.rowCount !== 0)
        closed("successor tables not empty");
  }
  function catalogFence(catalog, entries) {
    const objects = catalog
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
      [JSON.stringify(objects), JSON.stringify(rows)],
    );
  }
  async function captureRows(snapshot) {
    const captured = [];
    for (const table of snapshot.tables) {
      const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
      const cols = await db
        .prepare("SELECT * FROM pragma_table_xinfo(?)")
        .bind(table.name)
        .all();
      if (cols.success !== true || !cols.results?.length)
        closed("preservation columns");
      const cell = (name) => {
        const n = quote(name);
        return `json_array(typeof(${n}),CASE typeof(${n}) WHEN 'null' THEN NULL WHEN 'integer' THEN CAST(${n} AS TEXT) WHEN 'real' THEN printf('%!.26g',${n}) ELSE hex(${n}) END)`;
      };
      const query = `SELECT json_group_array(v) encoded FROM (SELECT json_array(${cols.results.map((c) => cell(c.name)).join(",")}) v FROM ${quote(table.name)} ORDER BY v)`;
      const read = await db.prepare(query).all();
      if (
        read.success !== true ||
        read.results?.length !== 1 ||
        typeof read.results[0].encoded !== "string"
      )
        closed("preservation rows");
      captured.push({
        name: table.name,
        sql: `SELECT (${query})=?`,
        value: read.results[0].encoded,
      });
    }
    return captured;
  }
  async function inspect() {
    const anchor = await authority(),
      current = await state(anchor);
    preserve(
      anchor.initialDataSnapshot,
      await migrationDataSnapshot(db),
      current.count - baseStepCount(anchor),
      false,
      baseStepCount(anchor),
    );
    return {
      complete: current.count === 2,
      next: steps[current.count]?.id ?? null,
      receipts: current.receipts,
    };
  }
  async function apply() {
    let anchor = await authority(),
      current = await state(anchor);
    if (current.count === 2) {
      const snapshot = await migrationDataSnapshot(db);
      preserve(
        anchor.initialDataSnapshot,
        snapshot,
        2 - baseStepCount(anchor),
        false,
        baseStepCount(anchor),
      );
      const captured = await captureRows(snapshot);
      if (!same(await migrationDataSnapshot(db), snapshot))
        closed("prestate changed during capture");
      const checks = [
        gate(),
        catalogFence(current.catalog, current.entries),
        ...captured.map((row) => force(row.sql, [row.value])),
        force("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
        gate(),
      ];
      const checked = await db.batch(checks);
      if (
        !Array.isArray(checked) ||
        checked.length !== checks.length ||
        checked.some((row) => row.success !== true)
      )
        closed("lease fence rejected");
      await authority();
    }
    while (current.count < 2) {
      const before = await migrationDataSnapshot(db);
      const baseCount = baseStepCount(anchor);
      preserve(
        anchor.initialDataSnapshot,
        before,
        current.count - baseCount,
        false,
        baseCount,
      );
      if (
        current.count === baseCount &&
        migrationDigest(before) !== anchor.recovery.snapshotHash
      )
        closed("backup prestate changed");
      const captured = await captureRows(before);
      if (!same(await migrationDataSnapshot(db), before))
        closed("prestate changed during capture");
      const step = steps[current.count],
        profile = current.profiles[current.count],
        predecessorDigest = migrationDigest(current.entries),
        contractHash = current.contractHash;
      const receipt = {
        migrationId: step.id,
        sqlHash: step.sha256,
        contractHash,
        operationHash: migrationDigest({
          contractHash,
          migration: step.id,
          predecessorDigest,
        }),
        beforeSchemaHash: profile.beforeSchemaHash,
        afterSchemaHash: profile.afterSchemaHash,
        predecessorDigest,
        initialDataHash: anchor.recovery.snapshotHash,
        resourceId,
        sourceRevision,
        runId: lease.runId,
      };
      const fences = (tail) =>
        captured
          .filter((row) => !tail || row.name !== journal)
          .map((row) => force(row.sql, [row.value]));
      const afterCatalog = [
        ...current.catalog,
        ...step.definitions.map((definition) => ({
          ...definition,
          sql: definition.sql
            .replace(/\bIF\s+NOT\s+EXISTS\s+/i, "")
            .replace(/;\s*$/, ""),
        })),
      ];
      const afterEntries = [
        ...current.entries,
        {
          migration_id: step.id,
          sql_hash: step.sha256,
          approval_hash: contractHash,
          operation_hash: receipt.operationHash,
          before_schema_hash: profile.beforeSchemaHash,
          after_schema_hash: profile.afterSchemaHash,
          closed_revision: lease.runId,
          receipt: JSON.stringify(receipt),
        },
      ];
      await authority();
      let error;
      try {
        const statements = [
          gate(),
          catalogFence(current.catalog, current.entries),
          ...fences(false),
          ...step.definitions.map((d) => db.prepare(d.sql)),
          ...fences(true),
          force("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
          db
            .prepare(`INSERT INTO ${journal} VALUES(?,?,?,?,?,?,?,?)`)
            .bind(
              step.id,
              step.sha256,
              contractHash,
              receipt.operationHash,
              profile.beforeSchemaHash,
              profile.afterSchemaHash,
              lease.runId,
              JSON.stringify(receipt),
            ),
          ...fences(true),
          catalogFence(afterCatalog, afterEntries),
          gate(),
        ];
        const result = await db.batch(statements);
        if (
          !Array.isArray(result) ||
          result.length !== statements.length ||
          result.some((row) => row.success !== true)
        )
          closed("batch rejected");
      } catch (cause) {
        error = cause;
      }
      anchor = await authority();
      const confirmed = await state(anchor);
      if (
        confirmed.count !== current.count + 1 ||
        !same(confirmed.receipts.at(-1), receipt)
      ) {
        if (error) throw error;
        closed("receipt not confirmed");
      }
      preserve(
        anchor.initialDataSnapshot,
        await migrationDataSnapshot(db),
        confirmed.count - baseStepCount(anchor),
        false,
        baseStepCount(anchor),
      );
      current = confirmed;
    }
    return { complete: true, receipts: current.receipts };
  }
  return Object.freeze({ inspect, apply });
}
