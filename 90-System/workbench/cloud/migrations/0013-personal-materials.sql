-- Local forward migration proposal. Production application requires separate authorization.
-- Preserve every legacy ID and immutable payload; hashes remain integrity metadata.
PRAGMA defer_foreign_keys=ON;
CREATE TABLE material_versions_snapshot AS SELECT * FROM material_versions;
CREATE TABLE material_versions_personal (
 version_id TEXT PRIMARY KEY,
 material_id TEXT NOT NULL,
 course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
 server_hash TEXT NOT NULL CHECK(length(server_hash)=64 AND server_hash NOT GLOB '*[^a-f0-9]*'),
 revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 CHECK(COALESCE(json_extract(payload,'$.version.materialVersionId')=version_id AND json_extract(payload,'$.version.materialId')=material_id AND json_extract(payload,'$.version.courseId')=course_id AND json_extract(payload,'$.version.serverSha256')=server_hash AND json_extract(payload,'$.version.revision')=revision,0))
);
DROP TABLE material_versions;
ALTER TABLE material_versions_personal RENAME TO material_versions;
INSERT INTO material_versions SELECT * FROM material_versions_snapshot;
DROP TABLE material_versions_snapshot;
CREATE TABLE material_personal_schema (version INTEGER PRIMARY KEY CHECK(version=1));
INSERT INTO material_personal_schema VALUES(1);
CREATE TABLE material_display_names (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 200 AND display_name=trim(display_name)),
 revision TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(owner_id,version_id)
);
CREATE TABLE material_name_operations (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 operation_id TEXT NOT NULL,
 request_hash TEXT NOT NULL,
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 PRIMARY KEY(owner_id,operation_id)
);
