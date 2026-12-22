-- Additive index only. No row rewrites. Safe to apply while serving traffic.
-- Rollback: DROP INDEX IF EXISTS material_artifacts_owner_ref_state;
-- Do not apply 0015. Production apply is a separate authorized migration.
-- Application code must not require this index to be present.
CREATE INDEX IF NOT EXISTS material_artifacts_owner_ref_state
  ON material_intake_artifacts (owner_id, private_ref, state);
