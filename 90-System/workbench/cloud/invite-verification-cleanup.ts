// Expired, pre-registration verification material only. Invitation records,
// claimed state, users and audit events are never deleted or modified.
export async function cleanupExpiredInviteVerification(db: D1Database) {
  const registration = await db
    .prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='registration_email_challenges'",
    )
    .first<{ present: number }>();
  if (registration) {
    const cleared = await db
      .prepare(
        `DELETE FROM registration_email_challenges
      WHERE expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)
      AND (proof_expires_at IS NULL OR proof_expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))`,
      )
      .run();
    if (cleared.success !== true)
      throw Error("Registration cleanup unavailable");
  }

  const columns = await db
    .prepare(
      `SELECT name FROM pragma_table_info('registration_email_invites') WHERE name IN ('verification_challenge_id','verification_code_digest','verification_issued_at','verification_expires_at','verification_attempts','verification_proof_digest','verification_proof_expires_at')`,
    )
    .all<{ name: string }>();
  if (columns.success !== true || columns.results?.length !== 7) return;
  const result = await db
    .prepare(
      `UPDATE registration_email_invites SET
    verification_challenge_id=NULL, verification_code_digest=NULL,
    verification_issued_at=NULL, verification_expires_at=NULL,
    verification_attempts=0, verification_proof_digest=NULL,
    verification_proof_expires_at=NULL
    WHERE (verification_challenge_id IS NULL OR verification_expires_at IS NULL OR verification_expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND (verification_proof_digest IS NULL OR verification_proof_expires_at IS NULL OR verification_proof_expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND (verification_challenge_id IS NOT NULL OR verification_code_digest IS NOT NULL OR verification_issued_at IS NOT NULL OR verification_expires_at IS NOT NULL OR verification_attempts<>0 OR verification_proof_digest IS NOT NULL OR verification_proof_expires_at IS NOT NULL)`,
    )
    .run();
  if (result.success !== true) throw Error("Invitation cleanup unavailable");
}
