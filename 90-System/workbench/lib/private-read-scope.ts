import { SupersededReadError } from "./read-reconciliation";

export const READ_SCOPE_REQUEST = "X-Workbench-Read-Scope";
export const READ_SCOPE_OWNER = "X-Workbench-Read-Owner";
export const READ_SCOPE_GRANT = "X-Workbench-Read-Grant";
export type PrivateReadScope = { ownerId: string; grantRevision: string };
export class PrivateReadScopeError extends Error {
  constructor() {
    super("Private response identity could not be confirmed");
    this.name = "PrivateReadScopeError";
  }
}
export function verifyPrivateReadScope(
  response: Response,
  expected: PrivateReadScope,
  current: PrivateReadScope | null,
): void {
  if (current !== expected) throw new SupersededReadError();
  // Preserve the existing typed 401/403/409/5xx handling. Error envelopes do
  // not certify a private result and need not carry identity response headers.
  if (!response.ok) return;
  let grant: string;
  try {
    const raw = response.headers.get(READ_SCOPE_GRANT);
    if (raw === null) throw new PrivateReadScopeError();
    grant = decodeURIComponent(raw);
  } catch {
    throw new PrivateReadScopeError();
  }
  if (
    response.headers.get(READ_SCOPE_OWNER) !== expected.ownerId ||
    grant !== expected.grantRevision
  )
    throw new PrivateReadScopeError();
}
export function scopedPrivateReadResponse(
  response: Response,
  expected: PrivateReadScope,
  current: () => PrivateReadScope | null,
): Response {
  verifyPrivateReadScope(response, expected, current());
  if (!response.ok || !response.body) return response;
  const reader = response.body.getReader();
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          verifyPrivateReadScope(response, expected, current());
          const item = await reader.read();
          verifyPrivateReadScope(response, expected, current());
          if (item.done) controller.close();
          else controller.enqueue(item.value);
        } catch (error) {
          await reader.cancel(error).catch(() => {});
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    }),
    {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    },
  );
}
