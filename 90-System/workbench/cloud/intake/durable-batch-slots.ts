import { AUTOMATIC_TASK_CONCURRENCY as capacity } from "./concurrency";
import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import {
  D1BudgetStateStore,
  budgetStoreDatabase,
  type BudgetStateStore,
} from "./budget";
import type { ModelExecutionReceipt } from "../model-execution";

export const DURABLE_SCAN_BATCH_SLOTS_KEY = "scan-batch-slots-v1";
const identitySchema = z
  .object({
    ownerId: uuid,
    intakeId: uuid,
    operationId: uuid,
    attemptId: uuid,
  })
  .strict();
export type DurableScanBatchIdentity = z.infer<typeof identitySchema>;
export type DurableScanOperationIdentity = Omit<
  DurableScanBatchIdentity,
  "attemptId"
>;
export type SettledScanSlotTransition = { before: string; after: string };
const slotSchema = identitySchema
  .extend({
    token: uuid,
    state: z.enum(["held", "unknown", "complete", "not_sent", "failed"]),
    responseHash: sha256.optional(),
  })
  .strict()
  .superRefine((slot, ctx) => {
    if ((slot.state === "complete") !== (slot.responseHash !== undefined))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid response proof",
      });
  });
export const durableScanBatchSlotsSchema = z
  .object({
    schemaVersion: z.literal("scan-batch-slots-v1"),
    slots: z
      .array(slotSchema.nullable())
      .refine((slots) => slots.length === 2 || slots.length === capacity),
  })
  .strict()
  .superRefine((state, ctx) => {
    const attempts = new Set<string>(),
      operations = new Set<string>(),
      tokens = new Set<string>();
    for (const slot of state.slots) {
      if (!slot || (slot.state !== "held" && slot.state !== "unknown"))
        continue;
      const operation = slot.ownerId + "." + slot.operationId;
      if (
        attempts.has(slot.attemptId) ||
        operations.has(operation) ||
        tokens.has(slot.token)
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Duplicate active attempt",
        });
      attempts.add(slot.attemptId);
      operations.add(operation);
      tokens.add(slot.token);
    }
  });
type Slots = z.infer<typeof durableScanBatchSlotsSchema>;
type Slot = NonNullable<Slots["slots"][number]>;
const active = (slot: Slot | null) =>
  slot && (slot.state === "held" || slot.state === "unknown");
const same = (slot: Slot, id: DurableScanBatchIdentity) =>
  slot.ownerId === id.ownerId &&
  slot.intakeId === id.intakeId &&
  slot.operationId === id.operationId &&
  slot.attemptId === id.attemptId;

async function read(store: BudgetStateStore) {
  const raw = await store.read(DURABLE_SCAN_BATCH_SLOTS_KEY);
  if (raw === null)
    return {
      raw,
      value: {
        schemaVersion: "scan-batch-slots-v1",
        slots: Array(capacity).fill(null),
      } as Slots,
    };
  try {
    const value = durableScanBatchSlotsSchema.parse(JSON.parse(raw));
    // Preserve both legacy identities. The first successful guarded write expands the row.
    while (value.slots.length < capacity) value.slots.push(null);
    return { raw, value };
  } catch {
    throw new IntakeError("UNAVAILABLE", 503, true);
  }
}

// Recovery never starts model work. The caller must independently verify and
// settle the exact attempt before this slot can be released.
export async function recoverSettledScanSlot(
  store: BudgetStateStore,
  identity: DurableScanOperationIdentity,
  settle: (attemptId: string) => Promise<void>,
) {
  const current = await read(store);
  const slot = current.value.slots.find(
    (s) =>
      s &&
      active(s) &&
      s.ownerId === identity.ownerId &&
      s.intakeId === identity.intakeId &&
      s.operationId === identity.operationId,
  );
  if (!slot) throw new IntakeError("UNAVAILABLE", 503, true);
  await settle(slot.attemptId);
  const latest = await read(store);
  const index = latest.value.slots.findIndex(
    (s) => s?.token === slot.token && same(s, slot),
  );
  if (index < 0 || latest.raw === null)
    throw new IntakeError("UNAVAILABLE", 503, true);
  const found = latest.value.slots[index]!;
  if (!active(found)) throw new IntakeError("UNAVAILABLE", 503, true);
  latest.value.slots[index] = { ...found, state: "failed" };
  return {
    before: latest.raw,
    after: JSON.stringify(durableScanBatchSlotsSchema.parse(latest.value)),
  } satisfies SettledScanSlotTransition;
}

