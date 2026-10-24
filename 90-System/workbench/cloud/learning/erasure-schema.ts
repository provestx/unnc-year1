// Reviewed installation proposal only. Not in the migration registry and never
// installed by an HTTP request. Provisioning/access grants need separate approval.
export const operationUpdateGuard = `CREATE TRIGGER private_learning_operations_immutable_update
BEFORE UPDATE ON private_learning_operations
BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END`;

export const learningErasureSetup: readonly string[] = [
  `CREATE TABLE private_learning_erasure_access (
    owner_id TEXT PRIMARY KEY NOT NULL REFERENCES auth_users(id),
    revision TEXT NOT NULL CHECK(length(revision)=36),
    expires_ms INTEGER NOT NULL CHECK(expires_ms>0)
  )`,
  `CREATE TABLE private_learning_erasure_plans (
    plan_id TEXT PRIMARY KEY NOT NULL CHECK(length(plan_id)=36),
    owner_id TEXT NOT NULL REFERENCES auth_users(id),
    plan_hash TEXT NOT NULL CHECK(length(plan_hash)=64),
    manifest TEXT NOT NULL CHECK(json_valid(manifest)),
    receipt TEXT CHECK(receipt IS NULL OR json_valid(receipt)),
    CHECK(json_extract(manifest,'$.planId') IS plan_id),
    CHECK(json_extract(manifest,'$.ownerId') IS owner_id)
  )`,
  `CREATE TRIGGER private_learning_erasure_plans_no_delete BEFORE DELETE ON private_learning_erasure_plans
    WHEN OLD.receipt IS NOT NULL BEGIN SELECT RAISE(ABORT,'erasure-audit-is-immutable'); END`,
  `CREATE TRIGGER private_learning_erasure_plans_no_replace BEFORE INSERT ON private_learning_erasure_plans
    WHEN NEW.receipt IS NOT NULL OR EXISTS(SELECT 1 FROM private_learning_erasure_plans WHERE plan_id=NEW.plan_id)
    BEGIN SELECT RAISE(ABORT,'erasure-audit-is-immutable'); END`,
  `CREATE TRIGGER private_learning_erasure_plans_complete BEFORE UPDATE ON private_learning_erasure_plans
    WHEN COALESCE(OLD.receipt IS NULL AND NEW.receipt IS NOT NULL
      AND NEW.plan_id IS OLD.plan_id AND NEW.owner_id IS OLD.owner_id
      AND NEW.plan_hash IS OLD.plan_hash AND NEW.manifest IS OLD.manifest
      AND json_extract(NEW.receipt,'$.status')='erased'
      AND json_extract(NEW.receipt,'$.planId') IS OLD.plan_id
      AND json_extract(NEW.receipt,'$.ownerId') IS OLD.owner_id
      AND json_extract(NEW.receipt,'$.planHash') IS OLD.plan_hash,0)<>1
    BEGIN SELECT RAISE(ABORT,'erasure-audit-is-immutable'); END`,
  // Survive application rollback, including INSERT OR REPLACE with recursive
  // triggers off. These supplement, and never replace, PR179's frozen guards.
  `CREATE TRIGGER learning_erasure_session_update BEFORE UPDATE ON private_learning_sessions
    WHEN json_extract(OLD.payload,'$.erased')=1
      OR EXISTS(SELECT 1 FROM private_learning_sessions WHERE session_id=NEW.session_id AND json_extract(payload,'$.erased')=1)
    BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  `CREATE TRIGGER learning_erasure_session_delete BEFORE DELETE ON private_learning_sessions
    WHEN json_extract(OLD.payload,'$.erased')=1 BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  `CREATE TRIGGER learning_erasure_session_replace BEFORE INSERT ON private_learning_sessions
    WHEN EXISTS(SELECT 1 FROM private_learning_sessions WHERE session_id=NEW.session_id AND json_extract(payload,'$.erased')=1)
    BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  ...["operations", "mastery"].flatMap((name) =>
    (name === "operations" ? ["INSERT"] : ["INSERT", "UPDATE"]).map(
      (
        event,
      ) => `CREATE TRIGGER learning_erasure_${name}_${event.toLowerCase()} BEFORE ${event} ON private_learning_${name}
      WHEN EXISTS(SELECT 1 FROM private_learning_sessions WHERE session_id=NEW.session_id AND json_extract(payload,'$.erased')=1)
      BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
    ),
  ),
  `CREATE TRIGGER learning_erasure_model_calls_insert BEFORE INSERT ON private_learning_model_calls
    WHEN EXISTS(SELECT 1 FROM private_learning_sessions WHERE session_id=NEW.session_id AND json_extract(payload,'$.erased')=1)
      OR EXISTS(SELECT 1 FROM private_learning_model_calls old JOIN private_learning_sessions s ON s.session_id=old.session_id
        WHERE old.attempt_id=NEW.attempt_id AND json_extract(s.payload,'$.erased')=1)
    BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  // Existing billing may still be reconciled, especially historical fixed
  // erasures with unknown costs. Forbid reparenting; do not freeze settlement.
  `CREATE TRIGGER learning_erasure_model_calls_update BEFORE UPDATE OF attempt_id,owner_id,session_id ON private_learning_model_calls
    WHEN (NEW.attempt_id IS NOT OLD.attempt_id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.session_id IS NOT OLD.session_id)
      AND (EXISTS(SELECT 1 FROM private_learning_sessions WHERE session_id IN (OLD.session_id,NEW.session_id) AND json_extract(payload,'$.erased')=1)
        OR EXISTS(SELECT 1 FROM private_learning_model_calls old JOIN private_learning_sessions s ON s.session_id=old.session_id
          WHERE old.attempt_id=NEW.attempt_id AND json_extract(s.payload,'$.erased')=1))
    BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
];

export const normalizeErasureSql = (sql: string) =>
  sql
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),=])\s*/g, "$1")
    .replace(/;\s*$/, "")
    .trim();

export const learningOperationGuards = [
  operationUpdateGuard,
  `CREATE TRIGGER private_learning_operations_immutable_delete BEFORE DELETE ON private_learning_operations BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END`,
  `CREATE TRIGGER private_learning_operations_immutable_replace BEFORE INSERT ON private_learning_operations
    WHEN EXISTS ( SELECT 1 FROM private_learning_operations WHERE owner_id = NEW.owner_id AND (
      (route = NEW.route AND operation_id = NEW.operation_id) OR (session_id = NEW.session_id AND revision = NEW.revision) ) )
    BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END`,
];
export const learningErasureRequiredSchema = [
  ...learningErasureSetup,
  ...learningOperationGuards,
];
