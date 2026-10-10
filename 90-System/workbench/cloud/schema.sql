CREATE TABLE IF NOT EXISTS workbench_snapshot (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cloud_sessions_owner ON cloud_sessions(owner, updated_at);
CREATE INDEX IF NOT EXISTS cloud_sessions_history ON cloud_sessions(owner, updated_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS login_attempts (id TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_reviews (session_id TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TEXT, graded_at TEXT, imported_at TEXT, model TEXT, result TEXT, error TEXT);
DROP TABLE IF EXISTS routine_fires;
CREATE TABLE IF NOT EXISTS cloud_sync (id TEXT PRIMARY KEY, fired_at TEXT NOT NULL, session_url TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS task_checks (page_id TEXT PRIMARY KEY, task_id TEXT, title TEXT NOT NULL, notion TEXT NOT NULL, checked_at TEXT NOT NULL, synced_at TEXT);

CREATE TABLE IF NOT EXISTS recall_followups (basis_key TEXT PRIMARY KEY, question_id TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, questions TEXT);
