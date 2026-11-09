-- Additive indexes only. No row rewrites. Safe to apply while serving traffic.
-- Rollback: DROP INDEX IF EXISTS private_learning_ops_owner_session_route;
--           DROP INDEX IF EXISTS material_lifecycle_trash_cursor;
-- Do not apply 0015. Production apply is a separate authorized migration.
CREATE INDEX IF NOT EXISTS private_learning_ops_owner_session_route
  ON private_learning_operations (owner_id, session_id, route);
CREATE INDEX IF NOT EXISTS material_lifecycle_trash_cursor
  ON material_lifecycle(owner_id, state, withdrawn_at DESC, version_id ASC);
