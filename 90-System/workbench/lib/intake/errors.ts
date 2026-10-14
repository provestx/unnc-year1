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
