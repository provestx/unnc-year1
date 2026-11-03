import { sha256 as newSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";

// This adapter is not an authorization or durable-operation boundary. Its
// caller must load a server-owned session and serialize part claims before use.
export const LARGE_UPLOAD_MAX_BYTES = 100_000_000;
export const LARGE_UPLOAD_PART_BYTES = 5 * 1024 * 1024;
export type LargeUploadSession = {
  ownerId: string;
  operationId: string;
  attemptId: string;
  uploadId: string;
  byteLength: number;
  originalSha256: string;
};
export type LargeUploadPart = { partNumber: number; etag: string; sha256: string; byteLength: number };
declare const verifiedBrand: unique symbol;
export type VerifiedLargeUpload = { readonly [verifiedBrand]: true };
const verifiedUploads = new WeakMap<object, { binding: string; version: string; bucket: R2Bucket }>();
const verificationBinding = (session: LargeUploadSession) => JSON.stringify([
  session.ownerId, session.operationId, session.attemptId, session.uploadId,
  session.byteLength, session.originalSha256,
]);
export function verifiedLargeUploadMatches(proof: VerifiedLargeUpload, session: LargeUploadSession): boolean {
  checkSession(session);
  return typeof proof === "object" && proof !== null && verifiedUploads.get(proof)?.binding === verificationBinding(session);
}

function invalid(): never { throw new IntakeError("INVALID_INPUT", 422); }
function objectKey(ownerId: string, operationId: string, attemptId: string): string {
  if (![ownerId, operationId, attemptId].every((value) => uuid.safeParse(value).success)) invalid();
  return `upload-staging/${ownerId}/${operationId}/${attemptId}`;
}
function checkSession(session: LargeUploadSession): string {
  const key = objectKey(session.ownerId, session.operationId, session.attemptId);
  if (typeof session.uploadId !== "string" || !session.uploadId || session.uploadId.length > 1024 ||
      !Number.isSafeInteger(session.byteLength) || session.byteLength < 1 || session.byteLength > LARGE_UPLOAD_MAX_BYTES ||
      !sha256.safeParse(session.originalSha256).success) invalid();
  return key;
}
function expectedPartLength(session: LargeUploadSession, number: number): number {
  const count = Math.ceil(session.byteLength / LARGE_UPLOAD_PART_BYTES);
  if (!Number.isSafeInteger(number) || number < 1 || number > count) invalid();
  return Math.min(LARGE_UPLOAD_PART_BYTES, session.byteLength - (number - 1) * LARGE_UPLOAD_PART_BYTES);
}

export class R2LargeUploadStorage {
  constructor(private readonly bucket: R2Bucket, private readonly beforeWrite?: () => Promise<void>) {}

  async begin(input: Omit<LargeUploadSession, "uploadId">): Promise<LargeUploadSession> {
    const key = objectKey(input.ownerId, input.operationId, input.attemptId);
    if (!Number.isSafeInteger(input.byteLength) || input.byteLength < 1 || input.byteLength > LARGE_UPLOAD_MAX_BYTES ||
        !sha256.safeParse(input.originalSha256).success) invalid();
    await this.beforeWrite?.();
    const upload = await this.bucket.createMultipartUpload(key, { httpMetadata: { contentType: "application/octet-stream", cacheControl: "private, no-store" } });
    const session = { ...input, uploadId: upload.uploadId };
    checkSession(session);
    return session;
  }

  async uploadPart(session: LargeUploadSession, partNumber: number, bytes: Uint8Array, expectedSha256: string): Promise<LargeUploadPart> {
    const key = checkSession(session);
    if (!(bytes instanceof Uint8Array) || bytes.length !== expectedPartLength(session, partNumber) ||
        !sha256.safeParse(expectedSha256).success || bytesToHex(newSha256(bytes)) !== expectedSha256) invalid();
    await this.beforeWrite?.();
    const part = await this.bucket.resumeMultipartUpload(key, session.uploadId).uploadPart(partNumber, bytes);
    if (part.partNumber !== partNumber || typeof part.etag !== "string" || !part.etag || part.etag.length > 1024)
      throw new IntakeError("UNAVAILABLE", 503, true);
    return { partNumber, etag: part.etag, sha256: expectedSha256, byteLength: bytes.length };
  }

  async complete(session: LargeUploadSession, parts: readonly LargeUploadPart[]): Promise<void> {
    const key = checkSession(session);
    const count = Math.ceil(session.byteLength / LARGE_UPLOAD_PART_BYTES);
    if (parts.length !== count || parts.some((part, index) => part.partNumber !== index + 1 ||
      part.byteLength !== expectedPartLength(session, index + 1) || !sha256.safeParse(part.sha256).success ||
      typeof part.etag !== "string" || !part.etag || part.etag.length > 1024)) invalid();
    await this.beforeWrite?.();
    await this.bucket.resumeMultipartUpload(key, session.uploadId).complete(parts.map(({ partNumber, etag }) => ({ partNumber, etag })));
  }

  // Verify a completed staging object with bounded memory before publishing it.
  // A missing object or failed verification must not be treated as completion.
  async verify(session: LargeUploadSession): Promise<VerifiedLargeUpload | null> {
    const object = await this.bucket.get(checkSession(session));
    if (!object || object.size !== session.byteLength || typeof object.version !== "string" || !object.version) return null;
    const reader = object.body.getReader();
    const digest = newSha256.create();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        count += item.value.byteLength;
        if (count > session.byteLength) { await reader.cancel(); return null; }
        digest.update(item.value);
      }
      if (count !== session.byteLength || bytesToHex(digest.digest()) !== session.originalSha256) return null;
      const proof = Object.freeze({}) as VerifiedLargeUpload;
      verifiedUploads.set(proof, { binding: verificationBinding(session), version: object.version, bucket: this.bucket });
      return proof;
    } finally { reader.releaseLock(); }
  }

  // Bounded random access for a parser. A proof is bound to one object version;
  // a replacement after verification cannot be read through that proof.
  async readVerifiedRange(session: LargeUploadSession, proof: VerifiedLargeUpload, offset: number, length: number): Promise<Uint8Array> {
    const key = checkSession(session), binding = verifiedUploads.get(proof);
    if (!binding || binding.bucket !== this.bucket || binding.binding !== verificationBinding(session) ||
        !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > 1024 * 1024 || offset + length > session.byteLength)
      invalid();
    const object = await this.bucket.get(key, { range: { offset, length } });
    if (!object || object.version !== binding.version || object.size !== session.byteLength) {
      if (object) await object.body.cancel();
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const result = new Uint8Array(length), reader = object.body.getReader();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        if (count + item.value.byteLength > length) { await reader.cancel(); throw new IntakeError("UNAVAILABLE", 503); }
        result.set(item.value, count); count += item.value.byteLength;
      }
      if (count !== length) throw new IntakeError("UNAVAILABLE", 503);
      return result;
    } finally { reader.releaseLock(); }
  }
}
