-- Isolated Stage 2 DDL draft. Confirmation transactions are implemented later.
CREATE TABLE IF NOT EXISTS material_intakes (
 intake_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 state TEXT NOT NULL CHECK(state IN ('staged','validating','parsing','awaiting_confirmation','committed','failed','cancelled','reclaim_pending','reclaimed')),
 revision TEXT NOT NULL,
 attempt INTEGER NOT NULL CHECK(attempt>=0),
 retention_until TEXT NOT NULL,
 draft_revision TEXT,
 validated_draft TEXT CHECK(validated_draft IS NULL OR json_valid(validated_draft)),
 failure_code TEXT,
 retryable INTEGER NOT NULL DEFAULT 0 CHECK(retryable IN (0,1)),
 UNIQUE(intake_id,owner_id)
);
CREATE TABLE IF NOT EXISTS material_intake_artifacts (
 artifact_id TEXT PRIMARY KEY,
 intake_id TEXT NOT NULL REFERENCES material_intakes(intake_id),
 private_storage_key TEXT NOT NULL,
 formal_reference_id TEXT,
 reclaimed_at TEXT
);
CREATE TABLE IF NOT EXISTS material_intake_operations (
 actor_id TEXT NOT NULL REFERENCES auth_users(id),
 route TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 intake_id TEXT NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 FOREIGN KEY(intake_id,actor_id) REFERENCES material_intakes(intake_id,owner_id),
 PRIMARY KEY(actor_id,route,operation_id)
);
CREATE TABLE IF NOT EXISTS material_task_links (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 task_id TEXT NOT NULL,
 material_version_id TEXT NOT NULL REFERENCES material_versions(material_version_id),
 draft_task_id TEXT NOT NULL,
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
 PRIMARY KEY(owner_id,task_id,material_version_id)
);
CREATE TABLE IF NOT EXISTS material_clean_pages (
 material_version_id TEXT NOT NULL REFERENCES material_versions(material_version_id),
 manifest_revision TEXT NOT NULL,
 sanitizer_version TEXT NOT NULL,
 page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 2000),
 state TEXT NOT NULL CHECK(state IN ('pending','verified','blocked','failed')),
 clean_ref TEXT,
 reason TEXT,
 CHECK((state='verified' AND clean_ref IS NOT NULL AND length(clean_ref)>0 AND reason IS NULL) OR (state!='verified' AND clean_ref IS NULL AND reason IS NOT NULL)),
 PRIMARY KEY(material_version_id,manifest_revision,page)
);
CREATE TABLE IF NOT EXISTS material_contributors (
 material_version_id TEXT PRIMARY KEY REFERENCES material_versions(material_version_id),
 account_id TEXT NOT NULL REFERENCES auth_users(id),
 receipt_id TEXT NOT NULL,
 committed_at TEXT NOT NULL,
 FOREIGN KEY(receipt_id,account_id,material_version_id) REFERENCES material_upload_receipts(receipt_id,owner_id,material_version_id)
);
