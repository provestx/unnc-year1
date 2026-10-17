import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import type { Statement } from "./repository";

const KEY = "automatic-upload-runner:v1";
const leaseSchema = z
  .object({
    schemaVersion: z.literal("automatic-upload-runner-v1"),
    token: uuid,
    until: z.string().datetime({ offset: true }),
  })
  .strict();
export type AutomaticRunnerLease = z.infer<typeof leaseSchema>;

export async function acquireAutomaticRunner(
  db: D1Database,
  now = new Date(),
): Promise<AutomaticRunnerLease | null> {
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(KEY)
    .first<{ payload: string }>();
  if (row) {
    let current: AutomaticRunnerLease;
    try {
      current = leaseSchema.parse(JSON.parse(row.payload));
    } catch {
      throw new IntakeError("UNAVAILABLE", 503);
    }
    if (Date.parse(current.until) > now.getTime()) return null;
  }
  const lease: AutomaticRunnerLease = {
    schemaVersion: "automatic-upload-runner-v1",
    token: crypto.randomUUID(),
    until: new Date(now.getTime() + 300000).toISOString(),
  };
  const result = row
    ? await db
        .prepare(
          "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
        )
        .bind(JSON.stringify(lease), KEY, row.payload)
        .run()
    : await db
        .prepare(
          "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
        )
        .bind(KEY, JSON.stringify(lease))
        .run();
  if (!result.success || !Number.isInteger(result.meta.changes))
    throw new IntakeError("UNAVAILABLE", 503);
  return result.meta.changes === 1 ? lease : null;
}

export async function automaticRunnerChecks(
  db: D1Database,
  token: string,
): Promise<readonly Statement[]> {
  if (!uuid.safeParse(token).success) throw new IntakeError("FORBIDDEN", 403);
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(KEY)
    .first<{ payload: string }>();
  let lease: AutomaticRunnerLease;
  try {
    lease = leaseSchema.parse(JSON.parse(row?.payload ?? "null"));
  } catch {
    throw new IntakeError("FORBIDDEN", 403);
  }
  if (lease.token !== token || Date.parse(lease.until) <= Date.now())
    throw new IntakeError("FORBIDDEN", 403);
  return [
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=? AND julianday(json_extract(payload,'$.until'))>julianday('now')) THEN 1 ELSE 0 END",
      bindings: [KEY, row!.payload],
    },
  ];
}

export async function releaseAutomaticRunner(
  db: D1Database,
  lease: AutomaticRunnerLease,
): Promise<void> {
  await db
    .prepare("DELETE FROM workbench_snapshot WHERE id=? AND payload=?")
    .bind(KEY, JSON.stringify(leaseSchema.parse(lease)))
    .run();
}
