-- Isolated, additive Stage 2 schema; never registered/applied to production.
-- Payload is the typed DTO authority; indexed identity columns must match it.
CREATE TABLE IF NOT EXISTS course_catalog (
 course_id TEXT PRIMARY KEY,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 CHECK(COALESCE(json_extract(payload,'$.courseId')=course_id,0)),
 CHECK(COALESCE(length(json_extract(payload,'$.academicYear'))=9 AND json_extract(payload,'$.academicYear') GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]' AND CAST(substr(json_extract(payload,'$.academicYear'),6,4) AS INTEGER)=CAST(substr(json_extract(payload,'$.academicYear'),1,4) AS INTEGER)+1,0))
);
CREATE TABLE IF NOT EXISTS course_aliases (
 source TEXT NOT NULL CHECK(source IN ('legacy','display')),
 alias TEXT NOT NULL,
 academic_year TEXT NOT NULL,
 term TEXT NOT NULL,
 course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
 PRIMARY KEY(source,alias,academic_year,term)
);
CREATE TABLE IF NOT EXISTS material_versions (
 version_id TEXT PRIMARY KEY,
 material_id TEXT NOT NULL,
 course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
 server_hash TEXT NOT NULL CHECK(length(server_hash)=64 AND server_hash NOT GLOB '*[^a-f0-9]*'),
 revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 CHECK(COALESCE(json_extract(payload,'$.version.materialVersionId')=version_id AND json_extract(payload,'$.version.materialId')=material_id AND json_extract(payload,'$.version.courseId')=course_id AND json_extract(payload,'$.version.serverSha256')=server_hash AND json_extract(payload,'$.version.revision')=revision,0)),
 UNIQUE(course_id,server_hash)
);
CREATE TABLE IF NOT EXISTS material_originals (
 original_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 intake_id TEXT NOT NULL,
 revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 CHECK(COALESCE(json_extract(payload,'$.original.originalId')=original_id AND json_extract(payload,'$.original.ownerId')=owner_id AND json_extract(payload,'$.intakeId')=intake_id AND json_extract(payload,'$.revision')=revision,0)),
 UNIQUE(original_id,owner_id,intake_id)
);
CREATE TABLE IF NOT EXISTS material_upload_receipts (
 receipt_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 intake_id TEXT NOT NULL,
 original_id TEXT NOT NULL,
 version_id TEXT REFERENCES material_versions(version_id),
 committed_at TEXT,
 revoked_at TEXT,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 FOREIGN KEY(original_id,owner_id,intake_id) REFERENCES material_originals(original_id,owner_id,intake_id),
 CHECK((version_id IS NULL AND committed_at IS NULL) OR (version_id IS NOT NULL AND committed_at IS NOT NULL)),
 CHECK(COALESCE(json_extract(payload,'$.receiptId')=receipt_id AND json_extract(payload,'$.accountId')=owner_id AND json_extract(payload,'$.intakeId')=intake_id AND json_extract(payload,'$.originalId')=original_id AND json_extract(payload,'$.materialVersionId') IS version_id AND json_extract(payload,'$.committedAt') IS committed_at AND json_extract(payload,'$.revokedAt') IS revoked_at,0)),
 UNIQUE(receipt_id,owner_id,version_id)
);
CREATE INDEX IF NOT EXISTS material_upload_eligibility ON material_upload_receipts(owner_id,version_id,committed_at,revoked_at);
CREATE INDEX IF NOT EXISTS material_upload_original ON material_upload_receipts(original_id);
CREATE TABLE IF NOT EXISTS material_legacy_ids (
 source TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 legacy_id TEXT NOT NULL,
 target_kind TEXT NOT NULL CHECK(target_kind IN ('course','version','original','initial_question')),
 target_id TEXT NOT NULL,
 evidence_ref TEXT NOT NULL,
 PRIMARY KEY(source,owner_id,legacy_id)
);
CREATE TABLE IF NOT EXISTS material_initial_questions (
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(version_id,revision)
);
