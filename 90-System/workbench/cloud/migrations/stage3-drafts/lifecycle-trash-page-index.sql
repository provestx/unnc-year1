-- Candidate only. Coordinate migration ID and production execution centrally.
-- Supports bounded owner-scoped trash paging; preserves all lifecycle rows.
CREATE INDEX IF NOT EXISTS material_lifecycle_trash_cursor
  ON material_lifecycle(owner_id, state, withdrawn_at DESC, version_id ASC);
