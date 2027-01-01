-- No existing account is selected or changed by this migration.
CREATE TABLE account_erasure (
  user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
  actor_id TEXT NOT NULL REFERENCES auth_users(id),
  operation_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  files TEXT NOT NULL CHECK(json_valid(files)),
  created_at TEXT NOT NULL,
  completed_at TEXT,
  CHECK(actor_id<>user_id),
  UNIQUE(actor_id,operation_id)
);
CREATE TRIGGER account_erasure_authority BEFORE INSERT ON account_erasure
WHEN NOT EXISTS (
  SELECT 1 FROM account_lifecycle l JOIN platform_owner p ON p.user_id=NEW.actor_id
  JOIN account_access_operations a ON a.actor_id=p.user_id
    AND a.route='/api/local/v2/admins/deactivate' AND a.operation_id=NEW.operation_id
  WHERE l.user_id=NEW.user_id AND l.state='deactivated' AND l.revision=NEW.revision
    AND json_extract(a.receipt,'$.targetAccountId')=l.user_id
    AND json_extract(a.receipt,'$.revision')=l.revision
    AND json_extract(a.receipt,'$.state')='deactivated'
)
BEGIN SELECT RAISE(ABORT,'invalid-account-erasure'); END;
DROP TRIGGER private_learning_operations_immutable_delete;
CREATE TRIGGER private_learning_operations_immutable_delete
BEFORE DELETE ON private_learning_operations
WHEN NOT EXISTS (
  SELECT 1 FROM account_erasure e JOIN account_lifecycle l ON l.user_id=e.user_id
  JOIN account_access_operations a ON a.actor_id=e.actor_id AND a.operation_id=e.operation_id
    AND a.route='/api/local/v2/admins/deactivate'
  WHERE e.user_id=OLD.owner_id AND l.state='deactivated' AND l.revision=e.revision
    AND e.completed_at IS NULL AND json_extract(a.receipt,'$.targetAccountId')=e.user_id
    AND json_extract(a.receipt,'$.revision')=e.revision
)
BEGIN SELECT RAISE(ABORT,'private-learning-operation-evidence-is-immutable'); END;
-- A write already admitted by the Worker must finish before erasure starts.
CREATE TABLE account_file_writes (
  user_id TEXT NOT NULL REFERENCES auth_users(id),
  write_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,write_id)
);
CREATE TABLE account_erasure_billing (
  user_id TEXT NOT NULL REFERENCES account_erasure(user_id),
  source TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  state TEXT NOT NULL,
  accounting TEXT NOT NULL CHECK(json_valid(accounting)),
  PRIMARY KEY(user_id,source,attempt_id)
);
CREATE TRIGGER account_erased_no_execution BEFORE INSERT ON workbench_snapshot
WHEN NEW.id GLOB 'stage2-budget:execution.*' AND EXISTS(
 SELECT 1 FROM account_erasure e WHERE NEW.id GLOB 'stage2-budget:execution.'||e.user_id||'.*'
)
BEGIN SELECT RAISE(ABORT,'account-erased'); END;
CREATE TRIGGER account_erased_no_artifact BEFORE INSERT ON material_intake_artifacts
WHEN EXISTS(SELECT 1 FROM account_erasure WHERE user_id=NEW.owner_id)
BEGIN SELECT RAISE(ABORT,'account-erased'); END;
DROP TRIGGER private_learning_review_preference_ops_no_delete;
CREATE TRIGGER private_learning_review_preference_ops_no_delete
BEFORE DELETE ON private_learning_review_preference_ops
WHEN NOT EXISTS (
  SELECT 1 FROM account_erasure e JOIN account_lifecycle l ON l.user_id=e.user_id
  JOIN account_access_operations a ON a.actor_id=e.actor_id AND a.operation_id=e.operation_id
    AND a.route='/api/local/v2/admins/deactivate'
  WHERE e.user_id=OLD.owner_id AND l.state='deactivated' AND l.revision=e.revision
    AND e.completed_at IS NULL AND json_extract(a.receipt,'$.targetAccountId')=e.user_id
    AND json_extract(a.receipt,'$.revision')=e.revision
)
BEGIN SELECT RAISE(ABORT,'immutable-review-preference-receipt'); END;
