-- Isolated Stage 2 schema. Old learning/auth rows remain untouched.
CREATE TABLE IF NOT EXISTS material_intakes (
 intake_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 state TEXT NOT NULL CHECK(state IN ('staged','validating','parsing','awaiting_confirmation','committed','failed','cancelled','reclaim_pending','reclaimed')),
 revision TEXT NOT NULL,
 attempt INTEGER NOT NULL CHECK(attempt>=0),
 retention_until TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 confirm_gate TEXT,
 CHECK(COALESCE(json_extract(payload,'$.status.intakeId')=intake_id AND json_extract(payload,'$.ownerId')=owner_id AND json_extract(payload,'$.status.state')=state AND json_extract(payload,'$.status.revision')=revision AND json_extract(payload,'$.status.attempt')=attempt AND json_extract(payload,'$.status.retentionUntil')=retention_until,0)),
 UNIQUE(intake_id,owner_id)
);
CREATE INDEX IF NOT EXISTS material_intakes_owner ON material_intakes(owner_id,state);
CREATE INDEX IF NOT EXISTS material_intakes_retention ON material_intakes(state,retention_until);
CREATE TABLE IF NOT EXISTS material_intake_artifacts (
 artifact_id TEXT PRIMARY KEY,
 intake_id TEXT REFERENCES material_intakes(intake_id),
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 private_ref TEXT NOT NULL,
 retention_until TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','temporary','formal','cleanup_pending','reclaimed')),
 formal_ref TEXT,
 CHECK(state!='formal' OR formal_ref IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS material_artifacts_intake ON material_intake_artifacts(intake_id,formal_ref);
CREATE INDEX IF NOT EXISTS material_artifacts_retention ON material_intake_artifacts(state,retention_until);
CREATE TABLE IF NOT EXISTS material_intake_operations (
 actor_id TEXT NOT NULL REFERENCES auth_users(id),
 route TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 state TEXT NOT NULL CHECK(state IN ('pending','complete')),
 receipt TEXT CHECK(receipt IS NULL OR json_valid(receipt)),
 intake_id TEXT,
 FOREIGN KEY(intake_id,actor_id) REFERENCES material_intakes(intake_id,owner_id),
 CHECK(state!='complete' OR receipt IS NOT NULL),
 PRIMARY KEY(actor_id,route,operation_id)
);
CREATE INDEX IF NOT EXISTS material_operations_intake ON material_intake_operations(intake_id);
CREATE TABLE IF NOT EXISTS material_task_links (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 task_id TEXT NOT NULL,
 material_version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 draft_task_id TEXT NOT NULL,
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 PRIMARY KEY(owner_id,task_id,material_version_id)
);
CREATE TABLE IF NOT EXISTS material_model_calls (
 attempt_id TEXT PRIMARY KEY,
 intake_id TEXT NOT NULL REFERENCES material_intakes(intake_id),
 state TEXT NOT NULL CHECK(state IN ('pending','complete','unknown')),
 payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE TABLE IF NOT EXISTS material_contributors (
 version_id TEXT PRIMARY KEY REFERENCES material_versions(version_id),
 account_id TEXT NOT NULL REFERENCES auth_users(id),
 receipt_id TEXT NOT NULL,
 committed_at TEXT NOT NULL,
 display_name TEXT NOT NULL,
 FOREIGN KEY(receipt_id,account_id,version_id) REFERENCES material_upload_receipts(receipt_id,owner_id,version_id)
);
