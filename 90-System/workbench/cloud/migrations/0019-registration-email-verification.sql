-- Permanent schema for pre-account registration verification; contains no accounts.
CREATE TABLE registration_email_challenges (
 id TEXT PRIMARY KEY,
 email TEXT NOT NULL COLLATE NOCASE UNIQUE,
 challenge_id TEXT NOT NULL,
 code_digest TEXT NOT NULL CHECK(length(code_digest)=64),
 issued_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 claimed_user TEXT,
 proof_digest TEXT,
 proof_expires_at INTEGER,
 CHECK(expires_at>issued_at AND expires_at<=issued_at+600000),
 CHECK((proof_digest IS NULL AND proof_expires_at IS NULL) OR (length(proof_digest)=64 AND proof_expires_at IS NOT NULL))
);