// A single draft defers slot release until its job is persisted. Cancellation
// can then make normal recovery unreachable. Reclaim only after both ledgers
// and the executor prove the exact validation failure. Never expire by age.
async function releaseTerminalFailure(
  store: BudgetStateStore,
  raw: string,
  value: Slots,
  target?: string,
) {
  const db = budgetStoreDatabase(store);
  if (!db) return false;
  for (const [index, slot] of value.slots.entries()) {
    if (slot?.state !== "unknown" || (target && slot.intakeId !== target))
      continue;
    const next = structuredClone(value);
    next.slots[index] = { ...slot, state: "failed" };
    const result = await db
      .prepare(
        `UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND EXISTS (
        SELECT 1 FROM material_intakes i
        JOIN material_model_calls m ON m.intake_id=i.intake_id
        JOIN ai_daily_usage a ON a.attempt_id=m.attempt_id
        JOIN workbench_snapshot e ON e.id='stage2-budget:execution.'||i.owner_id||'.'||?
        WHERE i.owner_id=? AND i.intake_id=? AND m.attempt_id=?
        AND (i.state IN ('cancelled','reclaimed','committed') OR
          (i.state IN ('failed','awaiting_confirmation')
           AND json_extract(i.payload,'$.status.modelJob.state')='failed'
           AND json_extract(i.payload,'$.status.modelJob.operationId')=?))
        AND a.purpose='upload' AND a.principal_key='native:'||i.owner_id
        AND a.state='settled' AND a.charged_cost_micros BETWEEN 0 AND a.reserved_cost_micros
        AND a.sent_at IS NOT NULL AND a.settled_at IS NOT NULL AND a.result_hash IS NOT NULL
        AND m.state='complete' AND json_extract(e.payload,'$.state')='unknown'
        AND json_extract(e.payload,'$.failurePhase')='response_validation'
        AND json_extract(e.payload,'$.attemptId')=m.attempt_id
        AND json_extract(e.payload,'$.result.attemptId')=m.attempt_id
        AND json_extract(e.payload,'$.result.operationId')=?
        AND json_extract(e.payload,'$.result.intakeId')=i.intake_id
        AND json_extract(e.payload,'$.result.billing')='reported'
        AND json_extract(e.payload,'$.result.outcome')='failed'
        AND json_extract(e.payload,'$.result.code')='UNSAFE_OUTPUT'
        AND json_extract(m.payload,'$.attemptId')=m.attempt_id
        AND json_extract(m.payload,'$.operationId')=?
        AND json_extract(m.payload,'$.intakeId')=i.intake_id
        AND json_extract(m.payload,'$.billing')='reported'
        AND json_extract(m.payload,'$.outcome')='failed'
        AND json_extract(m.payload,'$.code')='UNSAFE_OUTPUT'
        AND json_type(m.payload,'$.usage')='object'
        AND json_extract(m.payload,'$.usage')=json_extract(e.payload,'$.result.usage')
      )`,
      )
      .bind(
        JSON.stringify(next),
        `stage2-budget:${DURABLE_SCAN_BATCH_SLOTS_KEY}`,
        raw,
        slot.operationId,
        slot.ownerId,
        slot.intakeId,
        slot.attemptId,
        slot.operationId,
        slot.operationId,
        slot.operationId,
      )
      .run();
    if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
    if (result.meta.changes === 1) return true;
  }
  return false;
}

// A completed HTTP rejection is not a live request. Billing can still be
// unknown: keep both ledgers and the original execution permanently fenced.
// Two indexed tombstones make both attempt and operation non-dispatchable.
const holdKeys = (id: DurableScanBatchIdentity) =>
  [
    "stage2-budget:scan-reconcile-attempt." + id.attemptId,
    "stage2-budget:scan-reconcile-operation." +
      id.ownerId +
      "." +
      id.operationId,
  ] as const;
