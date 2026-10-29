-- Account-scoped review load preferences and durable retry receipts.
-- This migration is local development only until explicitly authorized.
CREATE TABLE private_learning_review_preferences (
  owner_id TEXT PRIMARY KEY NOT NULL REFERENCES auth_users(id),
  revision TEXT NOT NULL CHECK(length(revision)=36),
  max_items INTEGER NOT NULL CHECK(max_items BETWEEN 1 AND 50),
  max_minutes INTEGER NOT NULL CHECK(max_minutes BETWEEN 5 AND 120),
  updated_at TEXT NOT NULL
);
CREATE TABLE private_learning_review_preference_ops (
  owner_id TEXT NOT NULL REFERENCES auth_users(id),
  operation_id TEXT NOT NULL CHECK(length(operation_id)=36),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  receipt TEXT NOT NULL CHECK(json_valid(receipt)),
  PRIMARY KEY(owner_id,operation_id)
);
CREATE TRIGGER private_learning_review_preference_ops_no_update BEFORE UPDATE ON private_learning_review_preference_ops BEGIN SELECT RAISE(ABORT,'immutable-review-preference-receipt'); END;
CREATE TRIGGER private_learning_review_preference_ops_no_delete BEFORE DELETE ON private_learning_review_preference_ops BEGIN SELECT RAISE(ABORT,'immutable-review-preference-receipt'); END;
CREATE TRIGGER private_learning_review_preference_ops_no_replace BEFORE INSERT ON private_learning_review_preference_ops WHEN EXISTS(SELECT 1 FROM private_learning_review_preference_ops WHERE owner_id=NEW.owner_id AND operation_id=NEW.operation_id) BEGIN SELECT RAISE(ABORT,'immutable-review-preference-receipt'); END;
