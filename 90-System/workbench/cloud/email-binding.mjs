// Candidate local service. Callers must authenticate requests, enforce CSRF,
// rate limits and maintenance policy, and supply a trusted mail adapter.
import { verifyPassword } from "./account-crypto.mjs";
import {
  createEmailCode,
  emailCodeDigest,
  matchesEmailCode,
} from "./email-code-crypto.mjs";
import { EmailDefinitelyNotSent } from "./email-delivery-errors.mjs";

const ttl = 600000;
const idle = 86400000;
const invalid = () => new Error("邮箱验证未完成，请重新操作");
const dbNow =
  "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const sessionSql = `EXISTS(SELECT 1 FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
 WHERE s.token_hash=? AND s.user_id=? AND s.role='user' AND u.role='user'
 AND s.expires_at>MAX(?,${dbNow}) AND s.last_seen_at>MAX(?,${dbNow}-86400000) AND s.created_at<=s.last_seen_at
 AND s.expires_at<=s.created_at+604800000 AND u.password_hash=?)`;

export async function startEmailBinding(
  DB,
  { userId, sessionHash, email, password, secret, send, now = Date.now() },
) {
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof sessionHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(sessionHash) ||
    typeof send !== "function"
  )
    throw invalid();
  email = email.trim().toLowerCase();
  const user = await DB.prepare(
    `SELECT u.password_hash, e.revision FROM auth_users u
    LEFT JOIN verified_account_emails e ON e.user_id=u.id WHERE u.id=? AND u.role='user'`,
  )
    .bind(userId)
    .first();
  if (!user || !(await verifyPassword(password, user.password_hash)))
    throw invalid();
  const id = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    code = createEmailCode();
  const digest = await emailCodeDigest(secret, {
    challengeId: id,
    userId,
    emailRevision: revision,
    purpose: "bind-email",
    code,
  });
  const result = await DB.prepare(
    `INSERT INTO email_verification_challenges
    (id,user_id,purpose,email,email_revision,previous_revision,session_hash,code_digest,created_at,expires_at)
    SELECT ?,?,'bind-email',?,?,?,?,?,?,? WHERE ${sessionSql}
    AND COALESCE((SELECT revision FROM verified_account_emails WHERE user_id=?),'')=COALESCE(?,'')
    AND NOT EXISTS(SELECT 1 FROM registration_email_invites WHERE claimed_by=? AND verified_at IS NULL AND email<>? COLLATE NOCASE)
    ON CONFLICT(user_id,purpose) DO UPDATE SET id=excluded.id,email=excluded.email,email_revision=excluded.email_revision,
      previous_revision=excluded.previous_revision,session_hash=excluded.session_hash,code_digest=excluded.code_digest,
      created_at=excluded.created_at,expires_at=excluded.expires_at,attempts=0
    WHERE email_verification_challenges.created_at<=excluded.created_at-60000 RETURNING id`,
  )
    .bind(
      id,
      userId,
      email,
      revision,
      user.revision,
      sessionHash,
      digest,
      now,
      now + ttl,
      sessionHash,
      userId,
      now,
      now - idle,
      user.password_hash,
      userId,
      user.revision,
      userId,
      email,
    )
    .all();
  if (result.success !== true || result.results?.length !== 1) throw invalid();
  // The adapter is called once. An exception is an uncertain delivery, not a
  // reason to retry automatically or to mark the email verified.
  try {
    await send({ email, code, purpose: "bind-email" });
    return { state: "accepted" };
  } catch (error) {
    if (error instanceof EmailDefinitelyNotSent) {
      try {
        const deleted = await DB.prepare(
          "DELETE FROM email_verification_challenges WHERE id=? AND user_id=? RETURNING id",
        )
          .bind(id, userId)
          .all();
        if (deleted.success === true && deleted.results?.length === 1)
          return { state: "failed" };
      } catch {
        /* Deletion outcome is unknown. */
      }
    }
    return { state: "unknown" };
  }
}

export async function confirmEmailBinding(
  DB,
  { userId, sessionHash, code, secret, now = Date.now() },
) {
  const row = await DB.prepare(
    `SELECT * FROM email_verification_challenges
    WHERE user_id=? AND purpose='bind-email' AND session_hash=? AND created_at<=? AND expires_at>? AND attempts<5`,
  )
    .bind(userId, sessionHash, now, now)
    .first();
  if (!row) throw invalid();
  let digest;
  try {
    digest = await emailCodeDigest(secret, {
      challengeId: row.id,
      userId,
      emailRevision: row.email_revision,
      purpose: "bind-email",
      code,
    });
  } catch {
    throw invalid();
  }
  const attempt = await DB.prepare(
    `UPDATE email_verification_challenges SET attempts=attempts+1
    WHERE id=? AND session_hash=? AND created_at<=? AND expires_at>? AND attempts<5 RETURNING attempts`,
  )
    .bind(row.id, sessionHash, now, now)
    .all();
  if (
    attempt.success !== true ||
    attempt.results?.length !== 1 ||
    !(await matchesEmailCode(
      secret,
      {
        challengeId: row.id,
        userId,
        emailRevision: row.email_revision,
        purpose: "bind-email",
        code,
      },
      row.code_digest,
    ))
  )
    throw invalid();
  const exists = `EXISTS(SELECT 1 FROM email_verification_challenges c JOIN auth_sessions s ON s.token_hash=c.session_hash
    WHERE c.id=? AND c.user_id=? AND c.code_digest=? AND c.expires_at>MAX(?,${dbNow}) AND c.attempts<=5
    AND s.user_id=c.user_id AND s.role='user' AND s.expires_at>MAX(?,${dbNow}) AND s.last_seen_at>MAX(?,${dbNow}-86400000)
    AND s.created_at<=s.last_seen_at AND s.expires_at<=s.created_at+604800000)`;
  const bindings = [row.id, userId, digest, now, now, now - idle];
  const results = await DB.batch([
    DB.prepare(
      `INSERT INTO verified_account_emails(user_id,email,revision,verified_at)
      SELECT ?,?,?,? WHERE ${exists} AND COALESCE((SELECT revision FROM verified_account_emails WHERE user_id=?),'')=COALESCE(?,'')
      ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,revision=excluded.revision,verified_at=excluded.verified_at`,
    ).bind(
      userId,
      row.email,
      row.email_revision,
      now,
      ...bindings,
      userId,
      row.previous_revision,
    ),
    DB.prepare(
      `UPDATE registration_email_invites SET verified_at=? WHERE claimed_by=? AND verified_at IS NULL AND email=? COLLATE NOCASE
       AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?) AND ${exists}`,
    ).bind(now, userId, row.email, userId, row.email_revision, ...bindings),
    DB.prepare(
      `DELETE FROM auth_password_reset_tokens WHERE user_id=? AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?) AND ${exists}`,
    ).bind(userId, userId, row.email_revision, ...bindings),
    DB.prepare(
      `DELETE FROM email_verification_challenges WHERE user_id=? AND EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?) AND ${exists}`,
    ).bind(userId, userId, row.email_revision, ...bindings),
    DB.prepare(
      `SELECT CASE WHEN EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND revision=?)
      AND NOT EXISTS(SELECT 1 FROM email_verification_challenges WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM registration_email_invites WHERE claimed_by=? AND verified_at IS NULL) THEN 1 ELSE json('email-bind-conflict') END`,
    ).bind(userId, row.email_revision, userId, userId, userId),
  ]);
  if (
    results.some((item) => item.success !== true) ||
    Number(results[0]?.meta?.changes) !== 1
  )
    throw invalid();
  return { ok: true };
}
