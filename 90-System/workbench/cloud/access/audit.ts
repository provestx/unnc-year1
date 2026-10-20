import {
  adminBodySchema,
  isLegacyOwnerPrincipal,
  CONTRACT_VERSION,
  STAGE2_ROUTES,
  uuid,
  type AdminAuditPort,
  type BodyReaderPort,
  type BodyTarget,
  type Capability,
  type IdentityPort,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { AccessError } from "./grants";
import {
  auditColumns,
  auditInsert,
  auditRowMatches,
  type AuditEvent,
} from "./audit-events.mjs";
import {
  legacyOwnerAuditInsert,
  legacyOwnerAuditRowMatches,
  type LegacyOwnerPrincipal,
  type LegacyOwnerAuditEvent,
} from "./legacy-owner";
export { auditInsert, auditRowMatches } from "./audit-events.mjs";
export type { AuditEvent } from "./audit-events.mjs";

type AccountPrincipal = Extract<TrustedPrincipal, { kind: "account" }>;
type BusinessPrincipal = AccountPrincipal | LegacyOwnerPrincipal;
type AuditIdentity = IdentityPort & {
  revalidateBusiness?(
    principal: TrustedPrincipal,
    capability?: Capability,
  ): Promise<BusinessPrincipal>;
  revalidate(
    principal: TrustedPrincipal,
    capability?: Capability,
  ): Promise<AccountPrincipal>;
};
type ReadInput = Parameters<AdminAuditPort["read"]>[2];
type AuditPort = AdminAuditPort & {
  reject(
    principal: TrustedPrincipal | null,
    requestId: string,
    code:
      | "AUTH_REQUIRED"
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "INVALID_INPUT"
      | "UNAVAILABLE",
    status?: number,
  ): Promise<never>;
};
const bodyRoute = STAGE2_ROUTES.find(
  (route) => route.path === "/api/local/v2/admin/body",
)!;
const safeCode = (error: unknown) => {
  if (
    error instanceof AccessError &&
    [
      "AUTH_REQUIRED",
      "FORBIDDEN",
      "NOT_FOUND",
      "INVALID_INPUT",
      "REVISION_CONFLICT",
    ].includes(error.code)
  )
    return error.code;
  return "UNAVAILABLE";
};
const unavailable = (requestId: string) =>
  new AccessError("UNAVAILABLE", 503, true, requestId);
const failure = (code: string, requestId: string) => {
  if (code === "AUTH_REQUIRED")
    return new AccessError("AUTH_REQUIRED", 401, false, requestId);
  if (code === "FORBIDDEN")
    return new AccessError("FORBIDDEN", 403, false, requestId);
  if (code === "NOT_FOUND")
    return new AccessError("NOT_FOUND", 404, false, requestId);
  if (code === "INVALID_INPUT")
    return new AccessError("INVALID_INPUT", 422, false, requestId);
  if (code === "REVISION_CONFLICT")
    return new AccessError("REVISION_CONFLICT", 409, false, requestId);
  return unavailable(requestId);
};

export async function appendAuditEvent(
  db: D1Database,
  event: AuditEvent,
): Promise<void> {
  try {
    const plan = auditInsert(event);
    const result = await db
      .prepare(plan.sql)
      .bind(...plan.bindings)
      .run();
    if (result.success !== true || result.meta.changes !== 1)
      throw new Error("AUDIT_NOT_SAVED");
    const row = await db
      .prepare(
        `SELECT ${auditColumns.join(",")} FROM account_admin_audit WHERE event_id=?`,
      )
      .bind(event.eventId)
      .first();
    if (!auditRowMatches(event, row)) throw new Error("AUDIT_NOT_CONFIRMED");
  } catch {
    throw unavailable(event.requestId);
  }
}

function validTarget(target: BodyTarget, input: ReadInput) {
  return (
    !!target &&
    Object.keys(target).length === 5 &&
    Object.keys(target).every((key) =>
      ["kind", "resourceId", "ownerId", "revision", "page"].includes(key),
    ) &&
    target.kind === input.kind &&
    target.resourceId === input.resourceId &&
    target.page === input.page &&
    (input.expectedOwnerId === undefined ||
      target.ownerId === input.expectedOwnerId) &&
    (target.ownerId === "legacy:admin" ||
      uuid.safeParse(target.ownerId).success) &&
    typeof target.revision === "string" &&
    /^[A-Za-z0-9:._-]{1,120}$/.test(target.revision)
  );
}

async function readBytes(
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  if (
    !response.ok ||
    response.status === 204 ||
    response.status === 206 ||
    response.headers.has("Location")
  )
    throw new Error("BODY_UNAVAILABLE");
  const length = response.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))
    throw new Error("BODY_LIMIT");
  if (!response.body) throw new Error("BODY_UNAVAILABLE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new Error("BODY_LIMIT");
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createAdminAuditPort({
  db,
  identity,
  now = () => new Date().toISOString(),
  maxBodyBytes = 20 * 1024 * 1024,
}: {
  db: D1Database;
  identity: AuditIdentity;
  now?: () => string;
  maxBodyBytes?: number;
}): AuditPort {
  if (
    !Number.isSafeInteger(maxBodyBytes) ||
    maxBodyBytes < 1 ||
    maxBodyBytes > 20 * 1024 * 1024
  )
    throw new Error("INVALID_BODY_LIMIT");
  const revalidate = (principal: TrustedPrincipal, capability?: Capability) =>
    identity.revalidateBusiness
      ? identity.revalidateBusiness(principal, capability)
      : identity.revalidate(principal, capability);
  const append = async (event: AuditEvent) => {
    if (event.actorId !== "legacy:admin") return appendAuditEvent(db, event);
    if (!event.grantRevision?.startsWith("lo:"))
      throw unavailable(event.requestId);
    const { actorId, grantRevision, ...metadata } = event;
    void actorId;
    const legacyEvent: LegacyOwnerAuditEvent = {
      ...metadata,
      actorSubject: "legacy:admin",
      bindingRevision: grantRevision.slice(3),
    };
    try {
      const plan = legacyOwnerAuditInsert(legacyEvent);
      const saved = await db
        .prepare(plan.sql)
        .bind(...plan.bindings)
        .run();
      if (saved.success !== true || saved.meta.changes !== 1)
        throw Error("AUDIT_NOT_SAVED");
      const row = await db
        .prepare("SELECT * FROM legacy_owner_audit WHERE event_id=?")
        .bind(event.eventId)
        .first();
      if (!legacyOwnerAuditRowMatches(legacyEvent, row))
        throw Error("AUDIT_NOT_CONFIRMED");
    } catch {
      throw unavailable(event.requestId);
    }
  };
  const event = (
    phase: AuditEvent["phase"],
    requestId: string,
    actor: BusinessPrincipal | null,
    input: ReadInput | null,
    target: BodyTarget | null,
    reason: string | null,
  ): AuditEvent => ({
    eventId: crypto.randomUUID(),
    requestId,
    action: "body_read",
    phase,
    actorId:
      actor?.kind === "legacy_admin"
        ? "legacy:admin"
        : (actor?.accountId ?? null),
    grantRevision: actor?.grantRevision ?? null,
    targetOwner: target?.ownerId ?? null,
    targetKind: target?.kind ?? input?.kind ?? null,
    targetId: target?.resourceId ?? input?.resourceId ?? null,
    targetRevision: target?.revision ?? null,
    page: target?.page ?? input?.page ?? null,
    purpose: input?.purpose ?? null,
    reason,
    createdAt: now(),
  });
  const recordFailure = async (
    phase: "denied" | "failed",
    requestId: string,
    actor: BusinessPrincipal | null,
    input: ReadInput | null,
    target: BodyTarget | null,
    error: unknown,
  ): Promise<never> => {
    const code = safeCode(error);
    await append(event(phase, requestId, actor, input, target, code));
    throw failure(code, requestId);
  };
  const fresh = async (principal: TrustedPrincipal, grant?: string) => {
    const actor = await revalidate(principal, "business:body:read");
    if (
      (actor.kind !== "account" && !isLegacyOwnerPrincipal(actor)) ||
      (actor.kind === "account" &&
        (!uuid.safeParse(actor.accountId).success ||
          actor.dataOwner !== actor.accountId)) ||
      !actor.capabilities.includes("business:body:read") ||
      (grant !== undefined && actor.grantRevision !== grant)
    )
      throw new AccessError("FORBIDDEN", 403);
    return actor;
  };
  return {
    async reject(principal, requestId, code, status) {
      const safeRequestId = uuid.safeParse(requestId).success
        ? requestId
        : crypto.randomUUID();
      let actor: BusinessPrincipal | null = null;
      if (principal) {
        try {
          actor = await revalidate(principal);
        } catch {
          /* No untrusted identity metadata. */
        }
      }
      await append(event("denied", safeRequestId, actor, null, null, code));
      if (code === "INVALID_INPUT" && [413, 415, 422].includes(status ?? 0))
        throw new AccessError("INVALID_INPUT", status, false, safeRequestId);
      throw failure(code, safeRequestId);
    },
    async read(principal, reader: BodyReaderPort, rawInput) {
      const requestId = uuid.safeParse(rawInput?.requestId).success
        ? rawInput.requestId
        : crypto.randomUUID();
      let actor: BusinessPrincipal | null = null;
      let input: ReadInput | null = null;
      let target: BodyTarget | null = null;
      try {
        actor = await revalidate(principal);
        await identity.authorize(principal, bodyRoute);
        actor = await fresh(principal);
        // The port has its own strict shape; requestId is server metadata, not an HTTP field.
        const keys = Object.keys(rawInput);
        const value = adminBodySchema.safeParse({
          contractVersion: CONTRACT_VERSION,
          kind: rawInput.kind,
          resourceId: rawInput.resourceId,
          page: rawInput.page,
          purpose: rawInput.purpose,
          ...(rawInput.expectedOwnerId !== undefined
            ? { expectedOwnerId: rawInput.expectedOwnerId }
            : {}),
        });
        if (
          keys.length !== (rawInput.expectedOwnerId === undefined ? 5 : 6) ||
          keys.some(
            (key) =>
              ![
                "kind",
                "resourceId",
                "page",
                "purpose",
                "requestId",
                "expectedOwnerId",
              ].includes(key),
          ) ||
          !uuid.safeParse(rawInput.requestId).success ||
          !value.success ||
          (rawInput.kind === "material_clean_page"
            ? rawInput.page === null
            : rawInput.page !== null)
        )
          throw new AccessError("INVALID_INPUT", 422);
        input = {
          kind: value.data.kind,
          resourceId: value.data.resourceId,
          page: value.data.page,
          purpose: value.data.purpose,
          ...(value.data.expectedOwnerId !== undefined
            ? { expectedOwnerId: value.data.expectedOwnerId }
            : {}),
          requestId,
        };
        // Never invoke the reader for identities rejected above. describe is metadata only.
        target = await reader.describe(
          input.kind,
          input.resourceId,
          input.page,
        );
        if (!target) throw new AccessError("NOT_FOUND", 404);
        if (
          input.expectedOwnerId !== undefined &&
          target.ownerId !== input.expectedOwnerId
        )
          throw new AccessError("NOT_FOUND", 404);
        if (!validTarget(target, input)) throw new Error("INVALID_BODY_TARGET");
      } catch (error) {
        return recordFailure("denied", requestId, actor, input, null, error);
      }
      const approved = event("approved", requestId, actor, input, target, null);
      try {
        await append(approved); // A failed/ignored INSERT or failed readback reads no body.
      } catch (error) {
        return recordFailure("denied", requestId, actor, input, target, error);
      }
      try {
        actor = await fresh(principal, actor!.grantRevision);
        const response = await reader.read(target!);
        const type = response.headers
          .get("Content-Type")
          ?.split(";")[0]
          .toLowerCase();
        if (
          ![
            "application/pdf",
            "application/json",
            "text/plain",
            "application/octet-stream",
            "image/png",
            "image/jpeg",
          ].includes(type || "")
        )
          throw new Error("UNSAFE_BODY_TYPE");
        const bytes = await readBytes(response, maxBodyBytes);
        if (type === "image/png" || type === "image/jpeg") {
          if (
            input!.kind !== "material_clean_page" ||
            !imageMagicMatches(type, bytes)
          )
            throw new Error("UNSAFE_IMAGE_TYPE");
        }
        actor = await fresh(principal, approved.grantRevision!);
        await append(event("succeeded", requestId, actor, input, target, null));
        actor = await fresh(principal, approved.grantRevision!);
        return new Response(bytes.slice().buffer as ArrayBuffer, {
          headers: {
            "Content-Type":
              type! +
              (type === "application/json" || type === "text/plain"
                ? ";charset=utf-8"
                : ""),
            "Content-Length": String(bytes.byteLength),
            "Cache-Control": "private, no-store",
            Vary: "Cookie",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Admin-Audit-Reference": approved.eventId,
            ...(type === "application/pdf" ||
            type === "application/octet-stream"
              ? {
                  "Content-Disposition": `attachment; filename="managed-body.${type === "application/pdf" ? "pdf" : "bin"}"`,
                }
              : {}),
          },
        });
      } catch (error) {
        return recordFailure("failed", requestId, actor, input, target, error);
      }
    },
  };
}

// Integration helper for the one exact new route. It performs authentication,
// Origin/CSRF/capability checks before consuming JSON, including denied audits.
// This does not register or modify any production route.
export async function handleAdminBodyRequest(
  request: Request,
  identity: AuditIdentity,
  audit: AuditPort,
  reader: BodyReaderPort,
): Promise<Response> {
  const requestId = crypto.randomUUID();
  let principal: TrustedPrincipal | null = null;
  const errorResponse = (error: unknown) => {
    const code = safeCode(error);
    const status = error instanceof AccessError ? error.status : 503;
    return Response.json(
      {
        contractVersion: CONTRACT_VERSION,
        error: { code, retryable: code === "UNAVAILABLE", requestId },
      },
      {
        status,
        headers: {
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  };
  try {
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.pathname !== bodyRoute.path ||
      url.search
    )
      await audit.reject(null, requestId, "NOT_FOUND");
    try {
      principal = await identity.resolve(request);
      if (!principal) throw new AccessError("AUTH_REQUIRED", 401);
      await identity.authorize(principal, bodyRoute);
    } catch (error) {
      const code = safeCode(error);
      await audit.reject(
        principal,
        requestId,
        code === "AUTH_REQUIRED" ||
          code === "FORBIDDEN" ||
          code === "INVALID_INPUT"
          ? code
          : "UNAVAILABLE",
        error instanceof AccessError ? error.status : undefined,
      );
    }
    const type = request.headers
      .get("Content-Type")
      ?.split(";")[0]
      .toLowerCase();
    if (type !== "application/json")
      await audit.reject(principal, requestId, "INVALID_INPUT", 415);
    const length = request.headers.get("Content-Length");
    if (
      length !== null &&
      (!/^\d+$/.test(length) || Number(length) > 16 * 1024)
    )
      await audit.reject(principal, requestId, "INVALID_INPUT", 413);
    let input: ReturnType<typeof adminBodySchema.parse>;
    try {
      const bytes = request.body
        ? await readRequestBytes(request.body, 16 * 1024)
        : new Uint8Array();
      input = adminBodySchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
    } catch (error) {
      return await audit.reject(
        principal,
        requestId,
        "INVALID_INPUT",
        error instanceof AccessError ? error.status : 422,
      );
    }
    return await audit.read(principal!, reader, {
      kind: input.kind,
      resourceId: input.resourceId,
      page: input.page,
      purpose: input.purpose,
      ...(input.expectedOwnerId !== undefined
        ? { expectedOwnerId: input.expectedOwnerId }
        : {}),
      requestId,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

async function readRequestBytes(
  body: ReadableStream<Uint8Array>,
  limit: number,
) {
  const stream = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await stream.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new AccessError("INVALID_INPUT", 413);
      chunks.push(next.value);
    }
  } catch (error) {
    await stream.cancel().catch(() => undefined);
    throw error;
  } finally {
    stream.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function imageMagicMatches(
  type: "image/png" | "image/jpeg",
  bytes: Uint8Array,
) {
  if (type === "image/png") {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    return (
      bytes.byteLength >= signature.length &&
      signature.every((value, index) => bytes[index] === value)
    );
  }
  return (
    bytes.byteLength >= 3 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255
  );
}
