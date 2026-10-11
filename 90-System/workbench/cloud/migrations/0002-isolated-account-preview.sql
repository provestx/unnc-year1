-- PREVIEW ONLY: apply to an isolated local D1, never to the personal database.
-- Legacy admin tables remain unchanged; no real records are copied into users.
CREATE TABLE IF NOT EXISTS auth_users (
 id TEXT PRIMARY KEY,
 username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'user' CHECK(role='user'),
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
 token_hash TEXT PRIMARY KEY,
 user_id TEXT REFERENCES auth_users(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('user','admin','preview')),
 created_at INTEGER NOT NULL,
 last_seen_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 CHECK((role='user' AND user_id IS NOT NULL) OR (role!='user' AND user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id,expires_at);
CREATE TABLE IF NOT EXISTS auth_rate_limits (id TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auth_form_tokens (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auth_revoked_legacy (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS user_workbench_snapshots (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
 payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE TABLE IF NOT EXISTS user_files (
 user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 path TEXT NOT NULL,
 content_base64 TEXT NOT NULL,
 content_type TEXT NOT NULL,
 PRIMARY KEY(user_id,path)
);
