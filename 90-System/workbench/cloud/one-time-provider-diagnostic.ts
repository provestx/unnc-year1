// Temporary, fixed synthetic diagnostic. The marker is retained after removal
// so an interrupted or stale invocation cannot issue a second provider call.
import { z } from "zod";
import {
  resolveAccountIdentity,
  mutationOrigin,
  validAccountCsrf,
} from "./accounts";
import { readAccountAuthority } from "./access/grants";
import { sessionRole, type CloudEnv } from "./handler";
import { createProductionOpenAITransport } from "./production-openai";
import { prepareLunaTextRequest } from "./openai-luna-offline";
import { ModelNotSentError, ProviderHttpError } from "../lib/intake/errors";
const key = "diagnostic:openai-luna-20261103-once";
const expiresAt = Date.parse("2026-11-03T06:00:00Z");
const storedResult = z
  .object({
    state: z.enum(["started", "unknown", "accepted", "rejected", "not_sent"]),
    operation: z.literal("openai-luna-20261103-once"),
    billing: z.literal("unknown"),
    httpStatus: z.number().int().min(100).max(599).optional(),
    category: z
      .enum([
        "model_not_found",
        "permission_denied",
        "unsupported_country_region_territory",
        "insufficient_quota",
        "invalid_api_key",
        "account_deactivated",
        "invalid_request_error",
        "other",
      ])
      .optional(),
    requestId: z
      .string()
      .regex(/^req_[A-Za-z0-9]{10,80}$/)
      .optional(),
  })
  .strict();
const reply = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
export async function oneTimeProviderDiagnostic(
  request: Request,
  env: CloudEnv,
): Promise<Response> {
  if (request.method !== "POST" || !env.DB)
    return reply({ error: "unavailable" }, 405);
  const identity = await resolveAccountIdentity(env, request, sessionRole, {
    touchSession: false,
  });
  if (
    !identity ||
    identity.legacy ||
    identity.role !== "user" ||
    !["provest", "provestx"].includes(identity.username.toLowerCase())
  )
    return reply({ error: "forbidden" }, 403);
  const authority = await readAccountAuthority(env.DB, identity.id);
  if (!authority) return reply({ error: "forbidden" }, 403);
  try {
    await mutationOrigin(request);
  } catch {
    return reply({ error: "forbidden" }, 403);
  }
  if (!(await validAccountCsrf(request, identity)))
    return reply({ error: "forbidden" }, 403);
  if (Date.now() >= expiresAt || env.MODEL_PROVIDER !== "openai")
    return reply({ error: "unavailable" }, 503);
  return executeOnce(env);
}
// The already-configured production minute trigger is a trusted internal
// invocation. The same persistent claim also fences the authenticated route.
export async function scheduledOneTimeProviderDiagnostic(
  env: CloudEnv,
  cron: string,
): Promise<void> {
  if (
    !env.DB ||
    env.MODEL_PROVIDER !== "openai" ||
    cron !== "* * * * *" ||
    Date.now() >= expiresAt
  )
    return;
  await executeOnce(env);
}
async function executeOnce(env: CloudEnv): Promise<Response> {
  const started = JSON.stringify({
    state: "started",
    operation: "openai-luna-20261103-once",
    billing: "unknown",
  });
  const claimed = await env.DB.prepare(
    "INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(id) DO NOTHING RETURNING id",
  )
    .bind(key, started)
    .first();
  if (!claimed) {
    const previous = await env.DB.prepare(
      "SELECT payload FROM task_sync_state WHERE id=?",
    )
      .bind(key)
      .first<{ payload: string }>();
    try {
      const parsed = storedResult.safeParse(
        JSON.parse(previous?.payload ?? "null"),
      );
      return parsed.success
        ? reply(parsed.data)
        : reply({ state: "unknown" }, 503);
    } catch {
      return reply({ state: "unknown" }, 503);
    }
  }
  let result: Record<string, unknown> = {
    state: "unknown",
    operation: "openai-luna-20261103-once",
    billing: "unknown",
  };
  try {
    const body = JSON.stringify(
      prepareLunaTextRequest({
        system: "Return a JSON object with a single boolean ok field.",
        user: JSON.stringify({
          source: "Synthetic connection diagnostic only.",
          originalSha256: "0".repeat(64),
          upstreamOcrCaptureSha256: null,
        }),
        maxOutputTokens: 16,
        effort: "none",
      }),
    );
    const response = await createProductionOpenAITransport(
      env as CloudEnv & { readonly OPENAI_API_KEY?: string },
    )(body, AbortSignal.timeout(45_000), () => {});
    const rawId = response.headers.get("x-request-id");
    const requestId =
      rawId && /^req_[A-Za-z0-9]{10,80}$/.test(rawId) ? rawId : undefined;
    void response.body?.cancel().catch(() => undefined);
    result = {
      state: "accepted",
      operation: "openai-luna-20261103-once",
      billing: "unknown",
      ...(requestId ? { requestId } : {}),
    };
  } catch (error) {
    if (error instanceof ProviderHttpError)
      result = {
        state: "rejected",
        operation: "openai-luna-20261103-once",
        billing: "unknown",
        httpStatus: error.status,
        category: error.providerCategory ?? "other",
        ...(error.providerRequestId
          ? { requestId: error.providerRequestId }
          : {}),
      };
    else if (error instanceof ModelNotSentError)
      result = {
        state: "not_sent",
        operation: "openai-luna-20261103-once",
        billing: "unknown",
      };
  }
  const encoded = JSON.stringify(result);
  try {
    await env.DB.prepare(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?",
    )
      .bind(encoded, key, started)
      .run();
  } catch {
    return reply(
      {
        state: "unknown",
        operation: "openai-luna-20261103-once",
        billing: "unknown",
      },
      503,
    );
  }
  const saved = await env.DB.prepare(
    "SELECT payload FROM task_sync_state WHERE id=?",
  )
    .bind(key)
    .first<{ payload: string }>();
  return saved?.payload === encoded
    ? reply(result)
    : reply(
        {
          state: "unknown",
          operation: "openai-luna-20261103-once",
          billing: "unknown",
        },
        503,
      );
}
