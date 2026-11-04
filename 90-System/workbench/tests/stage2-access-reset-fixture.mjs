// Synthetic schema only: not a migration and never applied to remote D1.
// The integrator owns executable migrations and their final constraints.
export const resetAccessSchema = `
CREATE TABLE account_lifecycle (
  user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
  state TEXT NOT NULL CHECK(state IN ('active','deactivated')),
  revision TEXT NOT NULL CHECK(length(revision)=36),
  updated_at TEXT NOT NULL
);
CREATE TABLE account_capability_grants (
  user_id TEXT NOT NULL REFERENCES auth_users(id),
  capability TEXT NOT NULL,
  revision TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY(user_id,capability)
);
CREATE TABLE platform_owner (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  user_id TEXT NOT NULL UNIQUE REFERENCES auth_users(id),
  revision TEXT NOT NULL
);
CREATE TABLE account_legacy_owner_map (
  legacy_scope TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES auth_users(id),
  evidence_ref TEXT NOT NULL,
  revision TEXT NOT NULL
);
CREATE TABLE account_admin_audit (
  event_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('body_read','administrator_assignment','password_reset')),
  phase TEXT NOT NULL CHECK(phase IN ('approved','denied','succeeded','failed')),
  actor_id TEXT,
  grant_revision TEXT,
  target_owner TEXT,
  target_kind TEXT,
  target_id TEXT,
  target_revision TEXT,
  page INTEGER,
  purpose TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
`;
