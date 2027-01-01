// Storage adapters are also used by offline readers without an account database.
const databases = new WeakMap<R2Bucket, D1Database>();
export function bindAccountFileWrites(bucket: R2Bucket, db: D1Database) {
  databases.set(bucket, db);
}
export async function accountFileWrite<T>(
  bucket: R2Bucket,
  owner: string,
  work: () => Promise<T>,
): Promise<T> {
  const db = databases.get(bucket);
  if (!db) return work();
  const id = crypto.randomUUID();
  const admission = await db
    .prepare(
      `INSERT INTO account_file_writes(user_id,write_id,expires_at)
    SELECT id,?,unixepoch()+3600 FROM auth_users WHERE id=? AND NOT EXISTS(
      SELECT 1 FROM account_lifecycle WHERE user_id=auth_users.id AND state!='active')`,
    )
    .bind(id, owner)
    .run();
  if (!admission.success || admission.meta.changes !== 1)
    throw Error("File write unavailable");
  try {
    return await work();
  } finally {
    await db
      .prepare("DELETE FROM account_file_writes WHERE user_id=? AND write_id=?")
      .bind(owner, id)
      .run();
  }
}
