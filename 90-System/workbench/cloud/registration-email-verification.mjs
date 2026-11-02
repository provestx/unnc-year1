import { randomToken } from "./account-crypto.mjs";
import {
  createEmailCode,
  emailCodeDigest,
  matchesEmailCode,
  registrationInviteDigest,
  registrationRecoveryProof,
} from "./email-code-crypto.mjs";

const dbNow =
  "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const challenge = (id, challengeId, code) => ({
  challengeId,
  userId: id,
  emailRevision: id,
  purpose: "ordinary-registration",
  code,
});
const unavailable = () => {
  throw Error("Registration verification unavailable");
};

export async function issueRegistrationVerification(
  DB,
  { secret, send, email, now = Date.now() },
) {
  const id = crypto.randomUUID(),
    challengeId = crypto.randomUUID(),
    code = createEmailCode();
  const digest = await emailCodeDigest(
    secret,
    challenge(id, challengeId, code),
  );
  const result = await DB.prepare(
    `INSERT INTO registration_email_challenges(id,email,challenge_id,code_digest,issued_at,expires_at,attempts,proof_digest,proof_expires_at)
    VALUES(?,?,?,?,?,?,0,NULL,NULL) ON CONFLICT(email) DO UPDATE SET id=excluded.id,challenge_id=excluded.challenge_id,code_digest=excluded.code_digest,issued_at=excluded.issued_at,expires_at=excluded.expires_at,attempts=0,proof_digest=NULL,proof_expires_at=NULL
    WHERE registration_email_challenges.issued_at<=?-60000 RETURNING id`,
  )
    .bind(id, email, challengeId, digest, now, now + 600000, now)
    .all();
  if (result.success !== true || result.results?.length !== 1) unavailable();
  try {
    await send({ email, code, purpose: "bind-email" });
    return { state: "accepted" };
  } catch {
    return { state: "unknown" };
  }
}
export async function confirmRegistrationVerification(
  DB,
  { secret, email, code, recoveryKey, now = Date.now() },
) {
  const attempt = await DB.prepare(
    `UPDATE registration_email_challenges SET attempts=attempts+1 WHERE email=? COLLATE NOCASE AND issued_at<=? AND expires_at>MAX(?,${dbNow}) AND attempts<5 RETURNING id,challenge_id,code_digest`,
  )
    .bind(email, now, now)
    .all();
  const row = attempt.results?.[0];
  if (
    attempt.success !== true ||
    attempt.results?.length !== 1 ||
    !(await matchesEmailCode(
      secret,
      challenge(row.id, row.challenge_id, code),
      row.code_digest,
    ))
  )
    unavailable();
  const recoverable =
    typeof recoveryKey === "string" && /^[a-f0-9]{64}$/.test(recoveryKey);
  const proof = recoverable
      ? await registrationRecoveryProof(
          secret,
          challenge(row.id, row.challenge_id, code),
          recoveryKey,
        )
      : randomToken(),
    digest = await registrationInviteDigest(secret, proof);
  const result = await DB.prepare(
    `UPDATE registration_email_challenges SET proof_digest=?,proof_expires_at=? WHERE id=? AND challenge_id=? AND code_digest=? AND proof_digest IS NULL AND expires_at>MAX(?,${dbNow}) RETURNING id`,
  )
    .bind(digest, now + 600000, row.id, row.challenge_id, row.code_digest, now)
    .all();
  if (result.success !== true) unavailable();
  if (result.results?.length !== 1) {
    if (!recoverable) unavailable();
    // A prior response may have been lost. Only this browser secret plus the
    // verified code reproduces the same proof; never extend its original TTL.
    const previous = await DB.prepare(
      `SELECT id FROM registration_email_challenges WHERE id=? AND challenge_id=? AND code_digest=? AND proof_digest=? AND claimed_user IS NULL AND expires_at>MAX(?,${dbNow}) AND proof_expires_at>MAX(?,${dbNow}) LIMIT 1`,
    )
      .bind(row.id, row.challenge_id, row.code_digest, digest, now, now)
      .first();
    if (!previous) unavailable();
  }
  return { proof };
}
