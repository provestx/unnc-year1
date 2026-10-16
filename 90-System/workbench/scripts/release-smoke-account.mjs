// Ephemeral ordinary account. Retain the UUID skeleton and immutable evidence;
// retire its sessions, login name and credentials without disabling any FK.
import { randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { hashPassword } from "../cloud/account-crypto.mjs";
import { requireDispatch } from "./release-backup.mjs";
export const smokeAccount = Object.freeze({ username: "release_smoke" });
export const SMOKE_KEY = "site:release-smoke";
const CREATED_KEY = "release:smoke-created";
async function setting(query, key) {
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    key,
  ]);
  return row.results?.[0]?.payload ? JSON.parse(row.results[0].payload) : null;
}
async function created(query, receipt) {
  const row = (
    await query(
      "SELECT id,username,role,created_at FROM auth_users WHERE id=?",
      [receipt.accountId],
    )
  ).results?.[0];
  if (!row) return null;
  if (
    row.role !== "user" ||
    row.created_at !== receipt.createdAt ||
    ![receipt.username, receipt.tombstone].includes(row.username)
  )
    throw new Error("Smoke creation receipt does not match the stored account");
  const privileged = await query(
    "SELECT (SELECT COUNT(*) FROM platform_owner WHERE user_id=?) + (SELECT COUNT(*) FROM account_legacy_owner_map WHERE account_id=?) + (SELECT COUNT(*) FROM platform_legacy_owner WHERE former_account_id=? OR destiny_account_id=?) + (SELECT COUNT(*) FROM account_capability_grants WHERE user_id=? AND (capability LIKE 'business:%' OR capability LIKE 'platform:%') AND revoked_at IS NULL) AS count",
    [row.id, row.id, row.id, row.id, row.id],
  );
  if (Number(privileged.results?.[0]?.count) !== 0)
    throw new Error("Smoke account has management or legacy authority");
  return row;
}
export async function cleanupSmokeAccount(query) {
  const receipt = await setting(query, CREATED_KEY);
  if (!receipt) return { status: "not-created" };
  if (
    !/^[a-f0-9-]{36}$/.test(receipt.accountId ?? "") ||
    receipt.username !== smokeAccount.username ||
    !/^smk_[a-f0-9]{11}$/.test(receipt.tombstone ?? "") ||
    !Number.isSafeInteger(receipt.createdAt)
  )
    throw new Error("Invalid trusted smoke creation receipt");
  // Registration is revoked before any further action. A TTL is crash fallback,
  // not a replacement for immediate revocation on both success and failure.
  await query(
    "DELETE FROM task_sync_state WHERE id=? AND json_extract(payload,'$.accountId')=?",
    [SMOKE_KEY, receipt.accountId],
  );
  const row = await created(query, receipt);
  if (row) {
    await query("DELETE FROM auth_sessions WHERE user_id=?", [row.id]);
    await query("DELETE FROM auth_password_reset_tokens WHERE user_id=?", [
      row.id,
    ]);
    await query(
      "INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?) ON CONFLICT(user_id) DO UPDATE SET state='deactivated',revision=excluded.revision,updated_at=excluded.updated_at",
      [row.id, randomUUID(), new Date().toISOString()],
    );
    const retiredHash = await hashPassword(
      randomBytes(32).toString("base64url"),
    );
    await query(
      "UPDATE auth_users SET username=?,password_hash=? WHERE id=? AND created_at=? AND role='user' AND username IN (?,?)",
      [
        receipt.tombstone,
        retiredHash,
        row.id,
        receipt.createdAt,
        receipt.username,
        receipt.tombstone,
      ],
    );
    await query(
      "UPDATE account_profiles SET display_username=? WHERE user_id=?",
      [receipt.tombstone, row.id],
    );
    const check = (
      await query(
        "SELECT u.username,l.state,(SELECT COUNT(*) FROM auth_sessions WHERE user_id=u.id) AS sessions,(SELECT COUNT(*) FROM auth_password_reset_tokens WHERE user_id=u.id) AS reset_tokens FROM auth_users u JOIN account_lifecycle l ON l.user_id=u.id WHERE u.id=?",
        [row.id],
      )
    ).results?.[0];
    if (
      check?.username !== receipt.tombstone ||
      check.state !== "deactivated" ||
      check.sessions !== 0 ||
      check.reset_tokens !== 0
    )
      throw new Error("Smoke retirement did not read back");
  }
  if (await setting(query, SMOKE_KEY))
    throw new Error("Smoke maintenance exception still exists");
  await query(
    "DELETE FROM task_sync_state WHERE id=? AND json_extract(payload,'$.accountId')=?",
    [CREATED_KEY, receipt.accountId],
  );
  return { status: "retired-audit-links-preserved" };
}
export async function prepareSmokeAccount(query) {
  requireDispatch();
  await cleanupSmokeAccount(query);
  const existing = await query(
    "SELECT id FROM auth_users WHERE username=? COLLATE NOCASE",
    [smokeAccount.username],
  );
  if (existing.results?.length)
    throw new Error(
      "An existing release_smoke account was not created by this workflow; no account was changed",
    );
  const id = randomUUID(),
    password = randomBytes(32).toString("base64url"),
    stamp = Date.now();
  const receipt = {
    accountId: id,
    username: smokeAccount.username,
    createdAt: stamp,
    tombstone: `smk_${randomBytes(6).toString("hex").slice(0, 11)}`,
  };
  try {
    const payload = JSON.stringify(receipt);
    await query(
      "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
      [CREATED_KEY, payload],
    );
    if (JSON.stringify(await setting(query, CREATED_KEY)) !== payload)
      throw new Error("Smoke creation receipt was not stored");
    await query(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
      [
        id,
        receipt.username,
        await hashPassword(password),
        stamp,
        `${id}@example.invalid`,
      ],
    );
    await query(
      "INSERT INTO account_profiles(user_id,display_username) VALUES(?,?)",
      [id, receipt.username],
    );
    await query(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      [
        id,
        JSON.stringify({
          today: "",
          end: "",
          week: "未登记",
          readAt: "",
          project: "发布冒烟专用账号",
          storageMode: "cloud",
          courses: [],
          questions: [],
          tasks: [],
          sessions: [],
          feedback: [],
          recordings: null,
          cloudSync: null,
          sync: {
            notionReadAt: null,
            notionComplete: true,
            notionTotal: 0,
            localAlignedAt: null,
            recordingsCheckedAt: null,
            liveConfigured: false,
            differences: 0,
          },
        }),
      ],
    );
    await created(query, receipt);
    const registration = {
      accountId: id,
      username: receipt.username,
      expiresAt: new Date(stamp + 45 * 60 * 1000).toISOString(),
    };
    await query(
      "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      [SMOKE_KEY, JSON.stringify(registration)],
    );
    if (
      JSON.stringify(await setting(query, SMOKE_KEY)) !==
      JSON.stringify(registration)
    )
      throw new Error("Smoke maintenance exception did not read back");
    return { id, username: receipt.username, password };
  } catch (cause) {
    // Includes INSERT applied / response lost before credentials can return.
    try {
      await cleanupSmokeAccount(query);
    } catch {
      throw new Error("Smoke preparation failed; cleanup=unconfirmed");
    }
    throw cause;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    const { d1 } = await import("../../cloud-backup/cloud-api.mjs");
    const { lease } = await import("../../cloud-backup/lease.mjs");
    if (process.argv[2] !== "--cleanup") throw new Error("Unsupported action");
    const query = async (...args) => {
      await lease("renew", process.env.UNNC_LEASE_OWNER);
      return d1(...args);
    };
    console.log(JSON.stringify(await cleanupSmokeAccount(query)));
  } catch {
    console.error("Smoke cleanup=unconfirmed; keep maintenance enabled");
    process.exitCode = 1;
  }
}
