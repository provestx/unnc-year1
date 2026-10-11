import { scryptAsync } from "@noble/hashes/scrypt.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { timingSafeEqual } from "node:crypto";

// Preserve the existing credential format and cost exactly.
const opts = {
  N: 32768,
  r: 8,
  p: 3,
  dkLen: 32,
  maxmem: 40 * 1024 * 1024,
  asyncTick: 10,
};
const encoder = new TextEncoder();
export const passwordHashPattern =
  /^\$scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
export class AccountCryptoError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}
export const randomToken = () =>
  bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
export async function tokenHash(value) {
  return bytesToHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
  );
}
// Share the same memory bound across login, registration and password reset.
let hashing = false;
async function derive(password, salt) {
  if (hashing) throw new AccountCryptoError("登录服务繁忙，请稍后重试", 429);
  hashing = true;
  try {
    return await scryptAsync(password, salt, opts);
  } finally {
    hashing = false;
  }
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return (
    "$scrypt$32768$8$3$" +
    bytesToHex(salt) +
    "$" +
    bytesToHex(await derive(password, salt))
  );
}
export async function verifyPassword(password, stored) {
  const match = passwordHashPattern.exec(stored);
  if (!match) throw new AccountCryptoError("账号服务暂时不可用", 503);
  return timingSafeEqual(
    await derive(password, hexToBytes(match[1])),
    hexToBytes(match[2]),
  );
}
