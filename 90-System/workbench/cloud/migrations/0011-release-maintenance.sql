-- UNREGISTERED isolated development proposal. No production apply command.
-- No credential, identity or authority is created by this schema.
CREATE TABLE release_maintenance (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 state TEXT NOT NULL CHECK(state IN ('open','closed')),
 revision TEXT NOT NULL CHECK(length(revision)=36),
 manifest_hash TEXT CHECK(manifest_hash IS NULL OR (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^a-f0-9]*')),
 deployment_revision TEXT NOT NULL CHECK(length(deployment_revision) BETWEEN 1 AND 50 AND deployment_revision NOT GLOB '*[^A-Za-z0-9_-]*'),
 receipt_state TEXT NOT NULL CHECK(receipt_state IN ('confirmed','unknown')),
 operation_id TEXT NOT NULL CHECK(length(operation_id)=36),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 receipt TEXT NOT NULL CHECK(json_valid(receipt))
);
CREATE TABLE release_maintenance_operations (
 operation_id TEXT PRIMARY KEY CHECK(length(operation_id)=36),
 action TEXT NOT NULL CHECK(action IN ('initialize','close','open')),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 expected_revision TEXT CHECK(expected_revision IS NULL OR length(expected_revision)=36),
 new_revision TEXT NOT NULL UNIQUE CHECK(length(new_revision)=36),
 manifest_hash TEXT CHECK(manifest_hash IS NULL OR (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^a-f0-9]*')),
 deployment_revision TEXT NOT NULL,
 receipt TEXT NOT NULL CHECK(json_valid(receipt)),
 created_at TEXT NOT NULL
);
CREATE TABLE release_backup_evidence (
 evidence_id TEXT PRIMARY KEY CHECK(length(evidence_id)=36),
 manifest_hash TEXT NOT NULL CHECK(length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^a-f0-9]*'),
 backup_digest TEXT NOT NULL CHECK(length(backup_digest)=64 AND backup_digest NOT GLOB '*[^a-f0-9]*'),
 schema_hash TEXT NOT NULL CHECK(length(schema_hash)=64),
 metadata_hash TEXT NOT NULL CHECK(length(metadata_hash)=64),
 coverage_hash TEXT NOT NULL CHECK(length(coverage_hash)=64),
 rehearsal_hash TEXT NOT NULL CHECK(length(rehearsal_hash)=64),
 provider_id TEXT NOT NULL,
 source_ref TEXT NOT NULL,
 scope TEXT NOT NULL CHECK(scope IN ('synthetic_full','safe_metadata')),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 created_at TEXT NOT NULL
);

CREATE TRIGGER release_operations_immutable_update BEFORE UPDATE ON release_maintenance_operations
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;
CREATE TRIGGER release_operations_immutable_delete BEFORE DELETE ON release_maintenance_operations
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;
CREATE TRIGGER release_operations_immutable_replace BEFORE INSERT ON release_maintenance_operations
WHEN EXISTS(SELECT 1 FROM release_maintenance_operations WHERE operation_id=NEW.operation_id)
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;

CREATE TRIGGER release_backups_immutable_update BEFORE UPDATE ON release_backup_evidence
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;
CREATE TRIGGER release_backups_immutable_delete BEFORE DELETE ON release_backup_evidence
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;
CREATE TRIGGER release_backups_immutable_replace BEFORE INSERT ON release_backup_evidence
WHEN EXISTS(SELECT 1 FROM release_backup_evidence WHERE evidence_id=NEW.evidence_id)
BEGIN SELECT RAISE(ABORT,'release-evidence-is-immutable'); END;

CREATE UNIQUE INDEX owner_rollback_revoke_once ON legacy_owner_operations(binding_revision)
 WHERE route='owner_rollback_revoke';
CREATE UNIQUE INDEX owner_rollback_restore_once ON legacy_owner_operations(binding_revision)
 WHERE route='owner_rollback';
CREATE TRIGGER retired_owner_enrollment_insert BEFORE INSERT ON legacy_owner_sessions
WHEN EXISTS(SELECT 1 FROM legacy_owner_operations WHERE route='owner_rollback_revoke' AND binding_revision=NEW.binding_revision)
BEGIN SELECT RAISE(ABORT,'legacy-owner-binding-is-retired'); END;
CREATE TRIGGER retired_owner_enrollment_update BEFORE UPDATE ON legacy_owner_sessions
WHEN EXISTS(SELECT 1 FROM legacy_owner_operations WHERE route='owner_rollback_revoke' AND binding_revision=NEW.binding_revision)
BEGIN SELECT RAISE(ABORT,'legacy-owner-binding-is-retired'); END;
CREATE TRIGGER release_open_retired_binding BEFORE UPDATE OF state ON release_maintenance
WHEN NEW.state='open' AND EXISTS(
 SELECT 1 FROM platform_legacy_owner p JOIN legacy_owner_operations r
 ON r.binding_revision=p.revision AND r.route='owner_rollback_revoke'
)
BEGIN SELECT RAISE(ABORT,'owner-rollback-remains-closed'); END;
