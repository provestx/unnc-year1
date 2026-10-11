import type { KdfReservation } from "./account-crypto.mjs";
export const RESET_TTL: number;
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
export function listResetAccounts(DB: D1Database): Promise<ResetAccount[]>;
export function resetPassword(
  DB: D1Database,
  input: ResetPasswordInput,
  reservation?: KdfReservation,
): Promise<{ ok: true }>;
export function issueResetLink(
  DB: D1Database,
  input: ResetTarget & { origin: string; now?: ResetClock },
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
): Promise<{ ok: true }>;
