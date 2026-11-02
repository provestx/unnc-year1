import {
  AccountCryptoError,
  hashPassword,
  verifyPassword,
  passwordHashPattern,
  randomToken,
  tokenHash,
  kdfSlot,
} from "./account-crypto.mjs";
import {
  auditColumns,
  auditInsert,
  auditRowMatches,
} from "./access/audit-events.mjs";
import {
  createEmailCode,
  emailCodeDigest,
  matchesEmailCode,
} from "./email-code-crypto.mjs";
import { EmailDefinitelyNotSent } from "./email-delivery-errors.mjs";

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
// auth_users.role deliberately remains 'user' for UUID-backed accounts. New
// privilege lives in separate trusted tables, so the legacy role alone can
// never authorize a reset. Use the same predicate at read AND final CAS.
function allowedUser(alias = "auth_users") {
  return `${alias}.role='user' AND lower(${alias}.username) NOT IN (${protectedSql})
    AND NOT EXISTS(SELECT 1 FROM platform_owner WHERE user_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM account_capability_grants
      WHERE user_id=${alias}.id AND revoked_at IS NULL
      AND capability IN ('business:manage','business:body:read','platform:admins:assign'))
    AND NOT EXISTS(SELECT 1 FROM account_legacy_owner_map WHERE account_id=${alias}.id)`;
}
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
  for (const query of [
    "SELECT token_hash FROM auth_password_reset_tokens LIMIT 0",
    "SELECT user_id,capability,revision,revoked_at FROM account_capability_grants LIMIT 0",
    "SELECT singleton,user_id,revision FROM platform_owner LIMIT 0",
    "SELECT legacy_scope,account_id,revision FROM account_legacy_owner_map LIMIT 0",
    `SELECT ${auditColumns.join(",")} FROM account_admin_audit LIMIT 0`,
  ]) {
    const result = await DB.prepare(query).all();
    if (result.success !== true || !Array.isArray(result.results))
      throw unavailable();
  }
}
async function readTarget(DB, id, username, operation) {
  target(id, username);
  operation.databaseEntered = true;
  await ensureSchema(DB);
  const user = await DB.prepare(
    `SELECT id,username,password_hash FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND ${allowedUser()}`,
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
function auditOperation(context, reason) {
  // Context is supplied only by the server caller, never a reset form field.
  // Legacy administrator and public link redemption have no UUID actor.
  return {
    requestId: context?.requestId ?? crypto.randomUUID(),
    actorId: context?.actorId ?? null,
    grantRevision: context?.grantRevision ?? null,
    reason,
    user: null,
    databaseEntered: false,
    authorization: context?.authorization,
  };
}
function auditEvent(operation, phase) {
  const user = operation.user;
  const event = {
    eventId: crypto.randomUUID(),
    requestId: operation.requestId,
    action: "password_reset",
    phase,
    actorId: operation.actorId,
    grantRevision: operation.grantRevision,
    targetOwner:
      user && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(user.id)
        ? user.id
        : null,
    targetKind: "account",
    targetId: user?.id ?? null,
    targetRevision: null,
    page: null,
    purpose: null,
    reason: operation.reason,
    createdAt: new Date().toISOString(),
  };
  auditInsert(event); // Validate before any mutation or KDF commit.
  return event;
}
function auditGate(event) {
  const insert = auditInsert(event);
  return {
    sql: `EXISTS(SELECT 1 FROM account_admin_audit WHERE ${auditColumns.map((column) => `${column} IS ?`).join(" AND ")})`,
    bindings: insert.bindings,
  };
}
function conditionalAudit(DB, event, condition, bindings) {
  const insert = auditInsert(event);
  return DB.prepare(
    `INSERT INTO account_admin_audit(${auditColumns.join(",")}) SELECT ${insert.bindings.map(() => "?").join(",")} WHERE ${condition}`,
  ).bind(...insert.bindings, ...bindings);
}
async function readAudit(DB, events) {
  for (const event of events) {
    const row = await DB.prepare(
      `SELECT ${auditColumns.join(",")} FROM account_admin_audit WHERE event_id=?`,
    )
      .bind(event.eventId)
      .first();
    if (!auditRowMatches(event, row)) throw unavailable();
  }
}
async function failedAudit(DB, operation, error) {
  // Keep the historical validation boundary: malformed input and fixed
  // protected names are rejected before touching any database. Once trusted
  // schema/target resolution starts, audit failure always fails closed.
  if (!operation.databaseEntered) return;
  const event = auditEvent(
    operation,
    error.status === 400 ? "denied" : "failed",
  );
  const insert = auditInsert(event);
  const result = await DB.prepare(insert.sql)
    .bind(...insert.bindings)
    .run();
  if (result.success !== true || Number(result.meta?.changes) !== 1)
    throw unavailable();
  await readAudit(DB, [event]);
}
function passwordGuard(user, hash, authorization) {
  return {
    sql: `EXISTS(SELECT 1 FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()})${authorization ? ` AND (${authorization.sql})` : ""}`,
    bindings: [
      user.id,
      user.username,
      hash,
      ...(authorization?.bindings ?? []),
    ],
  };
}
// D1 success=true does not mean a conditional INSERT or CAS wrote a row.
// If a target remains eligible but its approval INSERT produced zero rows,
// the audit store failed; a genuinely stale/protected target is denied.
async function checkedAuditBatch(
  DB,
  results,
  previous,
  mutationIndex,
  successIndex,
) {
  if (
    !Array.isArray(results) ||
    results.some((result) => result.success !== true)
  )
    throw unavailable();
  if (Number(results[0]?.meta?.changes) !== 1) {
    if (
      await DB.prepare(`SELECT 1 AS eligible WHERE ${previous.sql}`)
        .bind(...previous.bindings)
        .first()
    )
      throw unavailable();
    throw new PasswordResetError();
  }
  // The guarded mutation targets a unique user or token. D1 counts rows
  // deleted by the code-invalidation trigger as well as the target update.
  if (!(Number(results[mutationIndex]?.meta?.changes) >= 1))
    throw new PasswordResetError();
  if (Number(results[successIndex]?.meta?.changes) !== 1) throw unavailable();
}
function completionAssertion(
  DB,
  user,
  mutationCondition,
  mutationBindings,
  approved,
  succeeded,
  incompleteRevocation,
  revocationBindings,
) {
  const approval = auditGate(approved),
    completion = auditGate(succeeded);
  // A successful mutation with a silently ignored completion audit or
  // incomplete session/ticket revocation must abort the atomic batch.
  // auth_users.id is an existing PRIMARY KEY: this
  // conditional duplicate can only raise a constraint, never create a user.
  // It is gated by THIS random approval and THIS replacement/ticket, so a
  // failed CAS cannot disturb another reset or any older successful audit.
  return DB.prepare(
    `INSERT INTO auth_users(id,username,password_hash,role,created_at)
     SELECT id,username,password_hash,role,created_at FROM auth_users
     WHERE id=? AND ${approval.sql} AND ${mutationCondition}
     AND (NOT ${completion.sql} OR (${incompleteRevocation}))`,
  ).bind(
    user.id,
    ...approval.bindings,
    ...mutationBindings,
    ...completion.bindings,
    ...revocationBindings,
  );
}
function revokeStatements(DB, user, newHash) {
  const guard = `EXISTS(SELECT 1 FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()})`;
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
async function listAccounts(DB, context) {
  await ensureSchema(DB);
  const result = await DB.prepare(
    `SELECT id,username,student_email AS studentEmail,created_at AS createdAt FROM auth_users WHERE ${allowedUser()}${context?.authorization ? ` AND (${context.authorization.sql})` : ""} ORDER BY username COLLATE NOCASE,id`,
  )
    .bind(...(context?.authorization?.bindings ?? []))
    .all();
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
  operation,
) {
  const user = await readTarget(DB, id, username, operation);
  operation.user = user;
  const approved = auditEvent(operation, "approved"),
    succeeded = auditEvent(operation, "succeeded"),
    approval = auditGate(approved),
    previous = passwordGuard(user, user.password_hash, operation.authorization);
  const newHash = await replacement(
    password,
    confirmPassword,
    user.password_hash,
    reservation,
  );
  // D1 batch is an atomic transaction. Every subsequent delete is conditional
  // on THIS random replacement having won the compare-and-swap.
  const result = await DB.batch([
    conditionalAudit(DB, approved, previous.sql, previous.bindings),
    DB.prepare(
      `UPDATE auth_users SET password_hash=? WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()} AND ${approval.sql}`,
    ).bind(
      newHash,
      user.id,
      user.username,
      user.password_hash,
      ...approval.bindings,
    ),
    ...revokeStatements(DB, user, newHash),
    conditionalAudit(
      DB,
      succeeded,
      passwordGuard(user, newHash).sql,
      passwordGuard(user, newHash).bindings,
    ),
    completionAssertion(
      DB,
      user,
      "password_hash=?",
      [newHash],
      approved,
      succeeded,
      "EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?) OR EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?)",
      [user.id, user.id],
    ),
  ]);
  await checkedAuditBatch(DB, result, previous, 1, 4);
  await readAudit(DB, [approved, succeeded]);
  return { ok: true };
}
async function createResetLink(DB, { id, username, origin, now }, operation) {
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
  const user = await readTarget(DB, id, username, operation);
  operation.user = user;
  const approved = auditEvent(operation, "approved"),
    succeeded = auditEvent(operation, "succeeded"),
    approval = auditGate(approved),
    previous = passwordGuard(user, user.password_hash, operation.authorization);
  const token = randomToken(),
    digest = await tokenHash(token),
    createdAt = clock(now),
    expiresAt = createdAt + RESET_TTL;
  const result = await DB.batch([
    conditionalAudit(DB, approved, previous.sql, previous.bindings),
    DB.prepare(
      `INSERT INTO auth_password_reset_tokens(token_hash,user_id,created_at,expires_at) SELECT ?,id,?,? FROM auth_users WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()} AND ${approval.sql}`,
    ).bind(
      digest,
      createdAt,
      expiresAt,
      user.id,
      user.username,
      user.password_hash,
      ...approval.bindings,
    ),
    // Failed CAS must not invalidate an earlier valid link.
    DB.prepare(
      "DELETE FROM auth_password_reset_tokens WHERE user_id=? AND token_hash<>? AND EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=?)",
    ).bind(user.id, digest, digest, user.id),
    conditionalAudit(
      DB,
      succeeded,
      "EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=?)",
      [digest, user.id],
    ),
    completionAssertion(
      DB,
      user,
      "EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=?)",
      [digest, user.id],
      approved,
      succeeded,
      "EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=? AND token_hash<>?)",
      [user.id, digest],
    ),
  ]);
  await checkedAuditBatch(DB, result, previous, 1, 3);
  await readAudit(DB, [approved, succeeded]);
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
  operation,
) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    throw new PasswordResetError();
  passwords(password, confirmPassword);
  operation.databaseEntered = true;
  await ensureSchema(DB);
  const digest = await tokenHash(token),
    observedAt = clock(now);
  const user = await DB.prepare(
    `SELECT u.id,u.username,u.password_hash FROM auth_password_reset_tokens t JOIN auth_users u ON u.id=t.user_id WHERE t.token_hash=? AND t.created_at<=? AND t.expires_at>? AND t.expires_at<=t.created_at+? AND ${allowedUser("u")}`,
  )
    .bind(digest, observedAt, observedAt, RESET_TTL)
    .first();
  if (!user || !passwordHashPattern.test(user.password_hash))
    throw new PasswordResetError();
  operation.user = user;
  const approved = auditEvent(operation, "approved"),
    succeeded = auditEvent(operation, "succeeded"),
    approval = auditGate(approved);
  const newHash = await replacement(
    password,
    confirmPassword,
    user.password_hash,
    reservation,
  );
  // Recheck expiry AFTER both KDFs and atomically consume the link with the
  // replacement. A second request or a reset racing this one cannot win.
  const consumedAt = clock(now);
  const previous = passwordGuard(user, user.password_hash);
  const ticket = {
    sql: "EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE token_hash=? AND user_id=? AND created_at<=? AND expires_at>? AND expires_at<=created_at+?)",
    bindings: [digest, user.id, consumedAt, consumedAt, RESET_TTL],
  };
  const eligible = {
    sql: `${previous.sql} AND ${ticket.sql}`,
    bindings: [...previous.bindings, ...ticket.bindings],
  };
  const result = await DB.batch([
    conditionalAudit(DB, approved, eligible.sql, eligible.bindings),
    DB.prepare(
      `UPDATE auth_users SET password_hash=? WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()} AND ${ticket.sql} AND ${approval.sql}`,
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
      ...approval.bindings,
    ),
    ...revokeStatements(DB, user, newHash),
    conditionalAudit(
      DB,
      succeeded,
      passwordGuard(user, newHash).sql,
      passwordGuard(user, newHash).bindings,
    ),
    completionAssertion(
      DB,
      user,
      "password_hash=?",
      [newHash],
      approved,
      succeeded,
      "EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?) OR EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?)",
      [user.id, user.id],
    ),
  ]);
  await checkedAuditBatch(DB, result, eligible, 1, 4);
  await readAudit(DB, [approved, succeeded]);
  return { ok: true };
}

// Candidate service only. HTTP caller must enforce CSRF, anti-enumeration and
// independent IP/account/email limits. Never pass client-controlled authority.
async function createEmailReset(DB, { email, secret, send, now }) {
  const at = clock(now);
  if (
    typeof email !== "string" ||
    !email.trim() ||
    email.length > 254 ||
    typeof send !== "function"
  )
    throw new PasswordResetError();
  // Validate key even for a nonexistent account so a missing configuration is
  // an availability error independent of account existence.
  const probe = {
    challengeId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    emailRevision: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    purpose: "reset-password",
    code: "000000",
  };
  await emailCodeDigest(secret, probe);
  const user = await DB.prepare(
    `SELECT u.id,u.username,u.password_hash,e.email,e.revision FROM auth_users u
    JOIN verified_account_emails e ON e.user_id=u.id WHERE e.email=? COLLATE NOCASE
    AND NOT EXISTS(SELECT 1 FROM verified_account_emails other WHERE other.email=e.email COLLATE NOCASE AND other.user_id<>u.id)
    AND NOT EXISTS(SELECT 1 FROM account_lifecycle l WHERE l.user_id=u.id AND l.state!='active') AND ${allowedUser("u")}`,
  )
    .bind(email.trim())
    .first();
  if (!user) return { ok: true };
  const id = crypto.randomUUID(),
    code = createEmailCode();
  const digest = await emailCodeDigest(secret, {
    challengeId: id,
    userId: user.id,
    emailRevision: user.revision,
    purpose: "reset-password",
    code,
  });
  const result = await DB.prepare(
    `INSERT INTO email_verification_challenges
    (id,user_id,purpose,email,email_revision,password_snapshot,code_digest,created_at,expires_at)
    SELECT ?,u.id,'reset-password',e.email,e.revision,u.password_hash,?,?,? FROM auth_users u JOIN verified_account_emails e ON e.user_id=u.id
    WHERE u.id=? AND u.password_hash=? AND e.revision=? AND ${allowedUser("u")}
    AND NOT EXISTS(SELECT 1 FROM verified_account_emails other WHERE other.email=e.email COLLATE NOCASE AND other.user_id<>u.id)
    AND NOT EXISTS(SELECT 1 FROM account_lifecycle l WHERE l.user_id=u.id AND l.state!='active')
    ON CONFLICT(user_id,purpose) DO UPDATE SET id=excluded.id,email=excluded.email,email_revision=excluded.email_revision,
      previous_revision=NULL,session_hash=NULL,password_snapshot=excluded.password_snapshot,code_digest=excluded.code_digest,created_at=excluded.created_at,expires_at=excluded.expires_at,attempts=0
    WHERE email_verification_challenges.created_at<=excluded.created_at-60000 RETURNING id`,
  )
    .bind(
      id,
      digest,
      at,
      at + 600000,
      user.id,
      user.password_hash,
      user.revision,
    )
    .all();
  if (result.success !== true || !Array.isArray(result.results))
    throw unavailable();
  if (result.results.length === 1) {
    try {
      await send({ email: user.email, code, purpose: "reset-password" });
    } catch (error) {
      if (error instanceof EmailDefinitelyNotSent) {
        try {
          await DB.prepare(
            "DELETE FROM email_verification_challenges WHERE id=? AND user_id=?",
          )
            .bind(id, user.id)
            .run();
        } catch {
          /* Unknown delete outcome; do not retry. */
        }
      }
      /* Other outcomes are unknown; do not resend automatically. */
    }
  }
  return { ok: true };
}

async function consumeEmailReset(
  DB,
  { email, code, password, confirmPassword, secret, now },
  reservation,
  operation,
) {
  passwords(password, confirmPassword);
  if (typeof email !== "string" || !email.trim() || email.length > 254)
    throw new PasswordResetError();
  const at = clock(now);
  operation.databaseEntered = true;
  await ensureSchema(DB);
  const row = await DB.prepare(
    `SELECT u.id,u.username,u.password_hash,c.id challenge_id,c.code_digest,c.email_revision
    FROM auth_users u JOIN verified_account_emails e ON e.user_id=u.id JOIN email_verification_challenges c
    ON c.user_id=u.id AND c.purpose='reset-password' AND c.email_revision=e.revision AND c.email=e.email COLLATE NOCASE
    WHERE e.email=? COLLATE NOCASE AND c.password_snapshot=u.password_hash AND c.created_at<=? AND c.expires_at>? AND c.attempts<5 AND ${allowedUser("u")}
    AND NOT EXISTS(SELECT 1 FROM verified_account_emails other WHERE other.email=e.email COLLATE NOCASE AND other.user_id<>u.id)
    AND NOT EXISTS(SELECT 1 FROM account_lifecycle l WHERE l.user_id=u.id AND l.state!='active')`,
  )
    .bind(email.trim(), at, at)
    .first();
  if (!row) throw new PasswordResetError();
  operation.user = row;
  const attempt = await DB.prepare(
    `UPDATE email_verification_challenges SET attempts=attempts+1 WHERE id=? AND expires_at>? AND attempts<5 RETURNING id`,
  )
    .bind(row.challenge_id, at)
    .all();
  if (
    attempt.success !== true ||
    attempt.results?.length !== 1 ||
    !(await matchesEmailCode(
      secret,
      {
        challengeId: row.challenge_id,
        userId: row.id,
        emailRevision: row.email_revision,
        purpose: "reset-password",
        code,
      },
      row.code_digest,
    ))
  )
    throw new PasswordResetError();
  const approved = auditEvent(operation, "approved"),
    succeeded = auditEvent(operation, "succeeded"),
    approval = auditGate(approved);
  const newHash = await replacement(
    password,
    confirmPassword,
    row.password_hash,
    reservation,
  );
  const consumedAt = clock(now),
    previous = passwordGuard(row, row.password_hash);
  const ticket = {
    sql: `EXISTS(SELECT 1 FROM email_verification_challenges c JOIN verified_account_emails e ON e.user_id=c.user_id AND e.revision=c.email_revision AND e.email=c.email COLLATE NOCASE WHERE c.id=? AND c.user_id=? AND c.purpose='reset-password' AND c.code_digest=? AND c.created_at<=? AND c.expires_at>MAX(?,(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))) AND c.attempts<=5 AND NOT EXISTS(SELECT 1 FROM verified_account_emails other WHERE other.email=e.email COLLATE NOCASE AND other.user_id<>c.user_id) AND NOT EXISTS(SELECT 1 FROM account_lifecycle l WHERE l.user_id=c.user_id AND l.state!='active'))`,
    bindings: [
      row.challenge_id,
      row.id,
      row.code_digest,
      consumedAt,
      consumedAt,
    ],
  };
  const eligible = {
    sql: `${previous.sql} AND ${ticket.sql}`,
    bindings: [...previous.bindings, ...ticket.bindings],
  };
  const results = await DB.batch([
    conditionalAudit(DB, approved, eligible.sql, eligible.bindings),
    DB.prepare(
      `UPDATE auth_users SET password_hash=? WHERE id=? AND username=? COLLATE BINARY AND password_hash=? AND ${allowedUser()} AND ${ticket.sql} AND ${approval.sql}`,
    ).bind(
      newHash,
      row.id,
      row.username,
      row.password_hash,
      ...ticket.bindings,
      ...approval.bindings,
    ),
    ...revokeStatements(DB, row, newHash),
    DB.prepare(
      `DELETE FROM email_verification_challenges WHERE user_id=? AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND password_hash=?)`,
    ).bind(row.id, row.id, newHash),
    conditionalAudit(
      DB,
      succeeded,
      passwordGuard(row, newHash).sql,
      passwordGuard(row, newHash).bindings,
    ),
    completionAssertion(
      DB,
      row,
      "password_hash=?",
      [newHash],
      approved,
      succeeded,
      "EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=?) OR EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?) OR EXISTS(SELECT 1 FROM email_verification_challenges WHERE user_id=?)",
      [row.id, row.id, row.id],
    ),
  ]);
  await checkedAuditBatch(DB, results, eligible, 1, 5);
  await readAudit(DB, [approved, succeeded]);
  return { ok: true };
}
// SQL drivers can include statement text in exceptions. Only safe, controlled
// messages cross this boundary; callers must never log raw credential inputs.
async function safeOperation(operation, onFailure) {
  try {
    return await operation();
  } catch (error) {
    if (onFailure) {
      try {
        await onFailure(error);
      } catch {
        throw unavailable();
      }
    }
    if (
      error instanceof PasswordResetError ||
      error instanceof AccountCryptoError
    )
      throw error;
    throw unavailable();
  }
}
export const listResetAccounts = (DB, context) =>
  safeOperation(() => listAccounts(DB, context));
export const issueEmailReset = (DB, input) =>
  safeOperation(() => createEmailReset(DB, input));
export const redeemEmailReset = (DB, input, reservation) => {
  const operation = auditOperation(undefined, "RESET_EMAIL_REDEEM");
  return safeOperation(
    () =>
      resetSlot(reservation, (slot) =>
        consumeEmailReset(DB, input, slot, operation),
      ),
    (error) => failedAudit(DB, operation, error),
  );
};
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
export const resetPassword = (DB, input, reservation, context) => {
  const operation = auditOperation(context, "RESET_DIRECT");
  return safeOperation(
    () =>
      resetSlot(reservation, (slot) =>
        replacePassword(DB, input, slot, operation),
      ),
    (error) => failedAudit(DB, operation, error),
  );
};
export const issueResetLink = (DB, input, context) => {
  const operation = auditOperation(context, "RESET_LINK_ISSUE");
  return safeOperation(
    () => createResetLink(DB, input, operation),
    (error) => failedAudit(DB, operation, error),
  );
};
export const redeemResetLink = (DB, input, reservation, context) => {
  const operation = auditOperation(context, "RESET_LINK_REDEEM");
  return safeOperation(
    () =>
      resetSlot(reservation, (slot) =>
        consumeResetLink(DB, input, slot, operation),
      ),
    (error) => failedAudit(DB, operation, error),
  );
};