const slotKey = "stage2-budget:" + DURABLE_SCAN_BATCH_SLOTS_KEY;

async function isolateRejected(
  store: BudgetStateStore,
  raw: string,
  value: Slots,
  target?: string,
) {
  const db = budgetStoreDatabase(store);
  if (!db) return false;
  let changed = false;
  for (const [index, slot] of value.slots.entries()) {
    if (slot?.state !== "unknown" || (target && slot.intakeId !== target))
      continue;
    const [attempt, operation] = holdKeys(slot);
    const next = structuredClone(value);
    next.slots[index] = null;
    const after = JSON.stringify(next);
    // One transaction, including the exact token-bearing snapshot CAS.
    // Missing evidence, changed slots, and transport timeouts never qualify.
    const result = await db.batch([
      db
        .prepare(
          `INSERT INTO workbench_snapshot(id,payload)
        SELECT ?,json_object('state','pending_reconciliation','slot',json(?),
          'httpStatus',json_extract(m.payload,'$.providerHttpStatus'),
          'finishedAt',json_extract(m.payload,'$.finishedAt'),
          'reservedCostMicros',a.reserved_cost_micros,'resultHash',a.result_hash)
        FROM material_model_calls m
        JOIN material_intakes i ON i.intake_id=m.intake_id
        JOIN ai_daily_usage a ON a.attempt_id=m.attempt_id
        JOIN workbench_snapshot e ON e.id='stage2-budget:execution.'||i.owner_id||'.'||?
        WHERE m.attempt_id=? AND m.intake_id=? AND i.owner_id=?
        AND EXISTS (SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)
        AND NOT EXISTS (SELECT 1 FROM workbench_snapshot WHERE id IN (?,?))
        AND a.principal_key='native:'||i.owner_id AND a.purpose='upload'
        AND a.state='unknown' AND a.charged_cost_micros IS NULL
        AND (a.reserved_cost_micros>0 OR (a.reserved_cost_micros=0 AND json_extract(a.budget_binding,'$.accounting')='external')) AND length(a.result_hash)=64
        AND m.state='complete' AND json_extract(e.payload,'$.state')='unknown'
        AND json_extract(e.payload,'$.failurePhase')='transport'
        AND json_extract(e.payload,'$.attemptId')=m.attempt_id
        AND json_extract(e.payload,'$.result.attemptId')=m.attempt_id
        AND json_extract(m.payload,'$.attemptId')=m.attempt_id
        AND json_extract(e.payload,'$.result.intakeId')=m.intake_id
        AND json_extract(m.payload,'$.intakeId')=m.intake_id
        AND json_extract(m.payload,'$.operationId')=?
        AND json_extract(e.payload,'$.result.operationId')=json_extract(m.payload,'$.operationId')
        AND json_extract(e.payload,'$.result.reservedCostMicros')=a.reserved_cost_micros
        AND json_extract(m.payload,'$.reservedCostMicros')=a.reserved_cost_micros
        AND json_extract(e.payload,'$.result.finishedAt')=json_extract(m.payload,'$.finishedAt')
        AND julianday(a.sent_at)<=julianday(json_extract(m.payload,'$.finishedAt'))
        AND julianday(json_extract(m.payload,'$.finishedAt'))<=julianday(a.settled_at)
        AND json_extract(m.payload,'$.billing')='unknown'
        AND json_extract(e.payload,'$.result.billing')='unknown'
        AND json_extract(m.payload,'$.outcome')='failed'
        AND json_extract(e.payload,'$.result.outcome')='failed'
        AND json_extract(m.payload,'$.code')='UNAVAILABLE'
        AND json_extract(e.payload,'$.result.code')='UNAVAILABLE'
        AND json_extract(m.payload,'$.usage') IS NULL
        AND json_extract(e.payload,'$.result.usage') IS NULL
        AND json_extract(m.payload,'$.providerHttpStatus') IN (400,401,402,403,404,405,413,415,422,429)
        AND json_extract(e.payload,'$.result.providerHttpStatus')=json_extract(m.payload,'$.providerHttpStatus')`,
        )
        .bind(
          attempt,
          JSON.stringify(slot),
          slot.operationId,
          slot.attemptId,
          slot.intakeId,
          slot.ownerId,
          slotKey,
          raw,
          attempt,
          operation,
          slot.operationId,
        ),
      db
        .prepare(
          "INSERT INTO workbench_snapshot(id,payload) SELECT ?,payload FROM workbench_snapshot WHERE id=? AND changes()=1",
        )
        .bind(operation, attempt),
      db
        .prepare(
          "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND changes()=1",
        )
        .bind(after, slotKey, raw),
    ]);
    if (
      !result.every(
        (r) => r.success && r.meta.changes === result[2].meta.changes,
      )
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    if (result[2].meta.changes === 1) {
      changed = true;
      value = next;
      raw = after;
    }
  }
  return changed;
}

// A terminal upload can outlive a failed preflight with no execution record.
// Keep both identities non-dispatchable. Never infer a refund or resend from
// missing evidence, and never evict an active worker by elapsed time alone.
async function isolateEndedPreflight(
  db: D1Database,
  raw: string,
  value: Slots,
  target?: string,
) {
  for (const [index, slot] of value.slots.entries()) {
    if (slot?.state !== "unknown" || (target && slot.intakeId !== target))
      continue;
    const [attempt, operation] = holdKeys(slot);
    const next = structuredClone(value);
    next.slots[index] = null;
    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO workbench_snapshot(id,payload)
        SELECT ?,json_object('state','pending_reconciliation','slot',json(?),'reason','terminal_without_execution')
        FROM material_intakes i WHERE i.intake_id=? AND i.owner_id=?
        AND i.state=json_extract(i.payload,'$.status.state')
        AND (i.state IN ('cancelled','reclaimed') OR
          (i.state IN ('failed','awaiting_confirmation')
           AND json_extract(i.payload,'$.status.modelJob.state')='failed'
           AND json_extract(i.payload,'$.status.modelJob.operationId')=?))
        AND json_extract(i.payload,'$.autoProcess.lease') IS NULL
        AND EXISTS (SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)
        AND NOT EXISTS (SELECT 1 FROM workbench_snapshot WHERE id IN (?,?,?,?,?))
        AND NOT EXISTS (SELECT 1 FROM ai_daily_usage WHERE attempt_id=?)
        AND NOT EXISTS (SELECT 1 FROM material_model_calls WHERE attempt_id=? OR
          (intake_id=? AND json_extract(payload,'$.operationId')=?))`,
        )
        .bind(
          attempt,
          JSON.stringify(slot),
          slot.intakeId,
          slot.ownerId,
          slot.operationId,
          slotKey,
          raw,
          attempt,
          operation,
          "automatic-upload-task:v1:" + slot.intakeId,
          "model-dispatch-permit:" + slot.attemptId,
          "stage2-budget:execution." + slot.ownerId + "." + slot.operationId,
          slot.attemptId,
          slot.attemptId,
          slot.intakeId,
          slot.operationId,
        ),
      db
        .prepare(
          "INSERT INTO workbench_snapshot(id,payload) SELECT ?,payload FROM workbench_snapshot WHERE id=? AND changes()=1",
        )
        .bind(operation, attempt),
      db
        .prepare(
          "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND changes()=1",
        )
        .bind(JSON.stringify(next), slotKey, raw),
    ]);
    if (
      !results.every(
        (r) => r.success && r.meta.changes === results[2].meta.changes,
      )
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    if (results[2].meta.changes === 1) return true;
  }
  return false;
}

// Run after releasing the task lease, also on demand at capacity. A competing
// write invalidates the snapshot, so every successful change requires a reread.
export async function releaseEndedScanSlots(db: D1Database, intakeId: string) {
  const store = new D1BudgetStateStore(db);
  for (let retry = 0; retry < capacity; retry++) {
    const { raw, value } = await read(store);
    if (
      !raw ||
      !value.slots.some(
        (s) => s?.intakeId === intakeId && s.state === "unknown",
      )
    )
      return;
    if (await releaseTerminalFailure(store, raw, value, intakeId)) continue;
    if (await isolateRejected(store, raw, value, intakeId)) continue;
    if (await isolateEndedPreflight(db, raw, value, intakeId)) continue;
    if ((await store.read(DURABLE_SCAN_BATCH_SLOTS_KEY)) === raw) return;
  }
}

// Check before creating an attempt. A full queue should sleep on its
// existing Durable Object alarm, not record a failed model call.
export async function scanCapacityAvailable(db: D1Database) {
  const store = new D1BudgetStateStore(db);
  const { raw, value } = await read(store);
  if (!raw) return true;
  const legacy = JSON.parse(raw).slots.length === 2;
  if (!legacy && value.slots.some((slot) => !active(slot))) return true;
  if (!value.slots.some((slot) => slot?.state === "unknown")) return legacy;
  if (legacy) {
    for (const slot of value.slots) {
      if (slot?.state === "unknown")
        await releaseEndedScanSlots(db, slot.intakeId);
    }
  } else {
    if (
      !(await releaseTerminalFailure(store, raw, value)) &&
      !(await isolateRejected(store, raw, value))
    )
      await isolateEndedPreflight(db, raw, value);
  }
  return (await read(store)).value.slots.some((slot) => !active(slot));
}

async function claimSlot(
  store: BudgetStateStore,
  id: DurableScanBatchIdentity,
  raw: string | null,
  after: string,
  index: number,
  slot: Slot,
) {
  const db = budgetStoreDatabase(store);
  if (!db)
    return store.compareAndSwap(DURABLE_SCAN_BATCH_SLOTS_KEY, raw, after);
  const keys = holdKeys(id);
  const guard =
    "NOT EXISTS (SELECT 1 FROM workbench_snapshot WHERE id IN (?,?))";
  // New and legacy rows use full CAS. Once expanded, update only one free
  // position and check both identity keys in the same D1 statement.
  let statement: D1PreparedStatement;
  if (raw && JSON.parse(raw).slots.length === capacity) {
    const path = `$.slots[${index}]`;
    statement = db
      .prepare(
        `UPDATE workbench_snapshot
      SET payload=json_set(payload,?,json(?)) WHERE id=? AND ${guard}
      AND json_extract(payload,'$.schemaVersion')='scan-batch-slots-v1'
      AND json_array_length(payload,'$.slots')=?
      AND (json_type(payload,?)='null' OR json_extract(payload,?) IN ('complete','failed','not_sent'))
      AND NOT EXISTS (SELECT 1 FROM json_each(workbench_snapshot.payload,'$.slots') x
        WHERE json_extract(x.value,'$.state') IN ('held','unknown') AND
          (json_extract(x.value,'$.attemptId')=? OR
           (json_extract(x.value,'$.ownerId')=? AND json_extract(x.value,'$.operationId')=?)))`,
      )
      .bind(
        path,
        JSON.stringify(slot),
        slotKey,
        ...keys,
        capacity,
        path,
        path + ".state",
        id.attemptId,
        id.ownerId,
        id.operationId,
      );
  } else {
    statement =
      raw === null
        ? db
            .prepare(
              `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE ${guard} ON CONFLICT(id) DO NOTHING`,
            )
            .bind(slotKey, after, ...keys)
        : db
            .prepare(
              `UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=? AND ${guard}`,
            )
            .bind(after, slotKey, raw, ...keys);
  }
  const result = await statement.run();
  if (!result.success) throw new IntakeError("UNAVAILABLE", 503, true);
  if (result.meta.changes === 1) return true;
  if (
    await db
      .prepare("SELECT 1 FROM workbench_snapshot WHERE id IN (?,?) LIMIT 1")
      .bind(...keys)
      .first()
  )
    throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
  return false;
}

// Internal server-only wrapper: work must be the reviewed model executor. A
// returned receipt is produced only after capture validation and settlement.
// A process crash leaves `held`; an ambiguous failure leaves `unknown`.
export async function withDurableScanBatchSlot(
  store: BudgetStateStore,
  identity: DurableScanBatchIdentity,
  capturedOnly: boolean,
  work: () => Promise<ModelExecutionReceipt>,
  settledFailure: (error: unknown) => boolean = () => false,
  deferSettledFailure = false,
): Promise<ModelExecutionReceipt> {
  const id = identitySchema.parse(identity);
  let claimed: Slot | undefined;
  for (let tries = 0; tries < 2 * capacity + 2; tries++) {
    const { raw, value } = await read(store);
    const conflict = value.slots.find(
      (slot) =>
        slot &&
        active(slot) &&
        (slot.attemptId === id.attemptId ||
          (slot.ownerId === id.ownerId &&
            slot.operationId === id.operationId)) &&
        !same(slot, id),
    );
    if (conflict) throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    const existing = value.slots.find(
      (slot) => slot && active(slot) && same(slot, id),
    );
    if (existing && active(existing)) {
      if (!capturedOnly) throw new IntakeError("UNAVAILABLE", 503, true);
      claimed = existing;
      break;
    }
    if (capturedOnly) return work(); // capture-only never dispatches a new request
    const free = value.slots.flatMap((slot, index) =>
      active(slot) ? [] : [index],
    );
    const index = free.length
      ? free[Math.floor(Math.random() * free.length)]!
      : -1;
    if (index < 0) {
      if (raw && (await releaseTerminalFailure(store, raw, value))) continue;
      if (raw && (await isolateRejected(store, raw, value))) continue;
      const db = budgetStoreDatabase(store);
      if (raw && db && (await isolateEndedPreflight(db, raw, value))) continue;
      if ((await store.read(DURABLE_SCAN_BATCH_SLOTS_KEY)) !== raw) continue;
      throw new ModelNotSentError("UNAVAILABLE", 503, true, "model_slots_busy");
    }
    const slot: Slot = { ...id, token: crypto.randomUUID(), state: "held" };
    value.slots[index] = slot;
    if (
      await claimSlot(
        store,
        id,
        raw,
        JSON.stringify(durableScanBatchSlotsSchema.parse(value)),
        index,
        slot,
      )
    ) {
      claimed = slot;
      break;
    }
  }
  if (!claimed) throw new IntakeError("UNAVAILABLE", 503, true);
  const finish = async (
    state: "unknown" | "complete" | "not_sent" | "failed",
    responseHash?: string,
  ) => {
    for (let tries = 0; tries < 2 * capacity + 2; tries++) {
      const current = await read(store);
      const index = current.value.slots.findIndex(
        (slot) => slot?.token === claimed!.token && same(slot, id),
      );
      if (index < 0) throw new IntakeError("UNAVAILABLE", 503, true);
      const previous = current.value.slots[index]!;
      if (!active(previous)) {
        if (previous.state === state && previous.responseHash === responseHash)
          return;
        throw new IntakeError("UNAVAILABLE", 503, true);
      }
      current.value.slots[index] = {
        ...id,
        token: claimed!.token,
        state,
        ...(responseHash ? { responseHash } : {}),
      };
      const db = budgetStoreDatabase(store);
      if (
        db &&
        current.raw &&
        JSON.parse(current.raw).slots.length === capacity
      ) {
        const path = `$.slots[${index}]`;
        const write = await db
          .prepare(
            `UPDATE workbench_snapshot SET payload=json_set(payload,?,json(?))
          WHERE id=? AND json_extract(payload,?)=json(?)`,
          )
          .bind(
            path,
            JSON.stringify(current.value.slots[index]),
            slotKey,
            path,
            JSON.stringify(JSON.parse(current.raw).slots[index]),
          )
          .run();
        if (!write.success) throw new IntakeError("UNAVAILABLE", 503, true);
        if (write.meta.changes === 1) return;
        continue;
      }
      if (
        await store.compareAndSwap(
          DURABLE_SCAN_BATCH_SLOTS_KEY,
          current.raw,
          JSON.stringify(current.value),
        )
      )
        return;
    }
    throw new IntakeError("UNAVAILABLE", 503, true);
  };
  try {
    const receipt = await work();
    const hash = sha256.parse(receipt.capture.responseSha256);
    await finish("complete", hash);
    return receipt;
  } catch (error) {
    // Only the reviewed executor's acknowledged zero-send error permits release.
    // Timeouts, cancellation, lost ACKs and malformed receipts all stay occupied.
    await finish(
      error instanceof ModelNotSentError
        ? "not_sent"
        : settledFailure(error) && !deferSettledFailure
          ? "failed"
          : "unknown",
    );
    throw error;
  }
}
