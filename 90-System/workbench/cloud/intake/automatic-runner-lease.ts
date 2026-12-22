import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import type { Statement } from "./repository";
import { verifiedDispatchFence } from "./dispatch-cutover";

// Old workers do not register question-generation execution. A new empty
// registry or an expired v1 lease therefore cannot authorize the second slot.
// Keep this closed until a reviewed cutover protocol proves old executions
// drained and preserves UNKNOWN sends; no mutable setting can bypass it.
export function parallelIntakeRolloutReady(): boolean {
  return false;
}
export async function parallelIntakeReady(db: D1Database): Promise<boolean> {
  return parallelIntakeRolloutReady() || verifiedDispatchFence(db);
}

const KEY = "automatic-upload-runner:v1";
const SECOND_KEY = "automatic-upload-runner:v1:slot:1";
export const AUTOMATIC_TASK_LEASE_PREFIX = "automatic-upload-task:v1:";
export const AUTOMATIC_TASK_BACKOFF_PREFIX = "automatic-upload-backoff:v1:";
// Each task runs in its own Durable Object isolate. 24 concurrent tasks leave
// headroom for Browser Rendering, D1 write rate and the ¥10/day model cap
// while letting several accounts keep multiple files moving.
export const AUTOMATIC_TASK_CONCURRENCY = 24;
// Reserve room for other owners even when many scoped Durable Objects wake
// together, outside the round-robin candidate query. Excess work stays queued.
const PER_OWNER_TASKS = 6;
export const AUTOMATIC_TASK_LEASE_MS = 300000;
// A parse round that saves no new pages or visuals counts as a stall.
// Six empty rounds with backoff still finish within about half an hour.
export const AUTOMATIC_TASK_STALL_LIMIT = 6;
const backoffSchema = z
  .object({
    schemaVersion: z.literal("automatic-upload-backoff-v1"),
    stalls: z.number().int().min(1).max(32),
    until: z.string().datetime({ offset: true }),
  })
  .strict();
const leaseSchema = z
  .object({
    schemaVersion: z.literal("automatic-upload-runner-v1"),
    token: uuid,
    until: z.string().datetime({ offset: true }),
    parentToken: uuid.optional(),
  })
  .strict();
export type AutomaticRunnerLease = z.infer<typeof leaseSchema>;
// One parse or model step may use the full 120-second service timeout.
// Leave an additional 30 seconds for guards and recording its result.
export const SECONDARY_MIN_WORK_WINDOW_MS = 150000;
export const ARCHIVE_MIN_WORK_WINDOW_MS = 8_000;
export const PARSE_MIN_WORK_WINDOW_MS = 20_000;
export const ORIGINAL_ONLY_MIN_WORK_WINDOW_MS = 3_000;
export function secondaryHasWorkWindow(
  lease: AutomaticRunnerLease,
  now = Date.now(),
  minMs = SECONDARY_MIN_WORK_WINDOW_MS,
): boolean {
  return Date.parse(lease.until) - now >= minMs;
}

function taskLeaseKey(intakeId: string): string {
  if (!uuid.safeParse(intakeId).success) throw new IntakeError("FORBIDDEN", 403);
  return `${AUTOMATIC_TASK_LEASE_PREFIX}${intakeId}`;
}

function backoffKey(intakeId: string): string {
  if (!uuid.safeParse(intakeId).success) throw new IntakeError("FORBIDDEN", 403);
  return `${AUTOMATIC_TASK_BACKOFF_PREFIX}${intakeId}`;
}

