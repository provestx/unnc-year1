import { z } from "zod";
import {
  removeResourceResults,
  revalidateResultQueries,
} from "../device-result-cache";
import {
  CONTRACT_VERSION,
  uuid,
  type TrustedPrincipal,
} from "../stage2-contracts";
import {
  materialLifecycleMutationSchema,
  materialLifecycleReceiptSchema,
  materialLifecycleRequestHash,
  materialLifecycleViewSchema,
  trashCursorSchema,
  type MaterialLifecycleAction,
  type MaterialLifecycleMutation,
  type MaterialLifecycleReceipt,
  type MaterialLifecycleView,
  type TrashCursor,
} from "./lifecycle";

const lifecycleEnvelope = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    lifecycle: materialLifecycleViewSchema,
  })
  .strict();
const trashEnvelope = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    materials: z.array(materialLifecycleViewSchema).max(1000),
  })
  .strict();
const trashPageEnvelope = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    materials: z.array(materialLifecycleViewSchema).max(20),
    nextCursor: trashCursorSchema.nullable(),
  })
  .strict();
const errorEnvelope = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    error: z
      .object({
        code: z.enum([
          "AUTH_REQUIRED",
          "FORBIDDEN",
          "NOT_FOUND",
          "INVALID_INPUT",
          "REVISION_CONFLICT",
          "IDEMPOTENCY_CONFLICT",
          "RECLAIMED",
          "UNAVAILABLE",
        ]),
        retryable: z.boolean(),
        requestId: uuid,
      })
      .strict(),
  })
  .strict();
export class MaterialLifecycleClientError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly retryable?: boolean,
  ) {
    super(code);
    this.name = "MaterialLifecycleClientError";
  }
}
const invalid = () => new MaterialLifecycleClientError("INVALID_RESPONSE");
export function canUseMaterialLifecycle(principal: TrustedPrincipal): boolean {
  return (
    principal.kind === "account" &&
    uuid.safeParse(principal.accountId).success &&
    principal.dataOwner === principal.accountId &&
    principal.capabilities.includes("own:uploads:write")
  );
}

