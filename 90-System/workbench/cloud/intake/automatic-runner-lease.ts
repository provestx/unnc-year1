import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import type { Statement } from "./repository";

// Old workers do not register question-generation execution. A new empty
// registry or an expired v1 lease therefore cannot authorize the second slot.
// Keep this closed until a reviewed cutover protocol proves old executions
// drained and preserves UNKNOWN sends; no mutable setting can bypass it.
export function parallelIntakeRolloutReady(): boolean {
  return false;
}

const KEY = "automatic-upload-runner:v1";
const SECOND_KEY = "automatic-upload-runner:v1:slot:1";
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
  slot: 0 | 1 = 0,
): Promise<AutomaticRunnerLease | null> {
  if (slot === 1 && !parallelIntakeRolloutReady()) return null;
  const key = slot === 0 ? KEY : SECOND_KEY;
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(key)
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
        .bind(JSON.stringify(lease), key, row.payload)
        .run()
    : await db
        .prepare(
          "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
        )
        .bind(key, JSON.stringify(lease))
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
  const rows = await db
    .prepare("SELECT id,payload FROM workbench_snapshot WHERE id IN (?,?)")
    .bind(KEY, SECOND_KEY)
    .all<{ id: string; payload: string }>();
  if (!rows.success) throw new IntakeError("FORBIDDEN", 403);
  const matches: {
    id: string;
    payload: string;
    lease: AutomaticRunnerLease;
  }[] = [];
  try {
    for (const row of rows.results) {
      const lease = leaseSchema.parse(JSON.parse(row.payload));
      if (lease.token === token) matches.push({ ...row, lease });
    }
  } catch {
    throw new IntakeError("FORBIDDEN", 403);
  }
  if (matches.length !== 1 || Date.parse(matches[0].lease.until) <= Date.now())
    throw new IntakeError("FORBIDDEN", 403);
  return [
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=? AND julianday(json_extract(payload,'$.until'))>julianday('now')) THEN 1 ELSE 0 END",
      bindings: [matches[0].id, matches[0].payload],
    },
  ];
}

export async function releaseAutomaticRunner(
  db: D1Database,
  lease: AutomaticRunnerLease,
): Promise<void> {
  await db
    .prepare("DELETE FROM workbench_snapshot WHERE id IN (?,?) AND payload=?")
    .bind(KEY, SECOND_KEY, JSON.stringify(leaseSchema.parse(lease)))
    .run();
}
