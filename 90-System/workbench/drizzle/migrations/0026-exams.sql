-- Additive only. Wrangler records this filename in d1_migrations.
-- Independent of the task, learning session, and material lifecycles.
CREATE TABLE IF NOT EXISTS exam_batches (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 batch_id TEXT NOT NULL,
 course_id TEXT NOT NULL REFERENCES course_catalog(course_id),
 created_at INTEGER NOT NULL,
 revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(owner_id,batch_id)
);
CREATE INDEX IF NOT EXISTS exam_course ON exam_batches(owner_id,course_id,created_at DESC);
CREATE TABLE IF NOT EXISTS exam_steps (
 owner_id TEXT NOT NULL,
 batch_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL,
 book INTEGER NOT NULL,
 output TEXT NOT NULL CHECK(json_valid(output)),
 PRIMARY KEY(owner_id,batch_id,ordinal),
 FOREIGN KEY(owner_id,batch_id) REFERENCES exam_batches(owner_id,batch_id)
);
CREATE TABLE IF NOT EXISTS exam_attempts (
 owner_id TEXT NOT NULL,
 batch_id TEXT NOT NULL,
 attempt_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 started TEXT NOT NULL CHECK(json_valid(started)),
 result TEXT CHECK(result IS NULL OR json_valid(result)),
 PRIMARY KEY(owner_id,attempt_id),
 UNIQUE(owner_id,operation_id),
 FOREIGN KEY(owner_id,batch_id) REFERENCES exam_batches(owner_id,batch_id)
);
