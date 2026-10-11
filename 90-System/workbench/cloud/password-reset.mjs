import {
  AccountCryptoError,
  hashPassword,
  verifyPassword,
  passwordHashPattern,
  randomToken,
  tokenHash,
  kdfSlot,
} from "./account-crypto.mjs";

export const RESET_TTL = 15 * 60 * 1000;
// The single list of accounts that reset links and admin resets must never
// touch. The admin page and the local CLI import it; SQL is built from it.
export const PROTECTED_RESET_USERNAMES = Object.freeze([
  "provest",
  "destiny",
  "destinyrr",
  "admin",
  "preview",
  "personal",
  "root",
  "system",
]);
const protectedSql = PROTECTED_RESET_USERNAMES.map((n) => `'${n}'`).join(",");
const allowedUser = `role='user' AND lower(username) NOT IN (${protectedSql})`;
const protectedNames = new Set(PROTECTED_RESET_USERNAMES);
export class PasswordResetError extends Error {
  constructor(
    message = "无法重置，请重新核对账号或向管理员申请新链接",
    status = 400,
  ) {
    super(message);
    this.status = status;
  }
}
function unavailable() {
  return new PasswordResetError("重置服务暂时不可用，请稍后重试", 503);
}
function clock(now) {
  const value = typeof now === "function" ? now() : (now ?? Date.now());
  if (!Number.isSafeInteger(value) || value < 0) throw unavailable();
  return value;
}
function target(id, username) {
  if (
    typeof id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
    typeof username !== "string" ||
    !/^[a-z0-9_]{1,32}$/.test(username) ||
    protectedNames.has(username.toLowerCase())
  )
    throw new PasswordResetError();
}
function passwords(password, confirmPassword) {
  if (
    typeof password !== "string" ||
    typeof confirmPassword !== "string" ||
    /[^\x20-\x7e]/.test(password) ||
    password.length < 8 ||
    password.length > 128 ||
    password !== confirmPassword
  )
    throw new PasswordResetError(
      "密码须为 8–128 个英文、数字或半角符号，且两次输入一致",
    );
}
async function ensureSchema(DB) {
  const result = await DB.prepare(
    "SELECT token_hash FROM auth_password_reset_tokens LIMIT 0",
  ).all();
  if (result.success !== true || !Array.isArray(result.results))
    throw unavailable();
}
async function readTarget(DB, id, username) {
  target(id, username);
  await ensureSchema(DB);
  const user = await DB.prepare(
    `SELECT id,username,password_hash FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND ${allowedUser}`,
  )
    .bind(id, username)
    .first();
  if (!user || !passwordHashPattern.test(user.password_hash))
    throw new PasswordResetError();
  return user;
}
async function replacement(password, confirmPassword, previous, reservation) {
  passwords(password, confirmPassword);
  const value = await hashPassword(password, reservation);
  // Validate the new credential before entering the transaction. Never blank
  // the old hash, even temporarily; failed derivations leave it unchanged.
  if (
    !passwordHashPattern.test(value) ||
    value === previous ||
    !(await verifyPassword(password, value, reservation))
  )
    throw unavailable();
  return value;
}
function checkedBatch(results, firstChanges = 1) {
  if (!Array.isArray(results) || results.some((r) => r.success !== true))
    throw unavailable();
  if (Number(results[0]?.meta?.changes) !== firstChanges)
    throw new PasswordResetError();
}
function revokeStatements(DB, user, newHash) {
  const guard = `EXISTS(SELECT 1 FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser})`;
  return [
    DB.prepare(`DELETE FROM auth_sessions WHERE user_id=? AND ${guard}`).bind(
      user.id,
      user.id,
      user.username,
      newHash,
    ),
    DB.prepare(
      `DELETE FROM auth_password_reset_tokens WHERE user_id=? AND ${guard}`,
    ).bind(user.id, user.id, user.username, newHash),
  ];
}
async function listAccounts(DB) {
  await ensureSchema(DB);
  const result = await DB.prepare(
    `SELECT id,username,student_email AS studentEmail,created_at AS createdAt FROM auth_users WHERE ${allowedUser} ORDER BY username COLLATE NOCASE,id`,
  ).all();
  if (result.success !== true || !Array.isArray(result.results))
    throw unavailable();
  return result.results.filter(
    (user) =>
      typeof user.id === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(user.id) &&
      typeof user.username === "string" &&
      /^[a-z0-9_]{1,32}$/.test(user.username),
  );
}
async function replacePassword(
  DB,
  { id, username, password, confirmPassword },
  reservation,
) {
  const user = await readTarget(DB, id, username);
  const newHash = await replacement(
    password,
    confirmPassword,
    user.password_hash,
    reservation,
  );
  // D1 batch is an atomic transaction. Every subsequent delete is conditional
  // on THIS random replacement having won the compare-and-swap.
  const result = await DB.batch([
    DB.prepare(
      `UPDATE auth_users SET password_hash=? WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser}`,
    ).bind(newHash, user.id, user.username, user.password_hash),
    ...revokeStatements(DB, user, newHash),
  ]);
  checkedBatch(result);
  return { ok: true };
}
async function createResetLink(DB, { id, username, origin, now }) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ))
  )
    throw new PasswordResetError("链接来源无效");
  const user = await readTarget(DB, id, username);
  const token = randomToken(),
    digest = await tokenHash(token),
    createdAt = clock(now),
    expiresAt = createdAt + RESET_TTL;
  const result = await DB.batch([
    DB.prepare(
      `INSERT INTO auth_password_reset_tokens(token_hash,user_id,created_at,expires_at) SELECT ?,id,?,? FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser}`,
    ).bind(
      digest,
      createdAt,
      expiresAt,
      user.id,
      user.username,
      user.password_hash,
    ),
    // Failed CAS must not invalidate an earlier valid link.
    DB.prepare(
      "DELETE FROM auth_password_reset_tokens WHERE user_id=? AND token_hash<>? AND EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=?)",
    ).bind(user.id, digest, digest, user.id),
  ]);
  checkedBatch(result);
  return {
    url: origin + "/auth/reset#token=" + token,
    expiresAt,
    account: { id: user.id, username: user.username },
  };
}
async function consumeResetLink(
  DB,
  { token, password, confirmPassword, now },
  reservation,
) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    throw new PasswordResetError();
  passwords(password, confirmPassword);
  await ensureSchema(DB);
  const digest = await tokenHash(token),
    observedAt = clock(now);
  const user = await DB.prepare(
    `SELECT u.id,u.username,u.password_hash FROM auth_password_reset_tokens t JOIN auth_users u ON u.id=t.user_id WHERE t.token_hash=? AND t.created_at<=? AND t.expires_at>? AND t.expires_at<=t.created_at+? AND u.role='user' AND lower(u.username) NOT IN (${protectedSql})`,
  )
    .bind(digest, observedAt, observedAt, RESET_TTL)
    .first();
  if (!user || !passwordHashPattern.test(user.password_hash))
    throw new PasswordResetError();
  const newHash = await replacement(
    password,
    confirmPassword,
    user.password_hash,
    reservation,
  );
  // Recheck expiry AFTER both KDFs and atomically consume the link with the
  // replacement. A second request or a reset racing this one cannot win.
  const consumedAt = clock(now);
  const result = await DB.batch([
    DB.prepare(
      `UPDATE auth_users SET password_hash=? WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser} AND EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=? AND created_at<=? AND expires_at>? AND expires_at<=created_at+?)`,
    ).bind(
      newHash,
      user.id,
      user.username,
      user.password_hash,
      digest,
      user.id,
      consumedAt,
      consumedAt,
      RESET_TTL,
    ),
    ...revokeStatements(DB, user, newHash),
  ]);
  checkedBatch(result);
  return { ok: true };
}
// SQL drivers can include statement text in exceptions. Only safe, controlled
// messages cross this boundary; callers must never log raw credential inputs.
async function safeOperation(operation) {
  try {
    return await operation();
  } catch (error) {
    if (
      error instanceof PasswordResetError ||
      error instanceof AccountCryptoError
    )
      throw error;
    throw unavailable();
  }
}
export const listResetAccounts = (DB) => safeOperation(() => listAccounts(DB));
async function resetSlot(reservation, operation) {
  if (reservation) return operation(reservation);
  // New reset credentials always use the current one-unit format. Hold the
  // slot through generation, validation and commit; do not re-enter the queue.
  const release = await kdfSlot(1);
  try {
    return await operation(release);
  } finally {
    release();
  }
}
export const resetPassword = (DB, input, reservation) =>
  safeOperation(() =>
    resetSlot(reservation, (slot) => replacePassword(DB, input, slot)),
  );
export const issueResetLink = (DB, input) =>
  safeOperation(() => createResetLink(DB, input));
export const redeemResetLink = (DB, input, reservation) =>
  safeOperation(() =>
    resetSlot(reservation, (slot) => consumeResetLink(DB, input, slot)),
  );
