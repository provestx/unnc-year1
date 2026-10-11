export class AccountCryptoError extends Error {
  status: number;
  constructor(message: string, status?: number);
}
export const passwordHashPattern: RegExp;
export function randomToken(): string;
export function tokenHash(value: string): Promise<string>;
export function hashPassword(password: string): Promise<string>;
export function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean>;
