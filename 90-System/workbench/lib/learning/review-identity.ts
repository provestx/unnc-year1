import { bytesHash } from "../intake/primitives";

// Each authenticated user and persisted evidence basis identify one review
// opening. Derivation is shared by client and server; it is not authorization.
export async function reviewOperationId(
  accountId: string,
  sessionId: string,
  answerId: string,
): Promise<string> {
  const digest = await bytesHash(
    new TextEncoder().encode(
      `unnc-review-open-v1:${accountId}:${sessionId}:${answerId}`,
    ),
  );
  const variant = ((parseInt(digest[16], 16) & 3) | 8).toString(16);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}
