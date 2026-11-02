-- Candidate 0021 only: production execution requires the existing controlled
-- migration path, journal and schema verification. No user rows are changed.
CREATE INDEX IF NOT EXISTS private_learning_ops_owner_session_route
  ON private_learning_operations (owner_id, session_id, route);
CREATE INDEX IF NOT EXISTS material_lifecycle_trash_cursor
  ON material_lifecycle(owner_id, state, withdrawn_at DESC, version_id ASC);
