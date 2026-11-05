// Local-only executable rehearsal. It accepts only isolated in-memory SQLite
// databases populated with synthetic identities and never grants admission.
// Production requires an independently bound identity authority and fenced
// restore proof; this module deliberately has no HTTP or deployment entrypoint.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTestSchema } from "../tests/fixtures/test-schema.mjs";
import { emailVerificationSchemaPlan } from "./email-verification-schema-plan.mjs";

// Exact reviewed trigger definitions; a partial or modified fence cannot be restored.
const fenceTriggerHashes = Object.freeze({
  model_dispatch_permit_precedes_attempt:
    "72cadf9db3235ea4decd4da59226932f3d6b371a9df39547388084b00aaf0ce5",
  model_dispatch_fence_update:
    "1dc7e8cba8ca597ed276b4eb528cdfb103bc4affebd9ee442c9213d3c960f6ce",
  model_dispatch_fence_insert:
    "2cb25604c0d85637bd8ed06bf22feb25c322fbfab2bee81a91861688a4838480",
  model_dispatch_permit_finish:
    "bd0d4ecb05871c6f3270b8cd780b3d8b46e766f98d7e2997945ed1b5085517b8",
});
const isFenceTrigger = (entry) =>
  entry.type === "trigger" && Object.hasOwn(fenceTriggerHashes, entry.name);
function fenceSchema(schema) {
  const entries = schema.filter(isFenceTrigger);
  if (!entries.length) return false;
  if (
    entries.length !== Object.keys(fenceTriggerHashes).length ||
    entries.some(
      (entry) =>
        createHash("sha256")
          .update(entry.sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim())
          .digest("hex") !== fenceTriggerHashes[entry.name],
    )
  )
    return fail("SCHEMA_MISMATCH");
  return true;
}
const proofs = new WeakMap();
const assetProofs = new WeakMap();
const currentTables = new Set([
  "account_access_operations",
  "account_admin_audit",
  "account_capability_grants",
  "account_grant_state",
  "account_legacy_owner_map",
  "account_lifecycle",
  "account_profiles",
  "ai_daily_usage",
  "auth_rate_limits",
  "auth_revoked_legacy",
  "auth_users",
  "legacy_owner_audit",
  "legacy_owner_operations",
  "login_attempts",
  "material_contributors",
  "material_intake_artifacts",
  "material_intake_operations",
  "material_intakes",
  "material_lifecycle",
  "material_lifecycle_operations",
  "material_model_calls",
  "material_upload_receipts",
  "platform_legacy_owner",
  "platform_owner",
  "private_learning_model_calls",
  "private_learning_operations",
  "registration_email_invite_events",
  "registration_email_invites",
  "release_backup_evidence",
  "release_maintenance",
  "release_maintenance_operations",
  "study_writer_lease",
  "task_operations",
  "verified_account_emails",
]);
const clearTables = new Set([
  "auth_form_tokens",
  "auth_password_reset_tokens",
  "auth_sessions",
  "email_verification_challenges",
  "legacy_owner_sessions",
]);
const learningTables = new Set([
  "account_task_content",
  "cloud_reviews",
  "cloud_sessions",
  "cloud_sync",
  "course_aliases",
  "course_catalog",
  "material_display_names",
  "material_initial_questions",
  "material_legacy_ids",
  "material_name_operations",
  "material_originals",
  "material_personal_schema",
  "material_question_proofs",
  "material_task_links",
  "material_versions",
  "practice_archives",
  "private_learning_mastery",
  "private_learning_review_preference_ops",
  "private_learning_review_preferences",
  "private_learning_sessions",
  "private_course_preferences",
  "private_course_preference_receipts",
  "recall_followups",
  "task_cache",
  "task_checks",
  "task_manual_material_links",
  "task_manual_material_unlinks",
  "task_sync_state",
  "task_versions",
  "user_files",
  "user_workbench_snapshots",
]);
const appendOnlyTables = [
  "account_access_operations",
  "account_admin_audit",
  "legacy_owner_audit",
  "legacy_owner_operations",
  "registration_email_invite_events",
  "release_maintenance_operations",
];
const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
const canonical = (value) =>
  JSON.stringify(value, (_key, v) =>
    v instanceof Uint8Array ? { blob: Array.from(v) } : v,
  );
