-- UNREGISTERED DEVELOPMENT PROPOSAL. No production apply command.
-- Stable legacy identity has no fabricated auth_users UUID.
CREATE TABLE platform_legacy_owner (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 subject TEXT NOT NULL CHECK(subject='legacy:admin'),
 revision TEXT NOT NULL CHECK(length(revision) BETWEEN 1 AND 50 AND revision NOT GLOB '*[^A-Za-z0-9_-]*'),
 alias_enabled INTEGER NOT NULL CHECK(alias_enabled=1),
 former_account_id TEXT NOT NULL REFERENCES auth_users(id),
 destiny_account_id TEXT NOT NULL REFERENCES auth_users(id),
 evidence_ref TEXT NOT NULL,
 CHECK(former_account_id<>destiny_account_id)
);
CREATE TRIGGER legacy_owner_insert BEFORE INSERT ON platform_legacy_owner
WHEN EXISTS(SELECT 1 FROM platform_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END;
CREATE TRIGGER legacy_owner_update BEFORE UPDATE ON platform_legacy_owner
WHEN EXISTS(SELECT 1 FROM platform_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END;
CREATE TRIGGER native_owner_insert BEFORE INSERT ON platform_owner
WHEN EXISTS(SELECT 1 FROM platform_legacy_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END;
CREATE TRIGGER native_owner_update BEFORE UPDATE ON platform_owner
WHEN EXISTS(SELECT 1 FROM platform_legacy_owner) BEGIN SELECT RAISE(ABORT,'owner conflict'); END;
CREATE TABLE legacy_owner_sessions (
 token_hash TEXT PRIMARY KEY REFERENCES auth_sessions(token_hash) ON DELETE CASCADE,
 binding_revision TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TABLE legacy_owner_operations (
 actor_subject TEXT NOT NULL CHECK(actor_subject='legacy:admin'),
 route TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 binding_revision TEXT NOT NULL,
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 created_at TEXT NOT NULL,
 PRIMARY KEY(actor_subject,route,operation_id)
);
CREATE UNIQUE INDEX legacy_owner_activation_revision ON legacy_owner_operations(binding_revision) WHERE route='owner_activation';
CREATE TABLE legacy_owner_audit (
 event_id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('owner_activation','administrator_assignment','body_read','password_reset')),
 phase TEXT NOT NULL CHECK(phase IN ('approved','denied','succeeded','failed')),
 actor_subject TEXT NOT NULL CHECK(actor_subject='legacy:admin'),
 binding_revision TEXT NOT NULL,
 target_owner TEXT,
 target_kind TEXT,
 target_id TEXT,
 target_revision TEXT,
 page INTEGER,
 purpose TEXT,
 reason TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX legacy_owner_audit_request ON legacy_owner_audit(request_id,created_at,event_id);
CREATE TABLE account_lifecycle (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
 state TEXT NOT NULL CHECK(state IN ('active','deactivated')),
 revision TEXT NOT NULL CHECK(length(revision)=36),
 updated_at TEXT NOT NULL
);

-- Formal material tombstones and captured-receipt recovery.
CREATE TABLE IF NOT EXISTS material_lifecycle (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 revision TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('active','withdrawn')),
 withdrawn_at TEXT,
 retention_until TEXT,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(owner_id,version_id),
 CHECK((state='withdrawn' AND withdrawn_at IS NOT NULL AND retention_until IS NOT NULL) OR (state='active' AND withdrawn_at IS NULL AND retention_until IS NULL)),
 CHECK(COALESCE(json_extract(payload,'$.ownerId')=owner_id AND json_extract(payload,'$.materialVersionId')=version_id AND json_extract(payload,'$.revision')=revision AND json_extract(payload,'$.state')=state AND json_extract(payload,'$.withdrawnAt') IS withdrawn_at AND json_extract(payload,'$.retentionUntil') IS retention_until,0))
);
CREATE INDEX IF NOT EXISTS material_lifecycle_owner_state ON material_lifecycle(owner_id,state,retention_until);
CREATE TABLE IF NOT EXISTS material_lifecycle_operations (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 operation_id TEXT NOT NULL,
 route TEXT NOT NULL CHECK(route IN ('withdraw','restore')),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 revision TEXT NOT NULL,
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 evidence TEXT NOT NULL CHECK(json_valid(evidence)),
 PRIMARY KEY(owner_id,operation_id),
 CHECK(COALESCE(json_extract(receipt,'$.operationId')=operation_id AND json_extract(receipt,'$.requestHash')=request_hash AND json_extract(receipt,'$.action')=route AND json_extract(receipt,'$.material.materialVersionId')=version_id AND json_extract(receipt,'$.material.revision')=revision,0)),
 CHECK(COALESCE(json_extract(evidence,'$.ownerId')=owner_id AND json_extract(evidence,'$.materialVersionId')=version_id AND json_extract(evidence,'$.revision')=revision,0))
);
CREATE INDEX IF NOT EXISTS material_lifecycle_operations_version ON material_lifecycle_operations(owner_id,version_id);
CREATE INDEX IF NOT EXISTS material_receipts_version_scope ON material_upload_receipts(version_id,owner_id,committed_at,revoked_at);

CREATE TRIGGER legacy_owner_operations_immutable_update BEFORE UPDATE ON legacy_owner_operations
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;

CREATE TRIGGER legacy_owner_operations_immutable_delete BEFORE DELETE ON legacy_owner_operations
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;

CREATE TRIGGER legacy_owner_operations_immutable_replace BEFORE INSERT ON legacy_owner_operations
WHEN EXISTS(SELECT 1 FROM legacy_owner_operations WHERE actor_subject=NEW.actor_subject AND route=NEW.route AND operation_id=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;

CREATE TRIGGER legacy_owner_audit_immutable_update BEFORE UPDATE ON legacy_owner_audit
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;

CREATE TRIGGER legacy_owner_audit_immutable_delete BEFORE DELETE ON legacy_owner_audit
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;

CREATE TRIGGER legacy_owner_audit_immutable_replace BEFORE INSERT ON legacy_owner_audit
WHEN EXISTS(SELECT 1 FROM legacy_owner_audit WHERE event_id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'legacy-owner-history-is-immutable'); END;
