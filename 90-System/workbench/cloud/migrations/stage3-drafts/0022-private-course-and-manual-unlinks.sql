-- Candidate 0022. Guarded migration only; existing data is preserved.
CREATE TABLE IF NOT EXISTS task_manual_material_unlinks (
 owner_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 material_version_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('linked','unlinked')),
 updated_at TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 PRIMARY KEY(owner_id,task_id,material_version_id),
 FOREIGN KEY(owner_id,task_id,material_version_id)
   REFERENCES task_manual_material_links(owner_id,task_id,material_version_id)
);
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