const digest = (value) =>
  createHash("sha256").update(canonical(value)).digest("hex");
class SyntheticPlanCError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
export function syntheticPlanCDiagnostic(error) {
  const code =
    error instanceof SyntheticPlanCError ? error.code : "UNEXPECTED_FAILURE";
  const identityBlocked = new Set([
    "IDENTITY_PROOF_REQUIRED",
    "IDENTITY_SOURCE_UNAVAILABLE",
    "SOURCE_UNAVAILABLE",
    "SOURCE_ALIAS",
    "NON_SYNTHETIC_SOURCE",
    "SCHEMA_MISMATCH",
    "SOURCE_INCONSISTENT",
    "IDENTITY_SOURCE_CHANGED",
    "IDENTITY_SOURCE_INCONSISTENT",
    "ACCOUNT_SET_CONFLICT",
    "OWNER_MAPPING_CONFLICT",
    "IDENTITY_HISTORY_CONFLICT",
  ]);
  return {
    status: "blocked",
    code,
    next: identityBlocked.has(code)
      ? "manual-identity-verification"
      : "investigate-backup-or-retry",
    grantsProductionAdmission: false,
  };
}
const fail = (code) => {
  throw new SyntheticPlanCError(code);
};
const schemaOf = (db) =>
  db
    .prepare(
      "SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name",
    )
    .all()
    .map((r) => ({ ...r }));
const allRows = (db, name) =>
  db
    .prepare(`SELECT * FROM ${quote(name)}`)
    .all()
    .map((r) => ({ ...r }))
    .sort((a, b) => canonical(a).localeCompare(canonical(b)));
const tableNames = (schema) =>
  schema
    .filter((s) => s.type === "table")
    .map((s) => s.name)
    .sort();
