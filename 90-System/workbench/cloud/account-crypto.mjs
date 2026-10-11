import { scryptAsync } from "@noble/hashes/scrypt.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { timingSafeEqual } from "node:crypto";

// Preserve both deployed formats; new credentials use the current format.
const KDF = {
  current: { N: 16384, r: 8, p: 5, units: 1 },
  legacy: { N: 32768, r: 8, p: 3, units: 2 },
};
const kdfPrefix = (params) => `$scrypt$${params.N}$${params.r}$${params.p}$`;
const encoder = new TextEncoder();
export const passwordHashPattern =
  /^\$scrypt\$(16384\$8\$5|32768\$8\$3)\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
export class AccountCryptoError extends Error {
  constructor(message, status = 503, busy = false) {
    super(message);
    this.status = status;
    this.busy = busy;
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
// Login, registration, direct reset and link reset share this single FIFO
// memory budget. Reserve before consuming form/rate tokens in HTTP callers.
const KDF_UNITS = 3,
  KDF_QUEUE = 12,
  KDF_WAIT_MS = 8000;
let kdfInUse = 0;
const kdfWaiting = [];
const reservations = new WeakMap();
const busyError = () =>
  new AccountCryptoError("登录人数较多，请稍后重试", 503, true);
function pumpKdf() {
  while (kdfWaiting.length && kdfInUse + kdfWaiting[0].units <= KDF_UNITS) {
    const next = kdfWaiting.shift();
    kdfInUse += next.units;
    next.grant();
  }
}
export async function kdfSlot(units) {
  if (!Number.isInteger(units) || units < 1 || units > KDF_UNITS)
    throw new AccountCryptoError("账号服务暂时不可用", 503);
  if (!kdfWaiting.length && kdfInUse + units <= KDF_UNITS) kdfInUse += units;
  else {
    if (kdfWaiting.length >= KDF_QUEUE) throw busyError();
    await new Promise((resolve, reject) => {
      const waiter = {
        units,
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        const index = kdfWaiting.indexOf(waiter);
        if (index >= 0) kdfWaiting.splice(index, 1);
        pumpKdf();
        reject(busyError());
      }, KDF_WAIT_MS);
      kdfWaiting.push(waiter);
    });
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    reservations.delete(release);
    kdfInUse -= units;
    pumpKdf();
  };
  reservations.set(release, units);
  return release;
}
export const kdfUnits = (stored) =>
  stored?.startsWith(kdfPrefix(KDF.legacy))
    ? KDF.legacy.units
    : KDF.current.units;
export const kdfNeedsUpgrade = (stored) =>
  stored.startsWith(kdfPrefix(KDF.legacy));
async function withKdf(units, reservation, operation) {
  if (reservation) {
    if ((reservations.get(reservation) || 0) < units)
      throw new AccountCryptoError("账号服务暂时不可用", 503);
    return operation();
  }
  const release = await kdfSlot(units);
  try {
    return await operation();
  } finally {
    release();
  }
}
function derive(password, salt, params) {
  return scryptAsync(password, salt, {
    N: params.N,
    r: params.r,
    p: params.p,
    dkLen: 32,
    maxmem: 40 * 1024 * 1024,
    asyncTick: 10,
  });
}
export async function hashPassword(password, reservation) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return withKdf(
    KDF.current.units,
    reservation,
    async () =>
      kdfPrefix(KDF.current) +
      bytesToHex(salt) +
      "$" +
      bytesToHex(await derive(password, salt, KDF.current)),
  );
}
export async function verifyPassword(password, stored, reservation) {
  const match = passwordHashPattern.exec(stored);
  if (!match) throw new AccountCryptoError("账号服务暂时不可用", 503);
  const params = match[1] === "16384$8$5" ? KDF.current : KDF.legacy;
  return withKdf(params.units, reservation, async () =>
    timingSafeEqual(
      await derive(password, hexToBytes(match[2]), params),
      hexToBytes(match[3]),
    ),
  );
}
