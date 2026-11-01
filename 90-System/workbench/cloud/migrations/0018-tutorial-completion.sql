-- Account-scoped, monotonic tutorial completion; apply only through an authorized migration.
CREATE TABLE private_learning_tutorial_completion (
  owner_id TEXT PRIMARY KEY NOT NULL REFERENCES auth_users(id),
  session_id TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  FOREIGN KEY (owner_id, session_id) REFERENCES private_learning_sessions(owner_id, session_id)
);