function baselineSchema(
  profile = "email-0016-v1",
  withUnlinks = false,
  withCoursePreferences = false,
) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(createTestSchema().sql);
    if (profile === "email-0016-v1") db.exec(emailVerificationSchemaPlan().sql);
    if (withUnlinks)
      db.exec(
        readFileSync(
          new URL(
            "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
    if (withCoursePreferences)
      db.exec(
        readFileSync(
          new URL(
            "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
    return schemaOf(db);
  } finally {
    db.close();
  }
}
function checkSynthetic(db, profile = "email-0016-v1") {
  try {
    if (!(db instanceof DatabaseSync)) return fail("SOURCE_UNAVAILABLE");
    const attached = db.prepare("PRAGMA database_list").all();
    if (
      !attached.some((r) => r.name === "main" && r.file === "") ||
      attached.some((r) => !["main", "temp"].includes(r.name) || r.file !== "")
    )
      return fail("NON_SYNTHETIC_SOURCE");
    const schema = schemaOf(db);
    const withUnlinks = schema.some(
      (item) => item.name === "task_manual_material_unlinks",
    );
    const withCoursePreferences = schema.some(
      (item) => item.name === "private_course_preferences",
    );
    if (
      canonical(schema.filter((entry) => !isFenceTrigger(entry))) !==
      canonical(baselineSchema(profile, withUnlinks, withCoursePreferences))
    )
      return fail("SCHEMA_MISMATCH");
    fenceSchema(schema);
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      return fail("SOURCE_INCONSISTENT");
    const users = allRows(db, "auth_users");
    if (
      !users.length ||
      users.some(
        (r) =>
          !/^fixture_[a-z0-9_]+$/.test(r.username) ||
          (r.student_email !== null &&
            !String(r.student_email).endsWith("@synthetic.invalid")),
      )
    )
      return fail("NON_SYNTHETIC_SOURCE");
    for (const table of profile === "email-0016-v1"
      ? [
          "verified_account_emails",
          "registration_email_invites",
          "email_verification_challenges",
        ]
      : [])
      if (
        allRows(db, table).some(
          (r) => !String(r.email).endsWith("@synthetic.invalid"),
        )
      )
        return fail("NON_SYNTHETIC_SOURCE");
    return schema;
  } catch (error) {
    if (error instanceof SyntheticPlanCError) throw error;
    return fail("SOURCE_UNAVAILABLE");
  }
}
function capture(db, profile = "email-0016-v1") {
  const schema = checkSynthetic(db, profile),
    names = tableNames(schema),
    tables = {},
    columns = {};
  const expected = new Set([
    ...currentTables,
    ...clearTables,
    ...learningTables,
    "workbench_snapshot",
  ]);
  // The unlink table is additive; older backups and current snapshots may
  // legitimately predate the migration. It is classified when present.
  if (!names.includes("task_manual_material_unlinks"))
    expected.delete("task_manual_material_unlinks");
  if (!names.includes("private_course_preferences")) {
    expected.delete("private_course_preferences");
    expected.delete("private_course_preference_receipts");
  }
  if (profile === "task-material-0015-v1")
    for (const name of [
      "verified_account_emails",
      "registration_email_invites",
      "registration_email_invite_events",
      "email_verification_challenges",
    ])
      expected.delete(name);
  if (
    names.length !== expected.size ||
    names.some((name) => !expected.has(name))
  )
    return fail("UNCLASSIFIED_SCHEMA");
  for (const name of names) {
    tables[name] = allRows(db, name);
    columns[name] = db
      .prepare(`PRAGMA table_xinfo(${quote(name)})`)
      .all()
      .map((row) => row.name);
  }
  return { schema, tables, columns };
}
const projectionPromises = new Map();
async function localProjection(profile, dispatchFence = false) {
  const key = `${profile}:${dispatchFence}`;
  if (!projectionPromises.has(key))
    projectionPromises.set(
      key,
      (async () => {
        const app = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
        const require = createRequire(path.join(app, "package.json"));
        const { build } = createRequire(
          require.resolve("wrangler/package.json"),
        )("esbuild");
        const directory = mkdtempSync(
            path.join(tmpdir(), "synthetic-plan-c-projection-"),
          ),
          outfile = path.join(directory, "projection.mjs");
        try {
          await build({
            stdin: {
              contents:
                'export {createApplicationBackupProjection} from "./cloud/production-backup-projection.ts";',
              resolveDir: app,
              loader: "ts",
            },
            outfile,
            bundle: true,
            platform: "node",
            format: "esm",
            logLevel: "silent",
          });
          const loadedProjection = await import(pathToFileURL(outfile).href);
          return loadedProjection.createApplicationBackupProjection({
            schemaProfile: profile,
            ...(dispatchFence ? { dispatchFence: true } : {}),
            limits: {
              maxRows: 100000,
              maxBytes: 100000000,
              maxJobs: 10000,
              maxNodes: 100000,
              maxAssetEntries: 10000,
            },
          });
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      })(),
    );
  return projectionPromises.get(key);
}
async function verifyProjectedSnapshot(snapshot, profile = "email-0016-v1") {
  try {
    const projection = await localProjection(
      profile,
      fenceSchema(snapshot.schema),
    );
    const inspected = await projection.inspectRecoveryReferences({
      schema: snapshot.schema,
      tables: tableNames(snapshot.schema).map((name) => ({
        name,
        columns: snapshot.columns[name],
        rows: snapshot.tables[name],
      })),
      foreignKeyViolations: 0,
    });
    const { coverage } = inspected;
    if (
      coverage.schemaProfile !== profile ||
      coverage.grantsProductionAdmission !== false
    )
      return fail("PROJECTION_INCONSISTENT");
    if (coverage.jobs !== 0) return fail("PENDING_OR_UNKNOWN_WORK");
    return inspected;
  } catch (error) {
    if (error instanceof SyntheticPlanCError) throw error;
    return fail("PROJECTION_INCONSISTENT");
  }
}
// This is an in-memory synthetic fixture, not a proof about an R2 binding or a
// production artifact. Copies are frozen by value when the proof is sealed.
export function sealSyntheticPlanCAssets(input) {
  const copied = {},
    stores = ["originals", "clean", "legacy"];
  if (!input || Object.keys(input).sort().join(",") !== "backup,current")
    return fail("INVALID_ASSET_SOURCE");
  let bytes = 0,
    count = 0;
  for (const side of ["backup", "current"]) {
    if (
      !input[side] ||
      Object.keys(input[side]).sort().join(",") !==
        stores.slice().sort().join(",")
    )
      return fail("INVALID_ASSET_SOURCE");
    copied[side] = {};
    for (const store of stores) {
      const source = input[side][store];
      if (
        !(source instanceof Map) ||
        Object.getPrototypeOf(source) !== Map.prototype
      )
        return fail("INVALID_ASSET_SOURCE");
      copied[side][store] = new Map();
      for (const [key, value] of source) {
        if (
          typeof key !== "string" ||
          !key ||
          key.length > 1024 ||
          !(value instanceof Uint8Array)
        )
          return fail("INVALID_ASSET_SOURCE");
        count++;
        bytes += value.byteLength;
        if (count > 10000 || bytes > 100000000) return fail("ASSET_LIMIT");
        copied[side][store].set(key, Uint8Array.from(value));
      }
    }
  }
  const proof = Object.freeze({});
  assetProofs.set(proof, copied);
  return proof;
}
const byteHash = (value) => createHash("sha256").update(value).digest("hex");
function verifyAssets(inspected, source) {
  for (const ref of inspected.objectReferences) {
    const value = source[ref.store]?.get(ref.key);
    if (!value) return fail("ASSET_SOURCE_MISSING");
    if (byteHash(value) !== ref.sha256) return fail("ASSET_HASH_MISMATCH");
  }
  for (const key of inspected.legacyAssetKeys)
    if (!source.legacy.has(key)) return fail("ASSET_SOURCE_MISSING");
}
function mergeAssets(proof, backupInspection, currentInspection) {
  const any = [backupInspection, currentInspection].some(
    (v) => v.objectReferences.length || v.legacyAssetKeys.length,
  );
  if (!proof) {
    if (any) return fail("ASSET_COVERAGE_REQUIRED");
    return null;
  }
  const sealed = assetProofs.get(proof);
  if (!sealed) return fail("ASSET_PROOF_REQUIRED");
  verifyAssets(backupInspection, sealed.backup);
  verifyAssets(currentInspection, sealed.current);
  const output = { originals: new Map(), clean: new Map(), legacy: new Map() };
  for (const side of ["backup", "current"])
    for (const store of ["originals", "clean", "legacy"])
      for (const [key, value] of sealed[side][store]) {
        const previous = output[store].get(key);
        if (previous && byteHash(previous) !== byteHash(value))
          return fail("ASSET_SOURCE_CONFLICT");
        output[store].set(key, Uint8Array.from(value));
      }
  return output;
}
// This proof is deliberately restricted to the current process and synthetic
// in-memory sources. It is not a proof of a production resource's freshness.
export function sealSyntheticPlanCSource(db, kind) {
  if (!["backup", "backup-0015", "current-identity"].includes(kind))
    return fail("INVALID_SOURCE_KIND");
  const profile =
    kind === "backup-0015" ? "task-material-0015-v1" : "email-0016-v1";
  const snapshot = capture(db, profile),
    proof = Object.freeze({});
  const changeSerial = db.prepare("SELECT total_changes() AS n").get().n;
  const schemaVersion = db
    .prepare("PRAGMA schema_version")
    .get().schema_version;
  proofs.set(proof, {
    db,
    kind,
    profile,
    digest: digest(snapshot),
    changeSerial,
    schemaVersion,
  });
  return proof;
}
function readProof(proof, kind) {
  const entry = proofs.get(proof);
  if (!entry || entry.kind !== kind)
    return fail(
      kind.startsWith("backup")
        ? "BACKUP_PROOF_REQUIRED"
        : "IDENTITY_PROOF_REQUIRED",
    );
  let snapshot;
  try {
    snapshot = capture(entry.db, entry.profile);
  } catch (error) {
    if (
      error instanceof SyntheticPlanCError &&
      error.code === "SOURCE_UNAVAILABLE"
    )
      return fail(
        kind.startsWith("backup")
          ? "BACKUP_SOURCE_UNAVAILABLE"
          : "IDENTITY_SOURCE_UNAVAILABLE",
      );
    throw error;
  }
  if (
    digest(snapshot) !== entry.digest ||
    entry.db.prepare("SELECT total_changes() AS n").get().n !==
      entry.changeSerial ||
    entry.db.prepare("PRAGMA schema_version").get().schema_version !==
      entry.schemaVersion
  )
    return fail(
      kind === "current-identity"
        ? "IDENTITY_SOURCE_CHANGED"
        : "BACKUP_SOURCE_CHANGED",
    );
  return snapshot;
}
function verifyOwnerMapping(backup, current) {
  const old = backup.tables.auth_users.map((r) => r.id).sort(),
    live = current.tables.auth_users.map((r) => r.id).sort();
  if (canonical(old) !== canonical(live)) return fail("ACCOUNT_SET_CONFLICT");
  const ids = new Set(live);
  for (const table of Object.keys(backup.tables))
    for (const row of backup.tables[table]) {
      if (["auth_users", "registration_email_invite_events"].includes(table))
        continue;
      for (const key of [
        "user_id",
        "owner_id",
        "account_id",
        "created_by",
        "claimed_by",
      ])
        if (Object.hasOwn(row, key) && row[key] !== null && !ids.has(row[key]))
          return fail("OWNER_MAPPING_CONFLICT");
      if (
        table === "workbench_snapshot" &&
        typeof row.id === "string" &&
        row.id.startsWith("site-tasks:")
      ) {
        let payload;
        try {
          payload = JSON.parse(row.payload);
        } catch {
          return fail("OWNER_MAPPING_CONFLICT");
        }
        if (
          !ids.has(payload.ownerId) ||
          row.id !== `site-tasks:${payload.ownerId}`
        )
          return fail("OWNER_MAPPING_CONFLICT");
      }
    }
  for (const source of [backup, current])
    for (const row of source.tables.workbench_snapshot) {
      const rowId = String(row.id);
      if (
        [
          "site-tasks:",
          "site-task-op:",
          "site-task-material-op:",
          "site-task-material-unlink-op:",
        ].some((prefix) => rowId.startsWith(prefix))
      ) {
        let payload;
        try {
          payload = JSON.parse(row.payload);
        } catch {
          return fail("OWNER_MAPPING_CONFLICT");
        }
        if (!ids.has(payload.ownerId)) return fail("OWNER_MAPPING_CONFLICT");
      }
      const budgetOwner = /^stage2-budget:execution\.([a-f0-9-]{36}|)\./.exec(
        rowId,
      )?.[1];
      if (budgetOwner && !ids.has(budgetOwner))
        return fail("OWNER_MAPPING_CONFLICT");
    }
}
function verifyAppendOnly(backup, current) {
  for (const name of appendOnlyTables) {
    const existing = new Set(current.tables[name].map(canonical));
    if (backup.tables[name].some((row) => !existing.has(canonical(row))))
      return fail("IDENTITY_HISTORY_CONFLICT");
  }
}
// A conservative local rehearsal refuses ambiguous work rather than replaying
// dispatches or silently dropping billing/audit state. Production must use the
// existing complete job projector and guarded resource proof.
function verifyNoPendingWork(snapshot) {
  const t = snapshot.tables;
  const bad = (condition) => {
    if (condition) fail("PENDING_OR_UNKNOWN_WORK");
  };
  const parse = (value) => {
    try {
      return JSON.parse(value);
    } catch {
      return fail("SOURCE_INCONSISTENT");
    }
  };
  for (const row of t.workbench_snapshot) {
    // Permits represent attempts that may still be sent or unresolved. Keep
    // legacy inventory and the fence itself; the projector verifies their ledger binding.
    if (String(row.id).startsWith("model-dispatch-permit:"))
      fail("PENDING_OR_UNKNOWN_WORK");
    if (
      row.id === "automatic-upload-runner:v1" ||
      row.id === "automatic-upload-runner:v1:slot:1"
    )
      fail("PENDING_OR_UNKNOWN_WORK");
    if (row.id === "stage2-budget:scan-batch-slots-v1")
      fail("PENDING_OR_UNKNOWN_WORK");
    if (!String(row.id).startsWith("stage2-budget:")) continue;
    const payload = parse(row.payload);
    if (String(row.id).startsWith("stage2-budget:execution."))
      bad(payload.state !== "complete");
    else
      bad(
        !Array.isArray(payload.reservations) ||
          payload.reservations.some((r) =>
            ["reserved", "unknown"].includes(r.state),
          ),
      );
  }
  for (const row of t.material_intakes) {
    const status = parse(row.payload).status;
    bad(
      !status ||
        ["staged", "validating", "parsing", "reclaim_pending"].includes(
          row.state,
        ) ||
        (status.modelJob &&
          ["queued", "running", "unknown"].includes(status.modelJob.state)),
    );
  }
  for (const row of t.material_intake_artifacts)
    bad(["pending", "cleanup_pending"].includes(row.state));
  for (const row of t.material_intake_operations) bad(row.state !== "complete");
  for (const row of t.material_model_calls) {
    const payload = parse(row.payload);
    bad(row.state !== "complete" || payload.billing === "unknown");
  }
  for (const row of t.private_learning_sessions) {
    const payload = parse(row.payload);
    bad(
      !Object.hasOwn(payload, "job") ||
        (payload.job !== null &&
          ["queued", "running", "validated", "unknown"].includes(
            payload.job.state,
          )),
    );
  }
  for (const row of t.private_learning_model_calls) {
    const payload = parse(row.payload);
    bad(row.state !== "complete" || payload.result?.billing === "unknown");
  }
  for (const row of t.task_operations) bad(row.status !== "confirmed");
  for (const row of t.cloud_reviews)
    bad(row.status !== "graded" || row.imported_at === null);
  for (const row of t.recall_followups) bad(row.status !== "ready");
  for (const row of t.task_checks) bad(row.synced_at === null);
  for (const row of t.cloud_sync)
    bad(!row.finished_at || row.finished_at < row.fired_at);
  for (const row of t.release_maintenance)
    bad(row.receipt_state !== "confirmed");
}
function mixedWorkbench(backup, current) {
  const historic = backup.tables.workbench_snapshot.filter(
    (r) =>
      r.id === "personal" ||
      String(r.id).startsWith("site-tasks:") ||
      String(r.id).startsWith("private-course:"),
  );
  const live = current.tables.workbench_snapshot.filter(
    (r) =>
      r.id !== "personal" &&
      !String(r.id).startsWith("site-tasks:") &&
      !String(r.id).startsWith("private-course:"),
  );
  return [...historic, ...live];
}
export async function rehearseSyntheticPlanC({
  backupProof,
  currentIdentityProof,
  assetProof,
  now = Date.now(),
  beforeCommit,
} = {}) {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    (beforeCommit !== undefined && typeof beforeCommit !== "function")
  )
    return fail("INVALID_INPUT");
  const backupEntry = proofs.get(backupProof),
    identityEntry = proofs.get(currentIdentityProof);
  if (backupEntry && identityEntry && backupEntry.db === identityEntry.db)
    return fail("SOURCE_ALIAS");
  const backupKind =
    backupEntry?.kind === "backup-0015" ? "backup-0015" : "backup";
  const originalBackup = readProof(backupProof, backupKind),
    current = readProof(currentIdentityProof, "current-identity");
  // Validate the original old schema before applying only the fixed migration to
  // an inaccessible in-memory copy. Old identity is never selected for output.
  const originalInspection = await verifyProjectedSnapshot(
    originalBackup,
    backupEntry.profile,
  );
  let backup = originalBackup;
  const has = (image, name) => tableNames(image.schema).includes(name);
  const addUnlinks =
    has(current, "task_manual_material_unlinks") &&
    !has(backup, "task_manual_material_unlinks");
  const addCourses =
    has(current, "private_course_preferences") &&
    !has(backup, "private_course_preferences");
  if (backupKind === "backup-0015" || addUnlinks || addCourses) {
    const isolated = new DatabaseSync(":memory:");
    try {
      isolated.deserialize(backupEntry.db.serialize());
      isolated.exec("PRAGMA foreign_keys=ON");
      if (backupKind === "backup-0015")
        isolated.exec(emailVerificationSchemaPlan().sql);
      if (addUnlinks)
        isolated.exec(
          readFileSync(
            new URL(
              "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      if (addCourses)
        isolated.exec(
          readFileSync(
            new URL(
              "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      backup = capture(isolated);
    } finally {
      isolated.close();
    }
  }
  const backupFenced = fenceSchema(backup.schema),
    currentFenced = fenceSchema(current.schema);
  if (backupFenced && !currentFenced) fail("SCHEMA_MISMATCH");
  verifyOwnerMapping(backup, current);
  verifyAppendOnly(backup, current);
  verifyNoPendingWork(backup);
  verifyNoPendingWork(current);
  const backupInspection =
    backupKind === "backup-0015" || addUnlinks || addCourses
      ? await verifyProjectedSnapshot(backup)
      : originalInspection;
  const currentInspection = await verifyProjectedSnapshot(current);
  const assets = mergeAssets(assetProof, backupInspection, currentInspection);
  const selected = {};
  for (const name of tableNames(backup.schema))
    selected[name] = clearTables.has(name)
      ? []
      : currentTables.has(name)
        ? current.tables[name].map((r) => ({ ...r }))
        : learningTables.has(name)
          ? backup.tables[name].map((r) => ({ ...r }))
          : mixedWorkbench(backup, current);
  const operationId = randomUUID();
  for (const invite of selected.registration_email_invites)
    if (invite.claimed_by === null && invite.revoked_at === null) {
      if (now < invite.created_at) return fail("IDENTITY_SOURCE_INCONSISTENT");
      invite.revoked_at = now;
      invite.revocation_id = operationId;
      selected.registration_email_invite_events.push({
        id: randomUUID(),
        invite_id: invite.id,
        actor_id: null,
        action: "revoked",
        created_at: now,
      });
    }
  const target = new DatabaseSync(":memory:");
  try {
    target.exec("PRAGMA foreign_keys=ON");
    target.exec("BEGIN IMMEDIATE");
    target.exec("PRAGMA defer_foreign_keys=ON");
    for (const type of ["table", "index"])
      for (const entry of backup.schema.filter((s) => s.type === type))
        target.exec(entry.sql);
    for (const name of tableNames(backup.schema)) {
      const columns = target
        .prepare(`PRAGMA table_xinfo(${quote(name)})`)
        .all()
        .filter((c) => c.hidden === 0)
        .map((c) => c.name);
      const statement = target.prepare(
        `INSERT INTO ${quote(name)}(${columns.map(quote).join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
      );
      for (const row of selected[name])
        statement.run(...columns.map((column) => row[column]));
    }
    for (const type of ["view", "trigger"])
      for (const entry of backup.schema.filter(
        (s) => s.type === type && !isFenceTrigger(s),
      ))
        target.exec(entry.sql);
    if (currentFenced)
      for (const entry of current.schema.filter(isFenceTrigger))
        target.exec(entry.sql);
    if (target.prepare("PRAGMA foreign_key_check").all().length)
      return fail("CROSS_GRAPH_CONFLICT");
    const targetInspection = await verifyProjectedSnapshot(capture(target));
    if (assets) verifyAssets(targetInspection, assets);
    else if (
      targetInspection.objectReferences.length ||
      targetInspection.legacyAssetKeys.length
    )
      return fail("ASSET_COVERAGE_REQUIRED");
    if (beforeCommit) beforeCommit();
    readProof(backupProof, backupKind);
    readProof(currentIdentityProof, "current-identity");
    target.exec("COMMIT");
    return {
      target,
      assets,
      receipt: {
        format: "synthetic-plan-c-v1",
        operationId,
        backupDigest: digest(originalBackup),
        normalizedBackupDigest: digest(backup),
        backupSchema: backupEntry.profile,
        migrationDigest:
          backupKind === "backup-0015"
            ? byteHash(Buffer.from(emailVerificationSchemaPlan().sql))
            : null,
        identityDigest: digest(current),
        resultDigest: digest(capture(target)),
        state: "isolated",
        identityFreshness: "synthetic-only",
        dataProjection: "strict-0016",
        assetCoverage: assets ? "synthetic-memory-readback" : "not-verified",
        assetDigest: assets
          ? digest(
              Object.fromEntries(
                Object.entries(assets).map(([store, map]) => [
                  store,
                  [...map]
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([key, value]) => [key, byteHash(value)]),
                ]),
              ),
            )
          : null,
        signedLegacySessions: "not-verified",
        grantsProductionAdmission: false,
      },
    };
  } catch (error) {
    try {
      target.exec("ROLLBACK");
    } catch {}
    target.close();
    if (error instanceof SyntheticPlanCError) throw error;
    return fail("RESTORE_FAILED");
  }
}
