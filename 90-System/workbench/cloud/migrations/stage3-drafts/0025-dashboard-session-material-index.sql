-- Additive expression index for course-mastery dashboard aggregation.
-- Not registered in production apply paths. Do not apply without owner approval.
-- Rollback: DROP INDEX IF EXISTS private_learning_sessions_owner_material;
-- Application code must not require this index to be present.
-- Do not apply 0015/0021/0022 as part of this candidate.
CREATE INDEX IF NOT EXISTS private_learning_sessions_owner_material
  ON private_learning_sessions (
    owner_id,
    json_extract(payload, '$.source.selection.materialVersionId')
  );
