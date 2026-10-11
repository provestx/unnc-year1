-- Additive reset schema only; existing credentials, sessions and learning rows
-- are untouched by this migration. Only token SHA-256 digests are stored.
CREATE TABLE IF NOT EXISTS auth_password_reset_tokens (
 token_hash TEXT PRIMARY KEY CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
 user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at AND expires_at<=created_at+900000)
);
CREATE INDEX IF NOT EXISTS auth_password_reset_tokens_user ON auth_password_reset_tokens(user_id,expires_at);
