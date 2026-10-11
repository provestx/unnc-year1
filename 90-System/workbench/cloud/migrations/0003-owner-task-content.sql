-- Prepared only for the isolated local preview. No remote migration is applied.
-- Ordinary owner_id is a session-verified account UUID; legacy admin has its
-- separate trusted key. There is no browser/API write path to this cache.
CREATE TABLE IF NOT EXISTS account_task_content (
 owner_id TEXT NOT NULL,
 task_key TEXT NOT NULL,
 read_at TEXT NOT NULL,
 edited_at TEXT,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(owner_id,task_key)
);