async function liveTaskCount(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM workbench_snapshot
      WHERE id GLOB ?
      AND json_valid(payload)
      AND julianday(json_extract(payload,'$.until'))>julianday('now')`,
    )
    .bind(`${AUTOMATIC_TASK_LEASE_PREFIX}*`)
    .first<{ n: number }>();
  if (!row || !Number.isInteger(row.n)) throw new IntakeError("UNAVAILABLE", 503);
  return row.n;
}

export async function automaticLeaseTokenIsLive(
  db: D1Database,
  token: string,
): Promise<boolean> {
  try {
    await readLeaseRow(db, token);
    return true;
  } catch {
    return false;
  }
}

// Payload lease.token is a per-claim UUID; the live worker is the snapshot
// row whose payload.token equals runnerToken (task lease) or lease.token
// (legacy v1 runner). A future payload.until alone is not a live worker.
export async function automaticPayloadLeaseHeld(
  db: D1Database,
  lease:
    | { token: string; until: string; runnerToken?: string }
    | null
    | undefined,
  now = new Date(),
): Promise<boolean> {
  if (!lease || Date.parse(lease.until) <= now.getTime()) return false;
  const tokens = [lease.runnerToken, lease.token].filter(
    (token, index, list): token is string =>
      typeof token === "string" && list.indexOf(token) === index,
  );
  for (const token of tokens) {
    if (await automaticLeaseTokenIsLive(db, token)) return true;
  }
  return false;
}

export async function automaticTaskSnapshotHeld(
  db: D1Database,
  intakeId: string,
  now = new Date(),
): Promise<boolean> {
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(taskLeaseKey(intakeId))
    .first<{ payload: string }>();
  if (!row) return false;
  try {
    const lease = leaseSchema.parse(JSON.parse(row.payload));
    return Date.parse(lease.until) > now.getTime();
  } catch {
    throw new IntakeError("UNAVAILABLE", 503);
  }
}

async function readLeaseRow(
  db: D1Database,
  token: string,
): Promise<{ id: string; payload: string; lease: AutomaticRunnerLease }> {
  if (!uuid.safeParse(token).success) throw new IntakeError("FORBIDDEN", 403);
  const rows = await db
    .prepare(
      `SELECT id,payload FROM workbench_snapshot
      WHERE json_valid(payload) AND json_extract(payload,'$.token')=?
      AND (id IN (?,?) OR id GLOB ?)`,
    )
    .bind(token, KEY, SECOND_KEY, `${AUTOMATIC_TASK_LEASE_PREFIX}*`)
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
      if (
        (row.id === KEY && lease.parentToken) ||
        (row.id === SECOND_KEY && !lease.parentToken) ||
        (row.id.startsWith(AUTOMATIC_TASK_LEASE_PREFIX) && lease.parentToken)
      )
        throw new Error("Invalid runner ownership");
      if (lease.token === token) matches.push({ ...row, lease });
    }
  } catch {
    throw new IntakeError("FORBIDDEN", 403);
  }
  if (matches.length !== 1 || Date.parse(matches[0].lease.until) <= Date.now())
    throw new IntakeError("FORBIDDEN", 403);
  return matches[0];
}

// Check the current persisted runner, not a stale in-memory copy. The ordinary
// runner checks still fence replacement and parent ownership transactionally.
export async function automaticRunnerHasWorkWindow(
  db: D1Database,
  token: string,
  now = Date.now(),
  minMs = SECONDARY_MIN_WORK_WINDOW_MS,
): Promise<boolean> {
  await automaticRunnerChecks(db, token);
  const match = await readLeaseRow(db, token);
  return secondaryHasWorkWindow(match.lease, now, minMs);
}

// Source reads, reservations and identity checks can consume tens of seconds.
// Park before reserving a new batch if preflight would eat into the final
// transport window. Neither check extends a lease or permits a shorter window.
const BATCH_PREFLIGHT_MS = 45_000;
export async function automaticDispatchWindowOpen(
  db: D1Database,
  lease: { until: string; runnerToken?: string } | null | undefined,
  now = Date.now(),
  phase: "prepare" | "send" = "send",
): Promise<boolean> {
  if (!lease?.runnerToken) return false;
  const required =
    SECONDARY_MIN_WORK_WINDOW_MS +
    (phase === "prepare" ? BATCH_PREFLIGHT_MS : 0);
  if (Date.parse(lease.until) - now < required) return false;
  return automaticRunnerHasWorkWindow(db, lease.runnerToken, now, required);
}

export async function acquireAutomaticRunner(
  db: D1Database,
  now = new Date(),
  slot: 0 | 1 = 0,
  primary?: AutomaticRunnerLease,
): Promise<AutomaticRunnerLease | null> {
  if (
    slot === 1 &&
    (!(await parallelIntakeReady(db)) ||
      !primary ||
      !secondaryHasWorkWindow(primary, now.getTime()))
  )
    return null;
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
    until:
      slot === 1
        ? primary!.until
        : new Date(now.getTime() + AUTOMATIC_TASK_LEASE_MS).toISOString(),
    ...(slot === 1 ? { parentToken: primary!.token } : {}),
  };
  const primaryPayload = primary
    ? JSON.stringify(leaseSchema.parse(primary))
    : null;
  const parentCheck = `EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=? AND julianday(json_extract(payload,'$.until'))>=julianday('now','+${SECONDARY_MIN_WORK_WINDOW_MS / 1000} seconds'))`;
  const result =
    slot === 1
      ? row
        ? await db
            .prepare(
              `UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND ${parentCheck}`,
            )
            .bind(JSON.stringify(lease), key, row.payload, KEY, primaryPayload)
            .run()
        : await db
            .prepare(
              `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE ${parentCheck} ON CONFLICT(id) DO NOTHING`,
            )
            .bind(key, JSON.stringify(lease), KEY, primaryPayload)
            .run()
      : row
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

export async function acquireAutomaticTask(
  db: D1Database,
  intakeId: string,
  now = new Date(),
): Promise<AutomaticRunnerLease | null> {
  const key = taskLeaseKey(intakeId);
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
  } else if ((await liveTaskCount(db)) >= AUTOMATIC_TASK_CONCURRENCY)
    return null;
  const lease: AutomaticRunnerLease = {
    schemaVersion: "automatic-upload-runner-v1",
    token: crypto.randomUUID(),
    until: new Date(now.getTime() + AUTOMATIC_TASK_LEASE_MS).toISOString(),
  };
  const capCheck = `(SELECT count(*) < ? AND
      count(CASE WHEN i.owner_id=(SELECT owner_id FROM material_intakes WHERE intake_id=?) THEN 1 END) < ?
    FROM workbench_snapshot s LEFT JOIN material_intakes i
      ON i.intake_id=substr(s.id, length('${AUTOMATIC_TASK_LEASE_PREFIX}') + 1)
    WHERE s.id GLOB ? AND json_valid(s.payload)
      AND julianday(json_extract(s.payload,'$.until'))>julianday('now'))`;
  const limits = [
    AUTOMATIC_TASK_CONCURRENCY, intakeId, PER_OWNER_TASKS, `${AUTOMATIC_TASK_LEASE_PREFIX}*`,
  ];
  const result = row
    ? await db
        .prepare(
          `UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND ${capCheck}`,
        )
        .bind(
          JSON.stringify(lease),
          key,
          row.payload,
          ...limits,
        )
        .run()
    : await db
        .prepare(
          `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE ${capCheck} ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          key,
          JSON.stringify(lease),
          ...limits,
        )
        .run();
  if (!result.success || !Number.isInteger(result.meta.changes))
    throw new IntakeError("UNAVAILABLE", 503);
  return result.meta.changes === 1 ? lease : null;
}

