-- INTEGRATOR-OWNED UNREGISTERED LOCAL PROPOSAL. No production application.
-- UNREGISTERED REVIEW PROPOSAL. Synthetic local tests only; never executed on
-- a remote/production database by this module. The integration owner decides
-- account/session grant FKs and migration numbering after contract review.
-- New UUID-owned rows are independent of every legacy learning table/scope.

CREATE TABLE private_learning_sessions (
  owner_id TEXT NOT NULL REFERENCES auth_users(id),
  session_id TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  UNIQUE (owner_id, session_id),
  CHECK (length(owner_id) = 36 AND length(session_id) = 36 AND length(revision) = 36),
  CHECK (json_extract(payload, '$.ownerId') IS owner_id),
  CHECK (json_extract(payload, '$.sessionId') IS session_id),
  CHECK (json_extract(payload, '$.revision') IS revision),
  CHECK (json_extract(payload, '$.state') IS state),
  CHECK (json_extract(payload, '$.createdAt') IS created_at),
  CHECK (json_extract(payload, '$.updatedAt') IS updated_at)
);
CREATE INDEX private_learning_history ON private_learning_sessions (owner_id, updated_at DESC, session_id);

CREATE TABLE private_learning_mastery (
  owner_id TEXT NOT NULL REFERENCES auth_users(id),
  mastery_key TEXT NOT NULL,
  revision TEXT NOT NULL,
  session_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  PRIMARY KEY (owner_id, mastery_key),
  FOREIGN KEY (owner_id, session_id) REFERENCES private_learning_sessions (owner_id, session_id),
  CHECK (length(owner_id) = 36 AND length(session_id) = 36 AND length(revision) = 36),
  CHECK (json_extract(payload, '$.ownerId') IS owner_id),
  CHECK (json_extract(payload, '$.key') IS mastery_key),
  CHECK (json_extract(payload, '$.revision') IS revision),
  CHECK (json_extract(payload, '$.sessionId') IS session_id)
);

-- Receipts contain ONLY status/operationId/requestHash/sessionId/revision.
-- Evidence is a private immutable commit snapshot, not a shared course DTO.
-- It lets historical retries verify persistence after newer revisions exist.
CREATE TABLE private_learning_operations (
  owner_id TEXT NOT NULL REFERENCES auth_users(id),
  route TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  session_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  receipt TEXT NOT NULL CHECK (json_valid(receipt)),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  PRIMARY KEY (owner_id, route, operation_id),
  UNIQUE (owner_id, session_id, revision),
  FOREIGN KEY (owner_id, session_id) REFERENCES private_learning_sessions (owner_id, session_id),
  CHECK (length(owner_id) = 36 AND length(operation_id) = 36 AND length(session_id) = 36 AND length(revision) = 36 AND length(request_hash) = 64),
  CHECK (json_extract(receipt, '$.status') IS 'saved'),
  CHECK (json_extract(receipt, '$.operationId') IS operation_id),
  CHECK (json_extract(receipt, '$.requestHash') IS request_hash),
  CHECK (json_extract(receipt, '$.sessionId') IS session_id),
  CHECK (json_extract(receipt, '$.revision') IS revision),
  CHECK (json_extract(evidence, '$.version') IS 1),
  CHECK (json_extract(evidence, '$.session.ownerId') IS owner_id),
  CHECK (json_extract(evidence, '$.session.sessionId') IS session_id),
  CHECK (json_extract(evidence, '$.session.revision') IS revision)
);
-- A BEFORE INSERT fence also blocks INSERT OR REPLACE, whose implicit delete
-- may skip delete triggers when recursive_triggers is disabled in SQLite.
CREATE TRIGGER private_learning_operations_immutable_replace
BEFORE INSERT ON private_learning_operations
WHEN EXISTS (
  SELECT 1 FROM private_learning_operations
  WHERE owner_id = NEW.owner_id AND (
    (route = NEW.route AND operation_id = NEW.operation_id) OR
    (session_id = NEW.session_id AND revision = NEW.revision)
  )
)
BEGIN
  SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable');
END;
CREATE TRIGGER private_learning_operations_immutable_update
BEFORE UPDATE ON private_learning_operations
BEGIN
  SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable');
END;
CREATE TRIGGER private_learning_operations_immutable_delete
BEFORE DELETE ON private_learning_operations
BEGIN
  SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable');
END;

-- Trusted clean-page/question proof. No HTTP write API or automatic evidence.
CREATE TABLE material_question_proofs (
 proof_id TEXT PRIMARY KEY NOT NULL CHECK(length(proof_id)=36),
 version_id TEXT NOT NULL,
 manifest_revision TEXT NOT NULL,
 set_revision TEXT NOT NULL,
 revision TEXT NOT NULL CHECK(length(revision)=36),
 state TEXT NOT NULL CHECK(state IN ('verified','revoked')),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 CHECK(json_extract(payload,'$.materialVersionId') IS version_id),
 CHECK(json_extract(payload,'$.manifestRevision') IS manifest_revision),
 UNIQUE(version_id,manifest_revision,set_revision)
);
CREATE TABLE private_learning_model_calls (
 attempt_id TEXT PRIMARY KEY NOT NULL,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 session_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','complete','unknown')),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 FOREIGN KEY(owner_id,session_id) REFERENCES private_learning_sessions(owner_id,session_id),
 CHECK(json_extract(payload,'$.version') IS 1),
 CHECK(json_extract(payload,'$.start.attemptId') IS attempt_id),
 CHECK(json_extract(payload,'$.start.ownerId') IS owner_id),
 CHECK(json_extract(payload,'$.start.resource.kind') IS 'learning_session'),
 CHECK(json_extract(payload,'$.start.resource.id') IS session_id)
);
