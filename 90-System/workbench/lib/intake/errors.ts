import {
  CONTRACT_VERSION,
  uuid,
  type ContractError,
  type ErrorCode,
} from "../stage2-contracts";
import {
  parseUploadResourceDiagnostic,
  type UploadResourceDiagnostic,
} from "./upload-resource-error";

export class IntakeError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status = 422,
    public readonly retryable = false,
    public readonly failureReason?:
      | "source_characters"
      | "request_bytes"
      | "parsed_characters"
      | "parser_limit"
      | "parser_rejected"
      | "parser_timeout"
      | "parser_range"
      | "parser_render"
      | "parser_engine"
      | "model_slots_busy"
      | "model_window_closed"
      | "model_not_sent"
      | "source_unavailable"
      | "persist_payload"
      | "derived_image_budget",
    public readonly reason?: "still-processing" | "state-changed",
  ) {
    super(code);
    this.name = "IntakeError";
  }
}
export class UploadResourceError extends IntakeError {
  constructor(public readonly diagnostic: UploadResourceDiagnostic) {
    // Pending-intake cap is a definite admission refusal once the write did
    // not land. Daily-byte observations after an uncertain write stay 503.
    const definite =
      diagnostic.stage === "preflight" ||
      diagnostic.reason === "ACTIVE_INTAKES";
    super(
      definite ? "USAGE_LIMIT" : "UNAVAILABLE",
      definite ? 429 : 503,
      !definite,
    );
  }
}
export function uploadResourceErrorHeaders(
  error: unknown,
  requestId: string,
): Record<string, string> {
  if (
    !(error instanceof UploadResourceError) ||
    !uuid.safeParse(requestId).success
  )
    return {};
  const safe = parseUploadResourceDiagnostic(
    error.diagnostic?.reason,
    error.diagnostic?.stage,
  );
  if (!safe) return {};
  try {
    console.warn(
      JSON.stringify({ step: "intake_upload_resource", requestId, ...safe }),
    );
  } catch {
    /* Diagnostics must not replace the original result. */
  }
  return {
    "X-Workbench-Upload-Reason": safe.reason,
    "X-Workbench-Upload-Stage": safe.stage,
  };
}
export type ProviderErrorCategory =
  | "model_not_found"
  | "permission_denied"
  | "unsupported_country_region_territory"
  | "insufficient_quota"
  | "invalid_api_key"
  | "account_deactivated"
  | "invalid_request_error"
  | "other";
export class ProviderHttpError extends IntakeError {
  constructor(
    status: number,
    public readonly providerCategory?: ProviderErrorCategory,
    public readonly providerRequestId?: string,
  ) {
    super("UNAVAILABLE", status, status === 429 || status >= 500);
  }
}
// Only the server executor/transport can establish that provider dispatch never
// began. Ordinary network errors cannot carry this monetary refund decision.
export class ModelNotSentError extends IntakeError {
  constructor(
    code: ErrorCode = "UNAVAILABLE",
    status = 503,
    retryable = true,
    failureReason?: IntakeError["failureReason"],
  ) {
    super(code, status, retryable, failureReason);
    this.name = "ModelNotSentError";
  }
}
export function logIntakeFailure(
  step:
    | "assembly"
    | "deepseek"
    | "intake_background"
    | "intake_dispatch"
    | "intake_parse"
    | "intake_draft"
    | "intake_wait_until",
  error: unknown,
  intakeId?: string,
) {
  const status =
    error instanceof ProviderHttpError &&
    Number.isInteger(error.status) &&
    error.status >= 100 &&
    error.status <= 599
      ? error.status
      : undefined;
  console.error(
    JSON.stringify({
      step,
      code: status ? `HTTP_${Math.floor(status / 100)}XX` : "UNAVAILABLE",
      ...(status ? { status } : {}),
      ...(uuid.safeParse(intakeId).success ? { intakeId } : {}),
    }),
  );
}
export function errorResponse(error: unknown, requestId: string): Response {
  if (!uuid.safeParse(requestId).success) requestId = crypto.randomUUID();
  const safe =
    error instanceof IntakeError
      ? error
      : new IntakeError("UNAVAILABLE", 503, true);
  const body: ContractError = {
    contractVersion: CONTRACT_VERSION,
    error: { code: safe.code, retryable: safe.retryable, requestId },
  };
  return Response.json(body, {
    status: safe.status,
    headers: {
      ...uploadResourceErrorHeaders(error, requestId),
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
