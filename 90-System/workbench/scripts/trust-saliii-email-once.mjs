// One administrator-authorized existing-account binding; never sends mail.
import { randomUUID } from "node:crypto";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
requireDispatch();
const revision = process.env.EXPECTED_RELEASE_SHA,
  leaseOwner = process.env.UNNC_LEASE_OWNER;
if (
  !/^[a-f0-9]{40}$/.test(revision ?? "") ||
  process.env.GITHUB_SHA !== revision ||
  !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
)
  throw Error("Exact source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
const receiptId = "administrator-trust-saliii-registered-email:2026-11-01";
const guard = (sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('saliii-email-guard-failed') END`,
    )
    .bind(...args);
const fence = () =>
  guard(
    "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
    [leaseOwner],
  );
const read = async () => {
  const result = await db
    .prepare(
      `SELECT u.id,u.username,u.student_email AS registered_email,v.email AS verified_email,v.revision AS verified_revision,COALESCE(l.state,'active') AS account_state
    FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id
    WHERE u.username IN ('provest','provestx','saliii') COLLATE NOCASE ORDER BY u.username COLLATE NOCASE`,
    )
    .all();
  if (
    !result.success ||
    !Array.isArray(result.results) ||
    result.results.length !== 3
  )
    throw Error("Account read unavailable");
  return result.results;
};
const existing = await db
  .prepare("SELECT payload FROM task_sync_state WHERE id=?")
  .bind(receiptId)
  .first();
if (!existing) {
  const accounts = await read();
  const owner = accounts.find((x) => x.username === "provest"),
    partner = accounts.find((x) => x.username === "provestx"),
    target = accounts.find((x) => x.username === "saliii");
  if (
    !owner ||
    !partner ||
    !target ||
    [owner, partner, target].some((x) => x.account_state !== "active") ||
    owner.registered_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    owner.verified_email !== null ||
    partner.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    partner.verified_email?.toLowerCase() !== "hmyzx13@nottingham.edu.cn" ||
    target.registered_email?.toLowerCase() !== "provestx@gmail.com" ||
    target.verified_email !== null
  )
    throw Error("Captured account binding changed; no write");
  const occupied = await db
    .prepare(
      "SELECT user_id FROM verified_account_emails WHERE email=? COLLATE NOCASE",
    )
    .bind("provestx@gmail.com")
    .all();
  if (
    !occupied.success ||
    !Array.isArray(occupied.results) ||
    occupied.results.length
  )
    throw Error("Target email occupied; no write");
  const emailRevision = randomUUID(),
    at = Date.now();
  const receipt = JSON.stringify({
    version: 1,
    kind: "administrator-trusted-saliii-registered-email",
    userId: target.id,
    email: "provestx@gmail.com",
    revision: emailRevision,
    timestamp: at,
    sourceRevision: revision,
  });
  const preconditions = accounts.map((a) =>
    guard(
      `EXISTS(SELECT 1 FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id LEFT JOIN account_lifecycle l ON l.user_id=u.id WHERE u.id=? AND u.username=? AND u.student_email IS ? AND v.email IS ? AND v.revision IS ? AND COALESCE(l.state,'active')=?)`,
      [
        a.id,
        a.username,
        a.registered_email,
        a.verified_email,
        a.verified_revision,
        a.account_state,
      ],
    ),
  );
  try {
    await db.batch([
      fence(),
      ...preconditions,
      guard(
        "NOT EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? OR email=? COLLATE NOCASE)",
        [target.id, "provestx@gmail.com"],
      ),
      db
        .prepare(
          "INSERT INTO verified_account_emails(user_id,email,revision,verified_at) VALUES(?,?,?,?)",
        )
        .bind(target.id, "provestx@gmail.com", emailRevision, at),
      db
        .prepare("INSERT INTO task_sync_state(id,payload) VALUES(?,?)")
        .bind(receiptId, receipt),
      guard(
        "EXISTS(SELECT 1 FROM verified_account_emails WHERE user_id=? AND email=? COLLATE NOCASE AND revision=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)",
        [target.id, "provestx@gmail.com", emailRevision, receiptId, receipt],
      ),
      fence(),
    ]);
  } catch {
    /* Outcome may be unknown; confirm receipt and state, never replay blindly. */
  }
}
const receiptRow = await db
  .prepare("SELECT payload FROM task_sync_state WHERE id=?")
  .bind(receiptId)
  .first();
if (!receiptRow) throw Error("Outcome not confirmed; do not replay");
const receipt = JSON.parse(receiptRow.payload);
if (
  receipt.version !== 1 ||
  receipt.kind !== "administrator-trusted-saliii-registered-email" ||
  receipt.email !== "provestx@gmail.com"
)
  throw Error("Receipt invalid");
const after = await read(),
  target = after.find((x) => x.username === "saliii");
if (
  !target ||
  target.id !== receipt.userId ||
  target.account_state !== "active" ||
  target.verified_email !== receipt.email ||
  target.verified_revision !== receipt.revision
)
  throw Error("Committed outcome readback differs");
console.log(
  JSON.stringify({
    state: "confirmed",
    source: "administrator-trusted, not email challenge",
    accounts: after.map(
      ({ username, registered_email, verified_email, account_state }) => ({
        username,
        registered_email,
        verified_email,
        account_state,
      }),
    ),
  }),
);
