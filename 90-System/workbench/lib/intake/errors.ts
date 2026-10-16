import {
  CONTRACT_VERSION,
  uuid,
  type ContractError,
  type ErrorCode,
} from "../stage2-contracts";

export class IntakeError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status = 422,
    public readonly retryable = false,
  ) {
    super(code);
    this.name = "IntakeError";
  }
}
export class ProviderHttpError extends IntakeError {
  constructor(status: number) {
    super("UNAVAILABLE", status, status === 429 || status >= 500);
  }
}
// Only the server executor/transport can establish that provider dispatch never
// began. Ordinary network errors cannot carry this monetary refund decision.
export class ModelNotSentError extends IntakeError {
  constructor(code: ErrorCode = "UNAVAILABLE", status = 503) {
    super(code, status, true);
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
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
