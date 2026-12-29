import { legacySender, primarySender } from "../lib/study-sites.mjs";
import { localEmailMock } from "./local-email-mock";

type EmailMessage = { email: string; code: string; purpose: string };
type SendBinding = {
  send(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<unknown>;
};
export type EmailSenderEnv = {
  ACCOUNT_PREVIEW?: string;
  EMAIL_VERIFICATION_PREVIEW?: string;
  EMAIL_VERIFICATION_ENABLED?: string;
  EMAIL_CODE_SECRET?: string;
  EMAIL_FROM?: string;
  EMAIL?: SendBinding;
};

// Server configuration alone enables production. Missing bindings or secrets
// keep the feature unavailable. Never log codes, recipients or provider errors.
export function emailSender(env: EmailSenderEnv, request: Request) {
  const local = localEmailMock(env, request);
  if (local) return local;
  if (
    env.ACCOUNT_PREVIEW === "isolated-local" ||
    env.EMAIL_VERIFICATION_ENABLED !== "true" ||
    typeof env.EMAIL_CODE_SECRET !== "string" ||
    new TextEncoder().encode(env.EMAIL_CODE_SECRET).length < 32 ||
    env.EMAIL_CODE_SECRET.startsWith("synthetic-") ||
    typeof env.EMAIL_FROM !== "string" ||
    (env.EMAIL_FROM !== legacySender && env.EMAIL_FROM !== primarySender) ||
    typeof env.EMAIL?.send !== "function"
  )
    return null;
  const sender = env.EMAIL,
    from = env.EMAIL_FROM,
    secret = env.EMAIL_CODE_SECRET;
  return {
    secret,
    async send(message: EmailMessage) {
      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.email) ||
        message.email.length > 254 ||
        !/^\d{6}$/.test(message.code) ||
        !["bind-email", "reset-password"].includes(message.purpose)
      )
        throw new Error("Invalid email request");
      const purpose =
        message.purpose === "bind-email" ? "验证邮箱" : "重置密码";
      await sender.send({
        from,
        to: message.email,
        subject: `SaliStudy ${purpose}验证码`,
        text: `您的${purpose}验证码是 ${message.code}，10 分钟内有效。请勿将验证码告知他人。`,
      });
    },
  };
}

// A claimed invitation remains restricted even if sending is later disabled.
// Before migration the table is absent, preserving the existing account flow.
const invitationSchema = new WeakMap<object, boolean>();
export async function hasEmailInvitationSchema(db: D1Database) {
  const known = invitationSchema.get(db);
  if (known) return true;
  const row = await db
    .prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='registration_email_invites'",
    )
    .first<{ present: number }>();
  const present = row?.present === 1;
  if (present) invitationSchema.set(db, true);
  return present;
}
