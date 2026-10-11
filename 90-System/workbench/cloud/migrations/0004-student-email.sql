-- Reviewed nullable student email addition; production uses the shared lease.
-- Existing accounts retain NULL; no email is invented or copied from other data.
ALTER TABLE auth_users ADD COLUMN student_email TEXT;
