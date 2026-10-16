// The existing ASCII alphabet is intentional; do not silently expand to Unicode.
const registration = /^[A-Za-z0-9_]{5,15}$/;
const existing = /^[A-Za-z0-9_]{1,32}$/;
const reserved = new Set([
  "admin",
  "preview",
  "personal",
  "root",
  "system",
  "release_smoke",
]);

export function normalizeUsername(value: string): string {
  // SQLite NOCASE and the login alphabet are ASCII. Unicode case folding
  // (for example Kelvin sign -> k) or Unicode whitespace trimming must never
  // turn a different spelling into an existing login identity.
  return value
    .replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function registrationUsername(value: string) {
  const usernameNormalized = normalizeUsername(value);
  if (!registration.test(value) || reserved.has(usernameNormalized))
    throw new Error("INVALID_USERNAME");
  return { usernameNormalized, usernameDisplay: value };
}

export function displayUsername(normalized: string, display: string | null) {
  if (
    !existing.test(normalized) ||
    normalized !== normalizeUsername(normalized)
  )
    throw new Error("INVALID_USERNAME_PROFILE");
  if (display === null) return normalized;
  if (!existing.test(display) || normalizeUsername(display) !== normalized)
    throw new Error("INVALID_USERNAME_PROFILE");
  return display;
}
