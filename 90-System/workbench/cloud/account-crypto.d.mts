export class AccountCryptoError extends Error {
  status: number;
  busy: boolean;
  constructor(message: string, status?: number, busy?: boolean);
}
export type KdfReservation = () => void;
export function kdfSlot(units: number): Promise<KdfReservation>;
export function kdfUnits(stored: string | undefined): number;
export function kdfNeedsUpgrade(stored: string): boolean;
export const passwordHashPattern: RegExp;
export function randomToken(): string;
export function tokenHash(value: string): Promise<string>;
export function hashPassword(
  password: string,
  reservation?: KdfReservation,
): Promise<string>;
export function verifyPassword(
  password: string,
  stored: string,
  reservation?: KdfReservation,
): Promise<boolean>;
