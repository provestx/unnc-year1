import {
  uuid,
  type Capability,
  type TrustedPrincipal,
} from "../stage2-contracts";
import { IntakeError } from "./errors";

export function account(
  principal: TrustedPrincipal,
  capability?: Capability,
): string {
  if (
    principal.kind !== "account" ||
    !uuid.safeParse(principal.accountId).success ||
    principal.dataOwner !== principal.accountId ||
    (capability && !principal.capabilities.includes(capability))
  )
    throw new IntakeError("FORBIDDEN", 403);
  return principal.accountId;
}
export function validId(id: string): string {
  if (!uuid.safeParse(id).success) throw new IntakeError("INVALID_INPUT");
  return id;
}
export function canonical(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, sorted(x)]),
          )
        : v;
  return JSON.stringify(sorted(value));
}
export async function bytesHash(bytes: Uint8Array): Promise<string> {
  const buffer = Uint8Array.from(bytes).buffer;
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
export const requestHash = (value: unknown) =>
  bytesHash(new TextEncoder().encode(canonical(value)));
export const visualImageRef = (owner: string, intake: string, page: number) =>
  `visual/${owner}/${intake}/${page}`;
export function privateResponse(
  bytes: Uint8Array,
  mediaType: string,
): Response {
  return new Response(Uint8Array.from(bytes).buffer, {
    headers: {
      "Content-Type": mediaType,
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Content-Disposition": "inline",
    },
  });
}
