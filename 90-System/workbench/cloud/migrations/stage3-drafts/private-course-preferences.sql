-- Candidate only: apply through the coordinated migration workflow, never at runtime.
-- Creation receipts and course_catalog remain immutable.
CREATE TABLE IF NOT EXISTS private_course_preferences (
  owner_id TEXT NOT NULL,
  course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
  revision TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  CHECK (COALESCE(json_extract(payload,'$.course.courseId')=course_id,0)),
  CHECK (COALESCE(json_extract(payload,'$.revision')=revision,0)),
  CHECK (COALESCE(json_type(payload,'$.hidden') IN ('true','false'),0)),
  PRIMARY KEY(owner_id, course_id)
);
CREATE TABLE IF NOT EXISTS private_course_preference_receipts (
  owner_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
  request_hash TEXT NOT NULL,
  result_payload TEXT NOT NULL CHECK (json_valid(result_payload)),
  PRIMARY KEY(owner_id, operation_id)
);