export async function automaticTaskReady(
  db: D1Database,
  intakeId: string,
  now = new Date(),
): Promise<boolean> {
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(backoffKey(intakeId))
    .first<{ payload: string }>();
  if (!row) return true;
  try {
    const backoff = backoffSchema.parse(JSON.parse(row.payload));
    return Date.parse(backoff.until) <= now.getTime();
  } catch {
    return true;
  }
}

export async function recordAutomaticTaskStall(
  db: D1Database,
  intakeId: string,
  now = new Date(),
): Promise<number> {
  const key = backoffKey(intakeId);
  const row = await db
    .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(key)
    .first<{ payload: string }>();
  let stalls = 1;
  if (row) {
    try {
      stalls = Math.min(32, backoffSchema.parse(JSON.parse(row.payload)).stalls + 1);
    } catch {
      stalls = 1;
    }
  }
  const delayMs = Math.min(300000, 15000 * 2 ** Math.min(stalls - 1, 4));
  const payload = JSON.stringify(
    backoffSchema.parse({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls,
      until: new Date(now.getTime() + delayMs).toISOString(),
    }),
  );
  if (row)
    await db
      .prepare("UPDATE workbench_snapshot SET payload=? WHERE id=?")
      .bind(payload, key)
      .run();
  else
    await db
      .prepare(
        "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
      .bind(key, payload)
      .run();
  return stalls;
}

export async function clearAutomaticTaskStall(
  db: D1Database,
  intakeId: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM workbench_snapshot WHERE id=?")
    .bind(backoffKey(intakeId))
    .run();
}

export async function automaticRunnerChecks(
  db: D1Database,
  token: string,
): Promise<readonly Statement[]> {
  const match = await readLeaseRow(db, token);
  const checks: Statement[] = [
    {
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=? AND julianday(json_extract(payload,'$.until'))>julianday('now')) THEN 1 ELSE 0 END",
      bindings: [match.id, match.payload],
    },
  ];
  if (match.id === SECOND_KEY) {
    const parentRow = await db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(KEY)
      .first<{ payload: string }>();
    let parent: AutomaticRunnerLease;
    try {
      parent = leaseSchema.parse(JSON.parse(parentRow?.payload ?? "null"));
    } catch {
      throw new IntakeError("FORBIDDEN", 403);
    }
    if (
      parent.parentToken ||
      parent.token !== match.lease.parentToken ||
      Date.parse(parent.until) <= Date.now()
    )
      throw new IntakeError("FORBIDDEN", 403);
    checks.push({
      sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=? AND julianday(json_extract(payload,'$.until'))>julianday('now')) THEN 1 ELSE 0 END",
      bindings: [KEY, parentRow!.payload],
    });
  }
  return checks;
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

export async function releaseAutomaticTask(
  db: D1Database,
  intakeId: string,
  lease: AutomaticRunnerLease,
): Promise<void> {
  await db
    .prepare("DELETE FROM workbench_snapshot WHERE id=? AND payload=?")
    .bind(taskLeaseKey(intakeId), JSON.stringify(leaseSchema.parse(lease)))
    .run();
}
