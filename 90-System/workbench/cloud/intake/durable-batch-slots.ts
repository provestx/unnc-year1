import { z } from "zod";
import { uuid, sha256 } from "../../lib/stage2-contracts";
import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import type { BudgetStateStore } from "./budget";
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
    slots: z.tuple([slotSchema.nullable(), slotSchema.nullable()]),
  })
  .strict()
  .superRefine((state, ctx) => {
    const active = state.slots.filter(
      (slot) => slot && (slot.state === "held" || slot.state === "unknown"),
    );
    if (
      active.length === 2 &&
      (active[0]!.attemptId === active[1]!.attemptId ||
        (active[0]!.ownerId === active[1]!.ownerId &&
          active[0]!.operationId === active[1]!.operationId))
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Duplicate active attempt",
      });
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
        slots: [null, null],
      } as Slots,
    };
  try {
    return { raw, value: durableScanBatchSlotsSchema.parse(JSON.parse(raw)) };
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
  for (let tries = 0; tries < 8; tries++) {
    const latest = await read(store);
    const index = latest.value.slots.findIndex(
      (s) => s?.token === slot.token && same(s, slot),
    );
    if (index < 0) throw new IntakeError("UNAVAILABLE", 503, true);
    const found = latest.value.slots[index]!;
    if (found.state === "failed") return;
    if (!active(found)) throw new IntakeError("UNAVAILABLE", 503, true);
    latest.value.slots[index] = { ...found, state: "failed" };
    if (
      await store.compareAndSwap(
        DURABLE_SCAN_BATCH_SLOTS_KEY,
        latest.raw,
        JSON.stringify(durableScanBatchSlotsSchema.parse(latest.value)),
      )
    )
      return;
  }
  throw new IntakeError("UNAVAILABLE", 503, true);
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
): Promise<ModelExecutionReceipt> {
  const id = identitySchema.parse(identity);
  let claimed: Slot | undefined;
  for (let tries = 0; tries < 8; tries++) {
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
    const existing = value.slots.find((slot) => slot && same(slot, id));
    if (existing && active(existing)) {
      if (!capturedOnly) throw new IntakeError("UNAVAILABLE", 503, true);
      claimed = existing;
      break;
    }
    if (capturedOnly) return work(); // capture-only never dispatches a new request
    const index = value.slots.findIndex((slot) => !active(slot));
    if (index < 0) throw new ModelNotSentError("UNAVAILABLE", 503, true);
    const slot: Slot = { ...id, token: crypto.randomUUID(), state: "held" };
    value.slots[index] = slot;
    if (
      await store.compareAndSwap(
        DURABLE_SCAN_BATCH_SLOTS_KEY,
        raw,
        JSON.stringify(durableScanBatchSlotsSchema.parse(value)),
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
    for (let tries = 0; tries < 8; tries++) {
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
        : settledFailure(error)
          ? "failed"
          : "unknown",
    );
    throw error;
  }
}
