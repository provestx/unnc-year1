import type { KdfReservation } from "./account-crypto.mjs";
export const RESET_TTL: number;
export function issueEmailReset(
  DB: D1Database,
  input: {
    username: string;
    email: string;
    secret: string;
    send: (message: {
      email: string;
      code: string;
      purpose: string;
    }) => Promise<void>;
    now?: number;
  },
): Promise<{ ok: true }>;
export function redeemEmailReset(
  DB: D1Database,
  input: {
    username: string;
    email: string;
    code: string;
    password: string;
    confirmPassword: string;
    secret: string;
    now?: number;
  },
  reservation?: KdfReservation,
): Promise<{ ok: true }>;
export const PROTECTED_RESET_USERNAMES: readonly string[];
export class PasswordResetError extends Error {
  status: number;
  constructor(message?: string, status?: number);
}
export type ResetAccount = {
  id: string;
  username: string;
  studentEmail: string | null;
  createdAt: number;
};
export type ResetTarget = { id: string; username: string };
export type ResetPasswordInput = ResetTarget & {
  password: string;
  confirmPassword: string;
};
type ResetClock = number | (() => number);
// Server-only metadata. Never accepted from the reset form or token holder.
export type ResetAuditContext = {
  requestId: string;
  actorId: string | null;
  grantRevision: string | null;
  authorization?: {
    sql: string;
    bindings: readonly (string | number | null)[];
  };
};
export function listResetAccounts(
  DB: D1Database,
  context?: ResetAuditContext,
): Promise<ResetAccount[]>;
export function resetPassword(
  DB: D1Database,
  input: ResetPasswordInput,
  reservation?: KdfReservation,
  context?: ResetAuditContext,
): Promise<{ ok: true }>;
export function issueResetLink(
  DB: D1Database,
  input: ResetTarget & { origin: string; now?: ResetClock },
  context?: ResetAuditContext,
): Promise<{ url: string; expiresAt: number; account: ResetTarget }>;
export function redeemResetLink(
  DB: D1Database,
  input: {
    token: string;
    password: string;
    confirmPassword: string;
    now?: ResetClock;
  },
  reservation?: KdfReservation,
  context?: ResetAuditContext,
): Promise<{ ok: true }>;
