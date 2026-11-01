-- Additive local proposal. Existing invites and accounts remain unchanged.
ALTER TABLE registration_email_invites ADD COLUMN verification_challenge_id TEXT;
ALTER TABLE registration_email_invites ADD COLUMN verification_code_digest TEXT;
ALTER TABLE registration_email_invites ADD COLUMN verification_issued_at INTEGER;
ALTER TABLE registration_email_invites ADD COLUMN verification_expires_at INTEGER;
ALTER TABLE registration_email_invites ADD COLUMN verification_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE registration_email_invites ADD COLUMN verification_proof_digest TEXT;
ALTER TABLE registration_email_invites ADD COLUMN verification_proof_expires_at INTEGER;
