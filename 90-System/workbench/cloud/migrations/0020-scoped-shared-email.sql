-- Only the two captured accounts may share this one address.
CREATE TABLE trusted_shared_email_accounts (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
 slot TEXT NOT NULL UNIQUE CHECK(slot IN ('provest','provestx'))
);
-- statement-breakpoint
CREATE TABLE verified_account_emails_0020_stage AS SELECT user_id,email,revision,verified_at FROM verified_account_emails;
-- statement-breakpoint
DROP TABLE verified_account_emails;
-- statement-breakpoint
CREATE TABLE verified_account_emails (
 user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL COLLATE NOCASE,
 revision TEXT NOT NULL UNIQUE,
 verified_at INTEGER NOT NULL
);
-- statement-breakpoint
INSERT INTO verified_account_emails(user_id,email,revision,verified_at) SELECT user_id,email,revision,verified_at FROM verified_account_emails_0020_stage;
-- statement-breakpoint
DROP TABLE verified_account_emails_0020_stage;
-- statement-breakpoint
CREATE UNIQUE INDEX verified_email_unique_other ON verified_account_emails(email COLLATE NOCASE) WHERE email <> 'hmyzx13@nottingham.edu.cn' COLLATE NOCASE;
-- statement-breakpoint
CREATE TRIGGER verified_email_shared_insert BEFORE INSERT ON verified_account_emails
WHEN NEW.email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE AND EXISTS(
 SELECT 1 FROM verified_account_emails old WHERE old.email=NEW.email COLLATE NOCASE AND old.user_id<>NEW.user_id
 AND (NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts x WHERE x.user_id=NEW.user_id)
      OR NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts x WHERE x.user_id=old.user_id)))
BEGIN SELECT RAISE(ABORT,'verified-email-not-unique'); END;
-- statement-breakpoint
CREATE TRIGGER verified_email_shared_update BEFORE UPDATE OF user_id,email ON verified_account_emails
WHEN NEW.email='hmyzx13@nottingham.edu.cn' COLLATE NOCASE AND EXISTS(
 SELECT 1 FROM verified_account_emails old WHERE old.email=NEW.email COLLATE NOCASE AND old.user_id<>NEW.user_id
 AND (NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts x WHERE x.user_id=NEW.user_id)
      OR NOT EXISTS(SELECT 1 FROM trusted_shared_email_accounts x WHERE x.user_id=old.user_id)))
BEGIN SELECT RAISE(ABORT,'verified-email-not-unique'); END;
-- statement-breakpoint
CREATE TRIGGER trusted_shared_email_no_insert BEFORE INSERT ON trusted_shared_email_accounts
BEGIN SELECT RAISE(ABORT,'shared-email-accounts-immutable'); END;
-- statement-breakpoint
CREATE TRIGGER trusted_shared_email_no_update BEFORE UPDATE ON trusted_shared_email_accounts
BEGIN SELECT RAISE(ABORT,'shared-email-accounts-immutable'); END;
