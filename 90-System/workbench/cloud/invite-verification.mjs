import { timingSafeEqual } from "node:crypto";
// Pre-account invitation verification. The invite itself is the authority;
// no account, password or session exists until the final registration batch.
import { randomToken } from "./account-crypto.mjs";
import { EmailDefinitelyNotSent } from "./email-delivery-errors.mjs";
import {
  createEmailCode,
  emailCodeDigest,
  matchesEmailCode,
  registrationInviteDigest,
  inviteRecoveryProof,
} from "./email-code-crypto.mjs";
export class InactiveInvitation extends Error {}
const unavailable = () => {
  throw Error("Invitation verification unavailable");
};
const dbNow =
  "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const active = `revoked_at IS NULL AND claimed_by IS NULL AND created_at<=? AND expires_at>MAX(?,${dbNow})`;
const challenge = (inviteId, challengeId, code) => ({
  challengeId,
  userId: inviteId,
  emailRevision: inviteId,
  purpose: "invite-registration",
  code,
});
async function lookup(DB, secret, token, now) {
  const tokenDigest = await registrationInviteDigest(secret, token);
  const row = await DB.prepare(
    `SELECT id,email,expires_at,verification_issued_at FROM registration_email_invites WHERE token_hash=? AND ${active}`,
  )
    .bind(tokenDigest, now, now)
    .first();
  if (!row) throw new InactiveInvitation();
  return { ...row, tokenDigest };
}
export async function issueInviteVerification(
  DB,
  { secret, send, token, now = Date.now() },
) {
  if (typeof send !== "function") unavailable();
  const invite = await lookup(DB, secret, token, now);
  if (invite.verification_issued_at > now - 60000)
    return {
      state: "cooldown",
      retryAfter: Math.ceil(
        (invite.verification_issued_at + 60000 - now) / 1000,
      ),
    };
  const code = createEmailCode(),
    id = crypto.randomUUID();
  const digest = await emailCodeDigest(secret, challenge(invite.id, id, code));
  const expires = Math.min(now + 600000, invite.expires_at);
  const result = await DB.prepare(
    `UPDATE registration_email_invites SET verification_challenge_id=?,verification_code_digest=?,verification_issued_at=?,verification_expires_at=?,verification_attempts=0,verification_proof_digest=NULL,verification_proof_expires_at=NULL WHERE id=? AND token_hash=? AND ${active} AND (verification_issued_at IS NULL OR verification_issued_at<=?-60000) RETURNING id`,
  )
    .bind(
      id,
      digest,
      now,
      expires,
      invite.id,
      invite.tokenDigest,
      now,
      now,
      now,
    )
    .all();
  if (result.success !== true || result.results?.length !== 1) unavailable();
  try {
    await send({ email: invite.email, code, purpose: "bind-email" });
    return { state: "accepted" };
  } catch (error) {
    // Only the trusted adapter can confirm non-delivery. Never clear a
    // newer challenge or a proof committed while delivery was in flight.
    if (error instanceof EmailDefinitelyNotSent) {
      const cleared = await DB.prepare(
        `UPDATE registration_email_invites SET verification_challenge_id=NULL,verification_code_digest=NULL,verification_issued_at=NULL,verification_expires_at=NULL
         WHERE id=? AND verification_challenge_id=? AND verification_proof_digest IS NULL RETURNING id`,
      )
        .bind(invite.id, id)
        .all();
      if (cleared.success && cleared.results?.length === 1)
        return { state: "failed" };
    }
    return { state: "unknown" };
  }
}
export async function confirmInviteVerification(
  DB,
  { secret, token, code, recoveryKey, now = Date.now() },
) {
  const invite = await lookup(DB, secret, token, now);
  const recoverable =
    typeof recoveryKey === "string" &&
    /^[a-f0-9]{64}$/.test(recoveryKey) &&
    /^\d{6}$/.test(code);
  const recoverProof = recoverable
    ? await inviteRecoveryProof(secret, invite.id, token, recoveryKey, code)
    : null;
  const recoverDigest = recoverProof
    ? await registrationInviteDigest(secret, recoverProof)
    : null;
  // After successful verification the code digest is deliberately cleared.
  // A matching keyed proof still requires the exact invitation, code and tab secret.
  if (recoverDigest) {
    const previous = await DB.prepare(
      `UPDATE registration_email_invites SET verification_attempts=verification_attempts+1 WHERE id=? AND token_hash=? AND ${active} AND verification_proof_digest IS NOT NULL AND verification_proof_expires_at>MAX(?,${dbNow}) AND verification_attempts<5 RETURNING verification_proof_digest`,
    )
      .bind(invite.id, invite.tokenDigest, now, now, now)
      .all();
    if (previous.success !== true) unavailable();
    if (previous.results?.length) {
      const stored = previous.results[0]?.verification_proof_digest;
      if (
        previous.results.length !== 1 ||
        typeof stored !== "string" ||
        !/^[a-f0-9]{64}$/.test(stored) ||
        !timingSafeEqual(
          Buffer.from(stored, "hex"),
          Buffer.from(recoverDigest, "hex"),
        )
      )
        unavailable();
      return { proof: recoverProof, email: invite.email };
    }
  }
  const attempt = await DB.prepare(
    `UPDATE registration_email_invites SET verification_attempts=verification_attempts+1 WHERE id=? AND token_hash=? AND ${active} AND verification_challenge_id IS NOT NULL AND verification_issued_at<=? AND verification_expires_at>MAX(?,${dbNow}) AND verification_attempts<5 RETURNING verification_challenge_id,verification_code_digest`,
  )
    .bind(invite.id, invite.tokenDigest, now, now, now, now)
    .all();
  const row = attempt.results?.[0];
  if (
    attempt.success !== true ||
    attempt.results?.length !== 1 ||
    !(await matchesEmailCode(
      secret,
      challenge(invite.id, row.verification_challenge_id, code),
      row.verification_code_digest,
    ))
  )
    unavailable();
  const proof = recoverProof ?? randomToken(),
    proofDigest = await registrationInviteDigest(secret, proof),
    expires = Math.min(now + 600000, invite.expires_at);
  const result = await DB.prepare(
    `UPDATE registration_email_invites SET verification_proof_digest=?,verification_proof_expires_at=?,verification_challenge_id=NULL,verification_code_digest=NULL,verification_expires_at=NULL WHERE id=? AND token_hash=? AND ${active} AND verification_challenge_id=? AND verification_code_digest=? AND verification_expires_at>MAX(?,${dbNow}) RETURNING id`,
  )
    .bind(
      proofDigest,
      expires,
      invite.id,
      invite.tokenDigest,
      now,
      now,
      row.verification_challenge_id,
      row.verification_code_digest,
      now,
    )
    .all();
  if (result.success !== true) unavailable();
  if (result.results?.length !== 1) {
    if (!recoverDigest) unavailable();
    // Concurrent identical confirmations may have committed the same proof.
    const previous = await DB.prepare(
      `SELECT id FROM registration_email_invites WHERE id=? AND token_hash=? AND ${active} AND verification_proof_digest=? AND verification_proof_expires_at>MAX(?,${dbNow}) LIMIT 1`,
    )
      .bind(invite.id, invite.tokenDigest, now, now, recoverDigest, now)
      .first();
    if (!previous) unavailable();
  }
  return { proof, email: invite.email };
}
