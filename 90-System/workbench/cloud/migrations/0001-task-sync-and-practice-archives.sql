CREATE TABLE IF NOT EXISTS task_cache (page_id TEXT PRIMARY KEY, version TEXT NOT NULL, observed_at TEXT NOT NULL, content_hash TEXT NOT NULL, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS task_operations (op_id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, kind TEXT NOT NULL, base_version TEXT, base TEXT NOT NULL, patch TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, next_attempt_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, conflict TEXT, result_page_id TEXT);
CREATE INDEX IF NOT EXISTS task_operations_queue ON task_operations(status,next_attempt_at,created_at);
CREATE INDEX IF NOT EXISTS task_operations_entity ON task_operations(entity_id,created_at);
CREATE TABLE IF NOT EXISTS task_sync_state (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS practice_archives (session_id TEXT PRIMARY KEY, archived_at TEXT NOT NULL, restored_at TEXT, version TEXT NOT NULL, op_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS study_writer_lease (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS task_operations_active ON task_operations(entity_id) WHERE status!='confirmed';

CREATE TABLE IF NOT EXISTS task_versions (page_id TEXT NOT NULL, version TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(page_id,version));