async function boundedJson(response: Response): Promise<unknown> {
  const limit = 1024 * 1024;
  if (
    !response.headers.get("content-type")?.includes("application/json") ||
    Number(response.headers.get("content-length") || 0) > limit ||
    !response.body
  )
    throw invalid();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw invalid();
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    await reader.cancel().catch(() => {});
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}
function receiptEnvelope(value: unknown): MaterialLifecycleReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  const { contractVersion, ...receipt } = value as Record<string, unknown>;
  if (contractVersion !== CONTRACT_VERSION) throw invalid();
  const parsed = materialLifecycleReceiptSchema.safeParse(receipt);
  if (!parsed.success) throw invalid();
  return parsed.data;
}
export function createMaterialLifecycleClient(options: {
  accountId: string;
  csrfToken: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
}) {
  if (!uuid.safeParse(options.accountId).success || !options.csrfToken)
    throw new MaterialLifecycleClientError("FORBIDDEN");
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const request = async (
    path: string,
    body?: MaterialLifecycleMutation,
    timeoutMs?: number,
  ): Promise<unknown> => {
    if (options.signal.aborted)
      throw new MaterialLifecycleClientError("ABORTED");
    const readTimeoutMs =
      typeof timeoutMs === "number" &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0
        ? timeoutMs
        : 15_000;
    const readController = body === undefined ? new AbortController() : null;
    const cancelRead = () => readController?.abort();
    options.signal.addEventListener("abort", cancelRead, { once: true });
    const timeout = readController
      ? setTimeout(() => readController.abort(), readTimeoutMs)
      : undefined;
    try {
      const response = await send("/api/local/v2/materials/" + path, {
        credentials: "same-origin",
        cache: "no-store",
        signal: readController?.signal ?? options.signal,
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": options.csrfToken,
              },
              body: JSON.stringify({
                contractVersion: CONTRACT_VERSION,
                ...body,
              }),
            }),
      });
      const value = await boundedJson(response);
      if (options.signal.aborted)
        throw new MaterialLifecycleClientError("ABORTED");
      if (!response.ok) {
        const parsed = errorEnvelope.safeParse(value);
        throw parsed.success
          ? new MaterialLifecycleClientError(
              parsed.data.error.code,
              response.status,
              parsed.data.error.retryable,
            )
          : invalid();
      }
      return value;
    } catch (error) {
      if (error instanceof MaterialLifecycleClientError) throw error;
      if (options.signal.aborted)
        throw new MaterialLifecycleClientError("ABORTED");
      if (readController?.signal.aborted)
        throw new MaterialLifecycleClientError("TIMEOUT");
      throw error;
    } finally {
      clearTimeout(timeout);
      options.signal.removeEventListener("abort", cancelRead);
    }
  };
  return {
    async lifecycle(
      materialVersionId: string,
      read?: { timeoutMs?: number; preview?: boolean },
    ): Promise<MaterialLifecycleView> {
      uuid.parse(materialVersionId);
      const parsed = lifecycleEnvelope.safeParse(
        await request(
          "lifecycle?materialVersionId=" +
            encodeURIComponent(materialVersionId) +
            (read?.preview ? "&preview=1" : ""),
          undefined,
          read?.timeoutMs,
        ),
      );
      if (
        !parsed.success ||
        parsed.data.lifecycle.materialVersionId !== materialVersionId
      )
        throw invalid();
      return parsed.data.lifecycle;
    },
    async trash(): Promise<MaterialLifecycleView[]> {
      const parsed = trashEnvelope.safeParse(await request("trash"));
      if (
        !parsed.success ||
        new Set(parsed.data.materials.map((m) => m.materialVersionId)).size !==
          parsed.data.materials.length ||
        parsed.data.materials.some((m) => m.state !== "withdrawn")
      )
        throw invalid();
      return parsed.data.materials;
    },
    async trashPage(cursor: TrashCursor | null) {
      const query = new URLSearchParams({ page: "1" });
      if (cursor) {
        const input = trashCursorSchema.parse(cursor);
        query.set("afterAt", input.withdrawnAt);
        query.set("afterId", input.materialVersionId);
      }
      let value: unknown;
      try {
        value = await request("trash?" + query);
      } catch (error) {
        // An old Worker has no paged query. Its unchanged legacy response is
        // still usable when it can return the whole bounded list.
        if (
          cursor !== null ||
          !(error instanceof MaterialLifecycleClientError) ||
          error.code !== "INVALID_INPUT" ||
          error.status !== 422
        )
          throw error;
        const legacy = trashEnvelope.safeParse(await request("trash"));
        if (
          !legacy.success ||
          legacy.data.materials.some((item) => item.state !== "withdrawn") ||
          new Set(legacy.data.materials.map((item) => item.materialVersionId))
            .size !== legacy.data.materials.length
        )
          throw invalid();
        return { ...legacy.data, nextCursor: null };
      }
      const parsed = trashPageEnvelope.safeParse(value);
      if (
        !parsed.success ||
        parsed.data.materials.some((item) => item.state !== "withdrawn") ||
        new Set(parsed.data.materials.map((item) => item.materialVersionId))
          .size !== parsed.data.materials.length
      )
        throw invalid();
      const last = parsed.data.materials.at(-1);
      const first = parsed.data.materials[0];
      if (
        cursor &&
        first &&
        (!first.withdrawnAt ||
          first.withdrawnAt > cursor.withdrawnAt ||
          (first.withdrawnAt === cursor.withdrawnAt &&
            first.materialVersionId <= cursor.materialVersionId))
      )
        throw invalid();
      if (
        parsed.data.nextCursor &&
        (!last ||
          parsed.data.materials.length !== 20 ||
          parsed.data.nextCursor.materialVersionId !== last.materialVersionId ||
          parsed.data.nextCursor.withdrawnAt !== last.withdrawnAt)
      )
        throw invalid();
      return parsed.data;
    },
    async mutate(
      action: MaterialLifecycleAction,
      payload: MaterialLifecycleMutation,
    ): Promise<MaterialLifecycleReceipt> {
      const route = z.enum(["withdraw", "restore"]).parse(action);
      const input = materialLifecycleMutationSchema.parse(payload);
      const hash = await materialLifecycleRequestHash(
        options.accountId,
        route,
        input,
      );
      const receipt = receiptEnvelope(await request(route, input));
      if (
        receipt.operationId !== input.operationId ||
        receipt.requestHash !== hash ||
        receipt.action !== route ||
        receipt.material.materialVersionId !== input.materialVersionId ||
        receipt.material.revision === null
      )
        throw invalid();
      if (route === "withdraw")
        removeResourceResults(options.accountId, input.materialVersionId);
      revalidateResultQueries(options.accountId, [
        "materials:",
        "queue:",
        "courses:",
        "followup:",
        "reports:",
        "learning:reports:",
      ]);
      return receipt;
    },
  };
}
type Client = ReturnType<typeof createMaterialLifecycleClient>;
type RejectedOperation = {
  materialVersionId: string;
  action: MaterialLifecycleAction;
  code: string;
};
function isDefinitiveRejection(
  error: unknown,
): error is MaterialLifecycleClientError {
  return (
    error instanceof MaterialLifecycleClientError &&
    error.status === 409 &&
    error.retryable === false &&
    ["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT", "RECLAIMED"].includes(
      error.code,
    )
  );
}

