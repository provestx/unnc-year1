-- Isolated Stage 2 DDL draft. Not registered with migrate-cloud or deployment.
-- No grants, owner mappings, credentials, profiles or real records are inserted.
CREATE TABLE IF NOT EXISTS account_profiles (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
 display_username TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK(length(display_username) BETWEEN 5 AND 15 AND display_username NOT GLOB '*[^A-Za-z0-9_]*')
);
CREATE TABLE IF NOT EXISTS account_grant_state (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
 revision TEXT NOT NULL CHECK(length(revision) BETWEEN 1 AND 50 AND revision NOT GLOB '*[^A-Za-z0-9_-]*')
);
CREATE TABLE IF NOT EXISTS account_capability_grants (
 user_id TEXT NOT NULL REFERENCES auth_users(id),
 capability TEXT NOT NULL CHECK(capability IN ('own:tasks:write','own:uploads:write','own:intake:confirm','business:manage','business:body:read')),
 revision TEXT NOT NULL CHECK(length(revision) BETWEEN 1 AND 50 AND revision NOT GLOB '*[^A-Za-z0-9_-]*'),
 revoked_at TEXT,
 PRIMARY KEY(user_id,capability)
);
CREATE TABLE IF NOT EXISTS platform_owner (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 user_id TEXT NOT NULL UNIQUE REFERENCES auth_users(id),
 revision TEXT NOT NULL CHECK(length(revision) BETWEEN 1 AND 50 AND revision NOT GLOB '*[^A-Za-z0-9_-]*')
);
CREATE TABLE IF NOT EXISTS account_legacy_owner_map (
 legacy_scope TEXT PRIMARY KEY CHECK(legacy_scope IN ('admin','personal')),
 account_id TEXT NOT NULL REFERENCES auth_users(id),
 evidence_ref TEXT NOT NULL,
 revision TEXT NOT NULL,
 writer_source TEXT NOT NULL,
 valid_from TEXT NOT NULL,
 valid_until TEXT NOT NULL CHECK(valid_until>=valid_from)
);
CREATE TABLE IF NOT EXISTS account_admin_audit (
 event_id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('body_read','administrator_assignment','password_reset')),
 phase TEXT NOT NULL CHECK(phase IN ('approved','denied','succeeded','failed')),
 actor_id TEXT REFERENCES auth_users(id),
 grant_revision TEXT,
 target_owner TEXT,
 target_kind TEXT CHECK(target_kind IS NULL OR target_kind IN ('task_body','material_original','material_clean_page','practice_body','account')),
 target_id TEXT,
 target_revision TEXT,
 page INTEGER CHECK(page IS NULL OR page BETWEEN 1 AND 2000),
 purpose TEXT CHECK(purpose IS NULL OR purpose IN ('support','moderation','integrity_review')),
 reason TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS account_admin_audit_request ON account_admin_audit(request_id,created_at,event_id);
CREATE TABLE IF NOT EXISTS account_access_operations (
 actor_id TEXT NOT NULL REFERENCES auth_users(id),
 route TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 created_at TEXT NOT NULL,
 PRIMARY KEY(actor_id,route,operation_id)
);
