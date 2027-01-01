import { accountFileWrite } from "../access/file-writes";
import { sha256 as newSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { createHash } from "node:crypto";
import { sha256, uuid } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { bytesHash, requestHash } from "../../lib/intake/primitives";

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
export type LargeUploadPart = {
  partNumber: number;
  etag: string;
  sha256: string;
  byteLength: number;
};
declare const verifiedBrand: unique symbol;
export type VerifiedLargeUpload = { readonly [verifiedBrand]: true };
declare const promotedBrand: unique symbol;
export type PromotedLargeUpload = {
  originalId: string;
  privateStorageKey: string;
  serverSha256: string;
  byteLength: number;
  readonly [promotedBrand]: true;
};
const verifiedUploads = new WeakMap<
  object,
  { binding: string; version: string; bucket: R2Bucket }
>();
const promotedUploads = new WeakMap<object, string>();
declare const originalBrand: unique symbol;
export type VerifiedOriginal = { readonly [originalBrand]: true };
// For backup only, originalId is the operation ID when stagingAttemptId is
// present. A partNumber names a separately persisted immutable mirror, not an
// inaccessible R2 multipart part.
export type LargeOriginal = {
  ownerId: string;
  originalId: string;
  byteLength: number;
  serverSha256: string;
  stagingAttemptId?: string;
  partNumber?: number;
  isolated?: true;
};
const verifiedOriginals = new WeakMap<
  object,
  { binding: string; version: string; bucket: R2Bucket }
>();
export function isolatedLargeOriginalKey(
  ownerId: string,
  originalId: string,
): string {
  if (!uuid.safeParse(ownerId).success || !uuid.safeParse(originalId).success)
    invalid();
  return `original/large/${ownerId}/${originalId}`;
}
export function isIsolatedLargeOriginal(
  ownerId: string,
  originalId: string,
  key: string,
): boolean {
  return key === isolatedLargeOriginalKey(ownerId, originalId);
}
export function largeOriginalIsolation(ref: {
  ownerId: string;
  originalId: string;
  privateStorageKey: string;
}): { isolated?: true } {
  return isIsolatedLargeOriginal(
    ref.ownerId,
    ref.originalId,
    ref.privateStorageKey,
  )
    ? { isolated: true }
    : {};
}
export function largeOriginalKey(value: LargeOriginal): string {
  if (
    !uuid.safeParse(value.ownerId).success ||
    !uuid.safeParse(value.originalId).success ||
    (value.stagingAttemptId !== undefined &&
      !uuid.safeParse(value.stagingAttemptId).success) ||
    (value.isolated !== undefined &&
      (value.isolated !== true || value.stagingAttemptId !== undefined)) ||
    (value.partNumber !== undefined &&
      (value.stagingAttemptId === undefined ||
        !Number.isSafeInteger(value.partNumber) ||
        value.partNumber < 1 ||
        value.partNumber > 20 ||
        value.byteLength > LARGE_UPLOAD_PART_BYTES)) ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength < 1 ||
    value.byteLength > LARGE_UPLOAD_MAX_BYTES ||
    !sha256.safeParse(value.serverSha256).success
  )
    invalid();
  return value.stagingAttemptId === undefined
    ? `original/${value.isolated ? "large/" : ""}${value.ownerId}/${value.originalId}`
    : value.partNumber === undefined
      ? `upload-staging/${value.ownerId}/${value.originalId}/${value.stagingAttemptId}`
      : `upload-parts/${value.ownerId}/${value.originalId}/${value.stagingAttemptId}/${value.partNumber}`;
}
const originalBinding = (value: LargeOriginal) =>
  JSON.stringify([
    value.ownerId,
    value.originalId,
    value.byteLength,
    value.serverSha256,
    value.stagingAttemptId ?? null,
    ...(value.partNumber === undefined ? [] : [value.partNumber]),
    ...(value.isolated ? ["isolated"] : []),
  ]);
const verificationBinding = (session: LargeUploadSession) =>
  JSON.stringify([
    session.ownerId,
    session.operationId,
    session.attemptId,
    session.uploadId,
    session.byteLength,
    session.originalSha256,
  ]);
export function verifiedLargeUploadMatches(
  proof: VerifiedLargeUpload,
  session: LargeUploadSession,
): boolean {
  checkSession(session);
  return (
    typeof proof === "object" &&
    proof !== null &&
    verifiedUploads.get(proof)?.binding === verificationBinding(session)
  );
}
export function promotedLargeUploadMatches(
  proof: PromotedLargeUpload,
  session: LargeUploadSession,
): boolean {
  checkSession(session);
  return (
    typeof proof === "object" &&
    proof !== null &&
    promotedUploads.get(proof) === verificationBinding(session)
  );
}

function invalid(): never {
  throw new IntakeError("INVALID_INPUT", 422);
}
function objectKey(
  ownerId: string,
  operationId: string,
  attemptId: string,
): string {
  if (
    ![ownerId, operationId, attemptId].every(
      (value) => uuid.safeParse(value).success,
    )
  )
    invalid();
  return `upload-staging/${ownerId}/${operationId}/${attemptId}`;
}
function checkSession(session: LargeUploadSession): string {
  const key = objectKey(
    session.ownerId,
    session.operationId,
    session.attemptId,
  );
  if (
    typeof session.uploadId !== "string" ||
    !session.uploadId ||
    session.uploadId.length > 1024 ||
    !Number.isSafeInteger(session.byteLength) ||
    session.byteLength < 1 ||
    session.byteLength > LARGE_UPLOAD_MAX_BYTES ||
    !sha256.safeParse(session.originalSha256).success
  )
    invalid();
  return key;
}
function expectedPartLength(
  session: LargeUploadSession,
  number: number,
): number {
  const count = Math.ceil(session.byteLength / LARGE_UPLOAD_PART_BYTES);
  if (!Number.isSafeInteger(number) || number < 1 || number > count) invalid();
  return Math.min(
    LARGE_UPLOAD_PART_BYTES,
    session.byteLength - (number - 1) * LARGE_UPLOAD_PART_BYTES,
  );
}
export function largeUploadPartMirrorKey(
  session: LargeUploadSession,
  number: number,
): string {
  checkSession(session);
  expectedPartLength(session, number);
  return `upload-parts/${session.ownerId}/${session.operationId}/${session.attemptId}/${number}`;
}
export async function largeUploadOriginalId(
  session: LargeUploadSession,
): Promise<string> {
  checkSession(session);
  const hash = await requestHash({
    namespace: "large-upload-original-v1",
    ownerId: session.ownerId,
    operationId: session.operationId,
  });
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

// Reuse only within the same Worker isolate and exact bucket binding. The cache
// contains version proofs, never file bytes, and is bounded by the adapter.
const verifiedVersionsByBucket = new WeakMap<R2Bucket, Map<string, string>>();

export class R2LargeUploadStorage {
  private readonly verifiedOriginalVersions: Map<string, string>;
  constructor(
    private readonly bucket: R2Bucket,
    private readonly beforeWrite?: () => Promise<void>,
    private readonly writeGate?: { run<T>(work: () => Promise<T>): Promise<T> },
    private readonly isolatedOriginals = false,
  ) {
    let versions = verifiedVersionsByBucket.get(bucket);
    if (!versions) {
      versions = new Map();
      verifiedVersionsByBucket.set(bucket, versions);
    }
    this.verifiedOriginalVersions = versions;
  }

  originalKey(ownerId: string, originalId: string): string {
    if (!uuid.safeParse(ownerId).success || !uuid.safeParse(originalId).success)
      invalid();
    return this.isolatedOriginals
      ? isolatedLargeOriginalKey(ownerId, originalId)
      : `original/${ownerId}/${originalId}`;
  }

  verifiedVersion(original: LargeOriginal, proof: VerifiedOriginal): string {
    const binding = verifiedOriginals.get(proof);
    if (
      !binding ||
      binding.bucket !== this.bucket ||
      binding.binding !== originalBinding(original)
    )
      invalid();
    return binding.version;
  }
  async matchesVerifiedVersion(
    original: LargeOriginal,
    version: string,
  ): Promise<boolean> {
    if (typeof version !== "string" || !version || version.length > 200)
      return false;
    const object = await this.bucket.head(largeOriginalKey(original));
    return (
      !!object &&
      object.size === original.byteLength &&
      object.version === version
    );
  }

  // The gate must hold a native writer ticket for the entire operation, not
  // merely check a lease before dispatch. The caller owns the ticket lifetime.
  private async write<T>(owner: string, work: () => Promise<T>): Promise<T> {
    await this.beforeWrite?.();
    return accountFileWrite(this.bucket, owner, () =>
      this.writeGate ? this.writeGate.run(work) : work(),
    );
  }

  // Candidate building block for protected in-flight backup. It is not wired
  // into uploads until the database snapshot and restore transitions can also
  // preserve and reconcile all pending states. Never overwrite a prior part.
  async mirrorPart(
    session: LargeUploadSession,
    number: number,
    bytes: Uint8Array,
    expectedSha256: string,
  ): Promise<void> {
    const key = largeUploadPartMirrorKey(session, number);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length !== expectedPartLength(session, number) ||
      !sha256.safeParse(expectedSha256).success ||
      bytesToHex(newSha256(bytes)) !== expectedSha256
    )
      invalid();
    await this.write(session.ownerId, () =>
      this.bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: "private, no-store",
        },
      }),
    );
    // A conditional conflict may be a prior identical write or a conflicting
    // object. Read and verify; neither response loss nor an ETag proves content.
    await this.readMirroredPart(session, number, expectedSha256);
  }
  async readMirroredPart(
    session: LargeUploadSession,
    number: number,
    expectedSha256: string,
  ): Promise<Uint8Array> {
    const key = largeUploadPartMirrorKey(session, number),
      expectedLength = expectedPartLength(session, number);
    if (!sha256.safeParse(expectedSha256).success) invalid();
    const object = await this.bucket.get(key);
    if (
      !object ||
      object.size !== expectedLength ||
      typeof object.version !== "string" ||
      !object.version
    ) {
      if (object) await object.body.cancel();
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const result = new Uint8Array(expectedLength),
      reader = object.body.getReader(),
      digest = newSha256.create();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        if (count + item.value.length > expectedLength) {
          await reader.cancel();
          throw new IntakeError("SOURCE_UNAVAILABLE", 403);
        }
        result.set(item.value, count);
        count += item.value.length;
        digest.update(item.value);
      }
      if (
        count !== expectedLength ||
        bytesToHex(digest.digest()) !== expectedSha256
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      return result;
    } finally {
      reader.releaseLock();
    }
  }

  async originalLength(
    ownerId: string,
    originalId: string,
    isolated = false,
  ): Promise<number | null> {
    if (!uuid.safeParse(ownerId).success || !uuid.safeParse(originalId).success)
      invalid();
    const key = isolated
        ? isolatedLargeOriginalKey(ownerId, originalId)
        : `original/${ownerId}/${originalId}`,
      object = await this.bucket.head(key);
    if (!object) return null;
    if (
      object.key !== key ||
      !Number.isSafeInteger(object.size) ||
      object.size < 1 ||
      object.size > LARGE_UPLOAD_MAX_BYTES
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return object.size;
  }

  async begin(
    input: Omit<LargeUploadSession, "uploadId">,
  ): Promise<LargeUploadSession> {
    const key = objectKey(input.ownerId, input.operationId, input.attemptId);
    if (
      !Number.isSafeInteger(input.byteLength) ||
      input.byteLength < 1 ||
      input.byteLength > LARGE_UPLOAD_MAX_BYTES ||
      !sha256.safeParse(input.originalSha256).success
    )
      invalid();
    const upload = await this.write(input.ownerId, () =>
      this.bucket.createMultipartUpload(key, {
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: "private, no-store",
        },
      }),
    );
    const session = { ...input, uploadId: upload.uploadId };
    checkSession(session);
    return session;
  }

  async uploadPart(
    session: LargeUploadSession,
    partNumber: number,
    bytes: Uint8Array,
    expectedSha256: string,
  ): Promise<LargeUploadPart> {
    const key = checkSession(session);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length !== expectedPartLength(session, partNumber) ||
      !sha256.safeParse(expectedSha256).success
    )
      invalid();
    const partBytes = Uint8Array.from(bytes);
    if ((await bytesHash(partBytes)) !== expectedSha256) invalid();
    const part = await this.write(session.ownerId, () =>
      this.bucket
        .resumeMultipartUpload(key, session.uploadId)
        .uploadPart(partNumber, partBytes),
    );
    if (
      part.partNumber !== partNumber ||
      typeof part.etag !== "string" ||
      !part.etag ||
      part.etag.length > 1024
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    return {
      partNumber,
      etag: part.etag,
      sha256: expectedSha256,
      byteLength: partBytes.length,
    };
  }

  async complete(
    session: LargeUploadSession,
    parts: readonly LargeUploadPart[],
  ): Promise<void> {
    const key = checkSession(session);
    const count = Math.ceil(session.byteLength / LARGE_UPLOAD_PART_BYTES);
    if (
      parts.length !== count ||
      parts.some(
        (part, index) =>
          part.partNumber !== index + 1 ||
          part.byteLength !== expectedPartLength(session, index + 1) ||
          !sha256.safeParse(part.sha256).success ||
          typeof part.etag !== "string" ||
          !part.etag ||
          part.etag.length > 1024,
      )
    )
      invalid();
    await this.write(session.ownerId, () =>
      this.bucket
        .resumeMultipartUpload(key, session.uploadId)
        .complete(parts.map(({ partNumber, etag }) => ({ partNumber, etag }))),
    );
  }

  // Verify a completed staging object with bounded memory before publishing it.
  // A missing object or failed verification must not be treated as completion.
  async verify(
    session: LargeUploadSession,
  ): Promise<VerifiedLargeUpload | null> {
    const object = await this.bucket.get(checkSession(session));
    if (
      !object ||
      object.size !== session.byteLength ||
      typeof object.version !== "string" ||
      !object.version
    )
      return null;
    const reader = object.body.getReader();
    const digest = createHash("sha256");
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        count += item.value.byteLength;
        if (count > session.byteLength) {
          await reader.cancel();
          return null;
        }
        digest.update(item.value);
      }
      if (
        count !== session.byteLength ||
        digest.digest("hex") !== session.originalSha256
      )
        return null;
      const proof = Object.freeze({}) as VerifiedLargeUpload;
      verifiedUploads.set(proof, {
        binding: verificationBinding(session),
        version: object.version,
        bucket: this.bucket,
      });
      return proof;
    } finally {
      reader.releaseLock();
    }
  }

  // Bounded random access for a parser. A proof is bound to one object version;
  // a replacement after verification cannot be read through that proof.
  async readVerifiedRange(
    session: LargeUploadSession,
    proof: VerifiedLargeUpload,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    const key = checkSession(session),
      binding = verifiedUploads.get(proof);
    if (
      !binding ||
      binding.bucket !== this.bucket ||
      binding.binding !== verificationBinding(session) ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 1024 * 1024 ||
      offset + length > session.byteLength
    )
      invalid();
    const object = await this.bucket.get(key, { range: { offset, length } });
    if (
      !object ||
      object.version !== binding.version ||
      object.size !== session.byteLength
    ) {
      if (object) await object.body.cancel();
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const result = new Uint8Array(length),
      reader = object.body.getReader();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        if (count + item.value.byteLength > length) {
          await reader.cancel();
          throw new IntakeError("UNAVAILABLE", 503);
        }
        result.set(item.value, count);
        count += item.value.byteLength;
      }
      if (count !== length) throw new IntakeError("UNAVAILABLE", 503);
      return result;
    } finally {
      reader.releaseLock();
    }
  }

  // The caller must load and authorize this original from its intake or
  // material record first. Proofs are local to this adapter and R2 version.
  async verifyOriginal(
    original: LargeOriginal,
    signal?: AbortSignal,
    trustedVersion?: string,
  ): Promise<VerifiedOriginal | null> {
    if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    const key = largeOriginalKey(original),
      binding = originalBinding(original),
      cached = this.verifiedOriginalVersions.get(binding);
    const metadata = await this.bucket.head(key);
    if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    if (!metadata || metadata.size !== original.byteLength || !metadata.version)
      return null;
    const nativeSha = metadata.checksums?.sha256;
    const matchesNativeSha =
      nativeSha instanceof ArrayBuffer &&
      nativeSha.byteLength === 32 &&
      bytesToHex(new Uint8Array(nativeSha)) === original.serverSha256;
    if (nativeSha && !matchesNativeSha) return null;
    const matchesTrustedVersion =
      typeof trustedVersion === "string" &&
      trustedVersion.length > 0 &&
      trustedVersion.length <= 200 &&
      metadata.version === trustedVersion;
    // R2 verifies SHA-256 supplied to put(), and binds that checksum to this
    // immutable object version. Legacy or multipart objects without one still
    // require a full read and digest once, after which the persisted immutable
    // version allows subsequent wakeup rounds to verify via head() alone.
    if (
      metadata.version === cached ||
      matchesNativeSha ||
      matchesTrustedVersion
    ) {
      this.verifiedOriginalVersions.delete(binding);
      this.verifiedOriginalVersions.set(binding, metadata.version);
      if (this.verifiedOriginalVersions.size > 32)
        this.verifiedOriginalVersions.delete(
          this.verifiedOriginalVersions.keys().next().value!,
        );
      const proof = Object.freeze({}) as VerifiedOriginal;
      verifiedOriginals.set(proof, {
        binding,
        version: metadata.version,
        bucket: this.bucket,
      });
      return proof;
    }
    this.verifiedOriginalVersions.delete(binding);
    const object = await this.bucket.get(key);
    if (!object) return null;
    if (
      object.size !== original.byteLength ||
      typeof object.version !== "string" ||
      !object.version
    ) {
      await object.body.cancel();
      return null;
    }
    const reader = object.body.getReader(),
      digest = createHash("sha256");
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
        if (item.done) break;
        count += item.value.byteLength;
        if (count > original.byteLength) {
          await reader.cancel();
          return null;
        }
        digest.update(item.value);
      }
      if (
        count !== original.byteLength ||
        digest.digest("hex") !== original.serverSha256
      )
        return null;
      const proof = Object.freeze({}) as VerifiedOriginal;
      verifiedOriginals.set(proof, {
        binding,
        version: object.version,
        bucket: this.bucket,
      });
      this.verifiedOriginalVersions.delete(binding);
      this.verifiedOriginalVersions.set(binding, object.version);
      if (this.verifiedOriginalVersions.size > 32)
        this.verifiedOriginalVersions.delete(
          this.verifiedOriginalVersions.keys().next().value!,
        );
      return proof;
    } finally {
      signal?.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }
  async readOriginalRange(
    original: LargeOriginal,
    proof: VerifiedOriginal,
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const key = largeOriginalKey(original),
      binding = verifiedOriginals.get(proof);
    if (
      !binding ||
      binding.bucket !== this.bucket ||
      binding.binding !== originalBinding(original) ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 1024 * 1024 ||
      offset + length > original.byteLength
    )
      invalid();
    if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    const object = await this.bucket.get(key, { range: { offset, length } });
    if (
      !object ||
      object.version !== binding.version ||
      object.size !== original.byteLength
    ) {
      if (object) await object.body.cancel();
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const result = new Uint8Array(length),
      reader = object.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
        count += item.value.byteLength;
        if (count > length) {
          await reader.cancel();
          throw new IntakeError("UNAVAILABLE", 503);
        }
        result.set(item.value, count - item.value.byteLength);
      }
      if (signal?.aborted || count !== length)
        throw new IntakeError("UNAVAILABLE", 503);
      return result;
    } finally {
      signal?.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }
  async readOriginalMetadata(
    original: LargeOriginal,
    proof: VerifiedOriginal,
  ): Promise<{ http: Record<string, string>; custom: Record<string, string> }> {
    const key = largeOriginalKey(original),
      binding = verifiedOriginals.get(proof);
    if (
      !binding ||
      binding.bucket !== this.bucket ||
      binding.binding !== originalBinding(original)
    )
      invalid();
    const object = await this.bucket.get(key);
    if (!object) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    try {
      if (
        object.version !== binding.version ||
        object.size !== original.byteLength ||
        !object.httpMetadata ||
        !object.customMetadata
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      const http = Object.fromEntries(
        Object.entries(object.httpMetadata)
          .filter(([, value]) => value !== undefined)
          .map(([name, value]) => [
            name,
            value instanceof Date ? value.toISOString() : value,
          ]),
      ) as Record<string, string>;
      return { http, custom: { ...object.customMetadata } };
    } finally {
      await object.body.cancel();
    }
  }

  // The caller must first persist a publication intent and later atomically
  // bind the returned original to the intake. Never overwrite an existing key.
  async promote(
    session: LargeUploadSession,
    proof: VerifiedLargeUpload,
  ): Promise<PromotedLargeUpload> {
    const key = checkSession(session),
      binding = verifiedUploads.get(proof);
    if (
      !binding ||
      binding.bucket !== this.bucket ||
      binding.binding !== verificationBinding(session)
    )
      invalid();
    const originalId = await largeUploadOriginalId(session);
    const privateStorageKey = this.originalKey(session.ownerId, originalId);
    const source = await this.bucket.get(key);
    if (
      !source ||
      source.version !== binding.version ||
      source.size !== session.byteLength
    ) {
      if (source) await source.body.cancel();
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    // R2 accepts a streamed PUT only when its length is known. Keep the copy
    // bounded using the runtime's fixed-length stream rather than buffering it.
    let written: R2Object | null;
    try {
      written = await this.write(session.ownerId, async () => {
        const bridge = new FixedLengthStream(session.byteLength),
          abort = new AbortController();
        const piping = source.body.pipeTo(bridge.writable, {
          signal: abort.signal,
        });
        let result: R2Object | null;
        try {
          result = await this.bucket.put(privateStorageKey, bridge.readable, {
            onlyIf: { etagDoesNotMatch: "*" },
            sha256: session.originalSha256,
            httpMetadata: {
              contentType: "application/octet-stream",
              cacheControl: "private, no-store",
            },
          });
          if (!result) abort.abort();
          await piping.catch((error) => {
            if (result) throw error;
          });
          return result;
        } catch (error) {
          abort.abort();
          await piping.catch(() => {});
          throw error;
        }
      });
    } catch (error) {
      try {
        await source.body.cancel();
      } catch {
        /* The copy may already have owned the stream. */
      }
      throw error;
    }
    if (!written) {
      try {
        await source.body.cancel();
      } catch {
        /* The conditional put may already own the stream. */
      }
      // A previous attempt may have committed but lost its response. Re-read
      // and hash the destination; same key alone is never proof of identity.
      const existing = await this.bucket.get(privateStorageKey);
      if (!existing || existing.size !== session.byteLength)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const reader = existing.body.getReader(),
        digest = createHash("sha256");
      let count = 0;
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          count += item.value.byteLength;
          if (count > session.byteLength) {
            await reader.cancel();
            throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
          }
          digest.update(item.value);
        }
        if (
          count !== session.byteLength ||
          digest.digest("hex") !== session.originalSha256
        )
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      } finally {
        reader.releaseLock();
      }
    } else if (written.size !== session.byteLength) {
      throw new IntakeError("UNAVAILABLE", 503);
    }
    const promoted = Object.freeze({
      originalId,
      privateStorageKey,
      serverSha256: session.originalSha256,
      byteLength: session.byteLength,
    }) as PromotedLargeUpload;
    promotedUploads.set(promoted, verificationBinding(session));
    return promoted;
  }
  async deleteStaging(session: LargeUploadSession): Promise<void> {
    const key = checkSession(session);
    if (typeof this.bucket.delete === "function") await this.bucket.delete(key);
  }
}