// Kept in memory for this trusted scope only. A failed/unknown reply never
// authorizes a fresh operation; exact replay and current readback resolve it.
export class MaterialLifecycleMutationQueue {
  private pending: {
    action: MaterialLifecycleAction;
    input: MaterialLifecycleMutation;
    receiptConfirmed: boolean;
  } | null = null;
  private rejected = new Map<string, RejectedOperation>();
  private inFlight = false;
  constructor(
    private readonly client: Client,
    restored?: {
      action: MaterialLifecycleAction;
      input: MaterialLifecycleMutation;
    },
  ) {
    if (restored)
      this.pending = {
        action: z.enum(["withdraw", "restore"]).parse(restored.action),
        input: materialLifecycleMutationSchema.parse(restored.input),
        receiptConfirmed: false,
      };
  }
  get pendingOperation() {
    return this.pending
      ? {
          action: this.pending.action,
          input: structuredClone(this.pending.input),
        }
      : null;
  }
  get hasPending() {
    return this.pending !== null;
  }
  get rejectedOperations(): readonly RejectedOperation[] {
    return [...this.rejected.values()].map((operation) => ({ ...operation }));
  }
  perform(
    action: MaterialLifecycleAction,
    input: Omit<MaterialLifecycleMutation, "operationId">,
  ) {
    if (this.pending || this.inFlight)
      throw new MaterialLifecycleClientError("PENDING_OPERATION");
    if (this.rejected.has(input.materialVersionId))
      throw new MaterialLifecycleClientError("RECONCILIATION_REQUIRED");
    this.pending = {
      action: z.enum(["withdraw", "restore"]).parse(action),
      input: materialLifecycleMutationSchema.parse({
        ...structuredClone(input),
        operationId: crypto.randomUUID(),
      }),
      receiptConfirmed: false,
    };
    return this.retry();
  }
  async refreshRejected(
    materialVersionId: string,
  ): Promise<MaterialLifecycleView> {
    if (this.pending || this.inFlight || !this.rejected.has(materialVersionId))
      throw new MaterialLifecycleClientError("PENDING_OPERATION");
    this.inFlight = true;
    try {
      // This explicit read cannot send a replacement mutation. A failed or
      // mismatched read leaves this material blocked; other targets survive.
      const lifecycle = await this.client.lifecycle(materialVersionId);
      this.rejected.delete(materialVersionId);
      return lifecycle;
    } finally {
      this.inFlight = false;
    }
  }
  async retry(): Promise<{
    receipt: MaterialLifecycleReceipt;
    lifecycle: MaterialLifecycleView;
  }> {
    if (!this.pending || this.inFlight)
      throw new MaterialLifecycleClientError("PENDING_OPERATION");
    this.inFlight = true;
    const pending = this.pending;
    try {
      let receipt: MaterialLifecycleReceipt;
      try {
        receipt = await this.client.mutate(
          pending.action,
          structuredClone(pending.input),
        );
      } catch (error) {
        // Only a verified mutation rejection can release an unconfirmed op.
        // Once a receipt proved a commit, even a later replay rejection must
        // preserve the original op until receipt + current readback agree.
        if (!pending.receiptConfirmed && isDefinitiveRejection(error)) {
          this.rejected.set(pending.input.materialVersionId, {
            materialVersionId: pending.input.materialVersionId,
            action: pending.action,
            code: error.code,
          });
          this.pending = null;
        }
        throw error;
      }
      pending.receiptConfirmed = true;
      // A replayed receipt proves its original commit. The current lifecycle
      // can have a later revision/state and is always read separately.
      const lifecycle = await this.client.lifecycle(
        pending.input.materialVersionId,
      );
      this.pending = null;
      return { receipt, lifecycle };
    } finally {
      this.inFlight = false;
    }
  }
}
