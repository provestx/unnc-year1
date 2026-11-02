// Cryptographic primitives only. This module is not an HTTP endpoint and does
// not send mail, grant authority, or persist a challenge.
import { timingSafeEqual } from "node:crypto";

const encoder = new TextEncoder();
const purposes = new Set([
  "bind-email",
  "reset-password",
  "invite-registration",
  "ordinary-registration",
]);
const digits = 1_000_000;
const unbiasedLimit = Math.floor(0x100000000 / digits) * digits;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function createEmailCode() {
  // Rejection sampling avoids modulo bias. The cleartext is passed only to the
  // eventual mail adapter; callers must never log or persist it.
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value);
  while (value[0] >= unbiasedLimit);
  return String(value[0] % digits).padStart(6, "0");
}

function message({ challengeId, userId, emailRevision, purpose, code }) {
  if (
    typeof challengeId !== "string" ||
    !uuidPattern.test(challengeId) ||
    typeof userId !== "string" ||
    !uuidPattern.test(userId) ||
    typeof emailRevision !== "string" ||
    !uuidPattern.test(emailRevision) ||
    !purposes.has(purpose) ||
    typeof code !== "string" ||
    !/^\d{6}$/.test(code)
  )
    throw new TypeError("Invalid email challenge");
  // A versioned structured encoding avoids ambiguities and separates uses.
  return encoder.encode(
    JSON.stringify([
      "unnc-email-code-v1",
      challengeId,
      userId,
      emailRevision,
      purpose,
      code,
    ]),
  );
}

async function keyedDigest(secret, payload) {
  if (typeof secret !== "string" || encoder.encode(secret).length < 32)
    throw new TypeError("Email verification unavailable");
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return Buffer.from(await crypto.subtle.sign("HMAC", key, payload)).toString(
    "hex",
  );
}
export async function emailCodeDigest(secret, challenge) {
  return keyedDigest(secret, message(challenge));
}
export async function registrationInviteDigest(secret, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    throw new TypeError("Invalid invitation");
  return keyedDigest(
    secret,
    encoder.encode(JSON.stringify(["unnc-registration-invite-v1", token])),
  );
}

// A recovery proof is deterministic only for the same browser-held secret,
// challenge and verified code. The raw browser secret is never stored server-side.
export async function registrationRecoveryProof(secret, challenge, browserKey) {
  if (typeof browserKey !== "string" || !/^[a-f0-9]{64}$/.test(browserKey))
    throw new TypeError("Invalid registration recovery key");
  const verified = message(challenge);
  return keyedDigest(
    secret,
    encoder.encode(
      JSON.stringify([
        "unnc-registration-recovery-v1",
        browserKey,
        Buffer.from(verified).toString("hex"),
      ]),
    ),
  );
}

// Invite proof recovery binds the same invitation, code and tab-held secret.
export async function inviteRecoveryProof(
  secret,
  inviteId,
  token,
  browserKey,
  code,
) {
  if (
    !uuidPattern.test(inviteId) ||
    !/^[a-f0-9]{64}$/.test(token) ||
    !/^[a-f0-9]{64}$/.test(browserKey) ||
    !/^\d{6}$/.test(code)
  )
    throw new TypeError("Invalid invitation recovery input");
  return keyedDigest(
    secret,
    encoder.encode(
      JSON.stringify([
        "unnc-invite-recovery-v1",
        inviteId,
        token,
        browserKey,
        code,
      ]),
    ),
  );
}

export async function matchesEmailCode(secret, challenge, expectedDigest) {
  if (
    typeof expectedDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedDigest)
  )
    return false;
  const actual = await emailCodeDigest(secret, challenge);
  return timingSafeEqual(
    Buffer.from(actual, "hex"),
    Buffer.from(expectedDigest, "hex"),
  );
}
