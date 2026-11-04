// One administrator-authorized migration of the captured registered accounts.
// Existing e-mail strings are treated as trusted by the administrator; this is
// not evidence that a user completed an e-mail verification challenge.
import { createHash, randomUUID } from "node:crypto";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";

requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
const leaseOwner = process.env.UNNC_LEASE_OWNER;
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
  process.env.GITHUB_SHA !== sourceRevision ||
  !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
)
  throw Error("Fixed source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
const RECEIPT = "admin-trust-existing-registration-email:2026-11-01";
const sha = (v) => createHash("sha256").update(v).digest("hex");
const query = async (sql, args = []) => {
  const result = await db
    .prepare(sql)
    .bind(...args)
    .all();
  if (result.success !== true || !Array.isArray(result.results))
    throw Error("Read unavailable");
  return result.results;
};
const guard = (sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('trusted-email-guard-failed') END`,
    )
    .bind(...args);
const fence = () =>
  guard(
    "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
    [leaseOwner],
  );
const getReceipt = async () => {
  const rows = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    RECEIPT,
  ]);
  if (rows.length > 1) throw Error("Receipt unavailable");
  if (!rows.length) return null;
  const receipt = JSON.parse(rows[0].payload);
  if (
    receipt.version !== 1 ||
    receipt.kind !== "administrator-trusted-existing-registration-email" ||
    !["frozen", "completed"].includes(receipt.phase) ||
    !Array.isArray(receipt.accounts) ||
    receipt.scopeHash !== sha(JSON.stringify(receipt.accounts))
  )
    throw Error("Receipt invalid");
  return { raw: rows[0].payload, value: receipt };
};
const emailValid = (email) => {
  if (email.length > 254) return false;
  const [local, domain, ...rest] = email.split("@");
  return (
    !!local &&
    local.length <= 64 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    !!domain &&
    rest.length === 0 &&
    domain.includes(".") &&
    domain
      .split(".")
      .every(
        (label) =>
          label.length <= 63 &&
          /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
      )
  );
};
const placeholder = (email) => {
  const domain = email.split("@")[1];
  return (
    ["example.com", "example.net", "example.org", "example.edu"].includes(
      domain,
    ) || /(?:^|\.)(?:invalid|test|example)$/.test(domain)
  );
};
const rows = async () =>
  query(`SELECT u.id,u.username,u.student_email,COALESCE(l.state,'active') AS state,
  v.email AS verified_email, v.revision AS verified_revision,
  CASE WHEN u.username='release_smoke' COLLATE NOCASE OR EXISTS(
    SELECT 1 FROM task_sync_state t WHERE t.id='release:smoke-created' AND CASE WHEN json_valid(t.payload) THEN json_extract(t.payload,'$.accountId')=u.id ELSE 0 END
  ) THEN 1 ELSE 0 END AS system_account
  FROM auth_users u LEFT JOIN account_lifecycle l ON l.user_id=u.id
  LEFT JOIN verified_account_emails v ON v.user_id=u.id ORDER BY u.id`);
const cols = await query(
  "SELECT name FROM pragma_table_info('verified_account_emails') ORDER BY cid",
);
if (
  JSON.stringify(cols.map((row) => row.name)) !==
  JSON.stringify(["user_id", "email", "revision", "verified_at"])
)
  throw Error("Verified email schema mismatch");
const indices = await query(
  "SELECT l.name AS idx,x.name AS col,x.coll AS coll FROM pragma_index_list('verified_account_emails') l JOIN pragma_index_xinfo(l.name) x WHERE l.[unique]=1 AND x.[key]=1",
);
const groups = new Map();
for (const row of indices)
  groups.set(row.idx, [...(groups.get(row.idx) ?? []), row]);
if (
  ![...groups.values()].some(
    (index) =>
      index.length === 1 &&
      index[0].col === "email" &&
      String(index[0].coll).toUpperCase() === "NOCASE",
  )
)
  throw Error("Verified email uniqueness unavailable");
let record = await getReceipt();
if (!record) {
  const input = await rows();
  const byEmail = new Map(),
    occupied = new Map();
  for (const row of input) {
    const email =
      typeof row.student_email === "string"
        ? row.student_email.trim().toLowerCase()
        : "";
    if (email) byEmail.set(email, (byEmail.get(email) ?? 0) + 1);
    if (typeof row.verified_email === "string")
      occupied.set(row.verified_email.trim().toLowerCase(), row.id);
  }
  const accounts = input.map((row) => {
    const email =
      typeof row.student_email === "string"
        ? row.student_email.trim().toLowerCase()
        : "";
    const existing =
      typeof row.verified_email === "string"
        ? row.verified_email.trim().toLowerCase()
        : "";
    let reason;
    if (row.system_account) reason = "system";
    else if (row.state !== "active") reason = "deactivated";
    else if (existing)
      reason =
        email && existing !== email
          ? "verified_binding_differs"
          : "already_verified";
    else if (!email) reason = "missing_email";
    else if (!emailValid(email)) reason = "invalid_email";
    else if (placeholder(email)) reason = "placeholder_email";
    else if ((byEmail.get(email) ?? 0) !== 1)
      reason = "shared_registration_email";
    else if (occupied.has(email)) reason = "email_verified_by_other_account";
    else reason = "eligible";
    return {
      id: row.id,
      username: row.username,
      studentEmail: row.student_email,
      state: row.state,
      verifiedEmail: row.verified_email,
      verifiedRevision: row.verified_revision,
      systemAccount: row.system_account,
      reason,
      revision: reason === "eligible" ? randomUUID() : null,
    };
  });
  const snapshot = {
    version: 1,
    kind: "administrator-trusted-existing-registration-email",
    phase: "frozen",
    sourceRevision,
    capturedAt: Date.now(),
    accounts,
    scopeHash: sha(JSON.stringify(accounts)),
  };
  const payload = JSON.stringify(snapshot);
  try {
    await db.batch([
      fence(),
      db
        .prepare(
          "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
        )
        .bind(RECEIPT, payload),
      guard("EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)", [
        RECEIPT,
        payload,
      ]),
      fence(),
    ]);
  } catch {
    /* Freeze outcome may be unknown; durable read below decides. */
  }
  record = await getReceipt();
  if (!record || record.raw !== payload)
    throw Error("Snapshot not confirmed; stop without applying");
}
const frozen = record.value;
if (frozen.phase === "completed") {
  const observed = await rows(),
    observedById = new Map(observed.map((row) => [row.id, row]));
  for (const account of frozen.accounts) {
    const row = observedById.get(account.id);
    if (!row || row.state !== account.state)
      throw Error("Completed migration account state readback differs");
    if (
      account.reason === "eligible" &&
      (row.verified_email !== account.studentEmail.trim().toLowerCase() ||
        row.verified_revision !== account.revision)
    )
      throw Error("Completed migration email readback differs");
  }
  console.log(
    JSON.stringify({
      state: "already-completed-readback-confirmed",
      scopeHash: frozen.scopeHash,
      frozenAccounts: frozen.accounts.length,
      updated: frozen.updated,
      counts: frozen.counts,
      exceptions: frozen.exceptions,
    }),
  );
  process.exit(0);
}
const current = await rows(),
  byId = new Map(current.map((row) => [row.id, row]));
const selected = frozen.accounts.filter(
  (account) => account.reason === "eligible",
);
const frozenIds = new Set(frozen.accounts.map((account) => account.id));
for (const account of frozen.accounts) {
  const row = byId.get(account.id);
  if (
    !row ||
    row.student_email !== account.studentEmail ||
    row.username !== account.username ||
    row.state !== account.state ||
    row.verified_email !== account.verifiedEmail ||
    row.verified_revision !== account.verifiedRevision ||
    row.system_account !== account.systemAccount
  )
    throw Error("Captured account state changed; no migration applied");
}
for (const row of current)
  if (
    !frozenIds.has(row.id) &&
    typeof row.student_email === "string" &&
    selected.some(
      (account) =>
        account.studentEmail.trim().toLowerCase() ===
        row.student_email.trim().toLowerCase(),
    )
  )
    throw Error("New account conflicts with captured scope");
const counts = Object.fromEntries(
  [...new Set(frozen.accounts.map((account) => account.reason))]
    .sort()
    .map((reason) => [
      reason,
      frozen.accounts.filter((account) => account.reason === reason).length,
    ]),
);
const exceptions = frozen.accounts
  .filter(
    (account) =>
      !["eligible", "already_verified", "system", "deactivated"].includes(
        account.reason,
      ),
  )
  .map(({ username, reason }) => ({ username, reason }));
const completedAt = Date.now();
const done = JSON.stringify({
  ...frozen,
  phase: "completed",
  completedAt,
  counts,
  exceptions,
  updated: selected.length,
});
const statements = [
  fence(),
  guard("EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)", [
    RECEIPT,
    record.raw,
  ]),
  guard("(SELECT COUNT(*) FROM auth_users)=?", [current.length]),
];
for (const account of frozen.accounts)
  statements.push(
    guard(
      `EXISTS(SELECT 1 FROM auth_users u LEFT JOIN account_lifecycle l ON l.user_id=u.id LEFT JOIN verified_account_emails v ON v.user_id=u.id WHERE u.id=? AND u.username=? AND u.student_email IS ? AND COALESCE(l.state,'active')=? AND v.email IS ? AND v.revision IS ?)`,
      [
        account.id,
        account.username,
        account.studentEmail,
        account.state,
        account.verifiedEmail,
        account.verifiedRevision,
      ],
    ),
  );
for (const account of selected) {
  const email = account.studentEmail.trim().toLowerCase();
  statements.push(
    guard(
      "NOT EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? OR email=? COLLATE NOCASE)",
      [account.id, email],
    ),
  );
  statements.push(
    db
      .prepare(
        "INSERT INTO verified_account_emails(user_id,email,revision,verified_at) VALUES(?,?,?,?)",
      )
      .bind(account.id, email, account.revision, completedAt),
  );
}
statements.push(
  db
    .prepare("UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?")
    .bind(done, RECEIPT, record.raw),
);
statements.push(
  guard("EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)", [
    RECEIPT,
    done,
  ]),
  fence(),
);
if (statements.length > 1000)
  throw Error(
    "Captured scope exceeds fixed batch capacity; no migration applied",
  );
try {
  await db.batch(statements);
} catch {
  /* Do not replay; confirm durable receipt and rows. */
}
const final = await getReceipt();
if (!final || final.raw !== done)
  throw Error("Migration outcome unconfirmed; do not replay");
for (const account of selected) {
  const row = await db
    .prepare(
      "SELECT email,revision,verified_at FROM verified_account_emails WHERE user_id=?",
    )
    .bind(account.id)
    .first();
  if (
    !row ||
    row.email !== account.studentEmail.trim().toLowerCase() ||
    row.revision !== account.revision ||
    row.verified_at !== completedAt
  )
    throw Error("Migration committed but readback differs");
}
const after = await rows(),
  afterById = new Map(after.map((row) => [row.id, row]));
if (
  frozen.accounts.some(
    (account) =>
      !afterById.has(account.id) ||
      afterById.get(account.id).state !== account.state,
  )
)
  throw Error("Migration committed; account state readback differs");
console.log(
  JSON.stringify({
    state: "confirmed",
    source: "administrator-trusted, not email challenge",
    scopeHash: frozen.scopeHash,
    frozenAccounts: frozen.accounts.length,
    updated: selected.length,
    counts,
    exceptions,
  }),
);
