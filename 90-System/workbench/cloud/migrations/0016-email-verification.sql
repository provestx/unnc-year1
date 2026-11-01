-- Local candidate only: not registered with the production migrator.
-- Existing student_email values are intentionally not copied or trusted.
CREATE TABLE verified_account_emails (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL COLLATE NOCASE UNIQUE,
 revision TEXT NOT NULL UNIQUE,
 verified_at INTEGER NOT NULL
);
CREATE TABLE registration_email_invites (
 id TEXT PRIMARY KEY,
 token_hash TEXT NOT NULL UNIQUE,
 email TEXT NOT NULL COLLATE NOCASE,
 created_by TEXT NOT NULL REFERENCES auth_users(id),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 revoked_at INTEGER,
 revocation_id TEXT,
 claimed_by TEXT UNIQUE,
 claimed_at INTEGER,
 verified_at INTEGER,
 CHECK(expires_at>created_at),
 CHECK((claimed_by IS NULL AND claimed_at IS NULL) OR (claimed_by IS NOT NULL AND claimed_at IS NOT NULL))
);
CREATE TABLE registration_email_invite_events (
 id TEXT PRIMARY KEY,
 invite_id TEXT NOT NULL REFERENCES registration_email_invites(id),
 actor_id TEXT,
 action TEXT NOT NULL CHECK(action IN ('issued','revoked','claimed')),
 created_at INTEGER NOT NULL
);
CREATE TABLE email_verification_challenges (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 purpose TEXT NOT NULL CHECK(purpose IN ('bind-email','reset-password')),
 email TEXT NOT NULL COLLATE NOCASE,
 email_revision TEXT NOT NULL,
 previous_revision TEXT,
 session_hash TEXT,
 password_snapshot TEXT,
 code_digest TEXT NOT NULL CHECK(length(code_digest)=64),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0 AND attempts<=5),
 UNIQUE(user_id,purpose),
 CHECK(expires_at>created_at AND expires_at<=created_at+600000)
);
CREATE TRIGGER registration_invite_events_immutable_update BEFORE UPDATE ON registration_email_invite_events BEGIN
 SELECT RAISE(ABORT,'invite audit immutable');
END;
CREATE TRIGGER registration_invite_events_immutable_delete BEFORE DELETE ON registration_email_invite_events BEGIN
 SELECT RAISE(ABORT,'invite audit immutable');
END;
-- A previously issued code must not revive after credentials or privilege
-- change, including a later demotion back to an ordinary user.
CREATE TRIGGER email_codes_password_changed AFTER UPDATE OF password_hash ON auth_users
WHEN OLD.password_hash IS NOT NEW.password_hash BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=NEW.id;
END;
CREATE TRIGGER email_codes_grant_insert AFTER INSERT ON account_capability_grants BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER email_codes_grant_update AFTER UPDATE ON account_capability_grants BEGIN
 DELETE FROM email_verification_challenges WHERE user_id IN (OLD.user_id,NEW.user_id);
END;
CREATE TRIGGER email_codes_grant_delete AFTER DELETE ON account_capability_grants BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=OLD.user_id;
END;
CREATE TRIGGER email_codes_owner_insert AFTER INSERT ON platform_owner BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER email_codes_owner_update AFTER UPDATE ON platform_owner BEGIN
 DELETE FROM email_verification_challenges WHERE user_id IN (OLD.user_id,NEW.user_id);
END;
CREATE TRIGGER email_codes_owner_delete AFTER DELETE ON platform_owner BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=OLD.user_id;
END;
CREATE TRIGGER email_codes_legacy_insert AFTER INSERT ON account_legacy_owner_map BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=NEW.account_id;
END;
CREATE TRIGGER email_codes_legacy_update AFTER UPDATE ON account_legacy_owner_map BEGIN
 DELETE FROM email_verification_challenges WHERE user_id IN (OLD.account_id,NEW.account_id);
END;
CREATE TRIGGER email_codes_legacy_delete AFTER DELETE ON account_legacy_owner_map BEGIN
 DELETE FROM email_verification_challenges WHERE user_id=OLD.account_id;
END;
