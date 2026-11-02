-- Unregistered candidate: the integration owner assigns the migration ID and
-- checks the existing schema through the production migration ledger.
-- This additive index is populated by SQLite from existing immutable receipts.
-- It changes neither receipt contents nor the fallback read path.
CREATE INDEX IF NOT EXISTS private_learning_ops_owner_session_route
  ON private_learning_operations (owner_id, session_id, route);
