-- Isolated Stage 2 DDL draft. Additive only, no legacy content backfill.
CREATE TABLE IF NOT EXISTS course_catalog (
 course_id TEXT PRIMARY KEY,
 academic_year TEXT NOT NULL CHECK(length(academic_year)=9 AND academic_year GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]' AND CAST(substr(academic_year,6,4) AS INTEGER)=CAST(substr(academic_year,1,4) AS INTEGER)+1),
 term TEXT NOT NULL CHECK(term IN ('semester_1','semester_2','summer','other')),
 name TEXT NOT NULL,
 code TEXT NOT NULL,
 revision TEXT NOT NULL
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
 material_version_id TEXT PRIMARY KEY,
 material_id TEXT NOT NULL,
 course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
 server_sha256 TEXT NOT NULL CHECK(length(server_sha256)=64 AND server_sha256 NOT GLOB '*[^a-f0-9]*'),
 canonical_sha256 TEXT CHECK(canonical_sha256 IS NULL OR (length(canonical_sha256)=64 AND canonical_sha256 NOT GLOB '*[^a-f0-9]*')),
 byte_length INTEGER NOT NULL CHECK(byte_length>0 AND byte_length<=20971520),
 media_type TEXT NOT NULL CHECK(media_type='application/pdf'),
 page_count INTEGER NOT NULL CHECK(page_count BETWEEN 1 AND 2000),
 revision TEXT NOT NULL,
 UNIQUE(course_id,server_sha256)
);
CREATE TABLE IF NOT EXISTS material_originals (
 original_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 server_sha256 TEXT NOT NULL CHECK(length(server_sha256)=64 AND server_sha256 NOT GLOB '*[^a-f0-9]*'),
 private_storage_key TEXT NOT NULL,
 UNIQUE(original_id,owner_id,server_sha256)
);
-- intake_id is checked by the application gate; avoid a cyclic creation FK.
CREATE TABLE IF NOT EXISTS material_upload_receipts (
 receipt_id TEXT PRIMARY KEY,
 intake_id TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 original_id TEXT NOT NULL,
 server_sha256 TEXT NOT NULL,
 byte_length INTEGER NOT NULL CHECK(byte_length>0 AND byte_length<=20971520),
 verified_at TEXT NOT NULL,
 material_version_id TEXT REFERENCES material_versions(material_version_id),
 committed_at TEXT,
 revoked_at TEXT,
 FOREIGN KEY(original_id,owner_id,server_sha256) REFERENCES material_originals(original_id,owner_id,server_sha256),
 CHECK((material_version_id IS NULL AND committed_at IS NULL) OR (material_version_id IS NOT NULL AND committed_at IS NOT NULL)),
 UNIQUE(receipt_id,owner_id,material_version_id)
);
CREATE INDEX IF NOT EXISTS material_upload_eligibility ON material_upload_receipts(owner_id,material_version_id,committed_at,revoked_at);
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
 set_id TEXT PRIMARY KEY,
 material_version_id TEXT NOT NULL REFERENCES material_versions(material_version_id),
 revision TEXT NOT NULL,
 provenance TEXT NOT NULL CHECK(provenance IN ('existing_verified','generated_verified')),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 UNIQUE(material_version_id,revision)
);
