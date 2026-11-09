-- Additive index only. No row rewrites. Safe to apply while serving traffic.
-- Rollback: DROP INDEX IF EXISTS private_learning_ops_owner_route_rowid;
-- Do not apply 0015. Production apply is a separate authorized migration.
-- Application code must not require this index to be present.
CREATE INDEX IF NOT EXISTS private_learning_ops_owner_route_rowid
  ON private_learning_operations (owner_id, route, rowid DESC);
