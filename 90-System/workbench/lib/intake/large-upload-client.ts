import { sha256 as newSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { CONTRACT_VERSION, sha256, uuid } from "../stage2-contracts";
import { IntakeClientError, largeUploadLimitError } from "./client";
import {
  MAX_EXISTING_UPLOAD_BYTES as MAX_BYTES,
  MAX_NEW_UPLOAD_BYTES,
} from "./upload-limits";

const PART_BYTES = 5 * 1024 * 1024;
// File/Blob data is immutable. Retain a digest only while the exact File
// object remains alive, so background preparation and staging share one read.
const fileDigests = new WeakMap<File, string>();
const progressSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    revision: uuid,
    state: z.enum([
      "starting",
      "uploading",
      "writing",
      "completing",
      "verifying",
      "verified",
      "published",
      "unknown",
      "failed",
    ]),
    restartRequired: z.literal(true).optional(),
    byteLength: z.number().int().min(1).max(MAX_BYTES),
    originalSha256: sha256,
    completedParts: z.number().int().min(0).max(20),
    totalParts: z.number().int().min(1).max(20),
    filename: z.string().min(1).max(200),
    courseId: uuid,
    generateExercises: z.boolean(),
    reviewBeforeArchive: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      value.completedParts <= value.totalParts &&
      value.totalParts === Math.ceil(value.byteLength / PART_BYTES) &&
      (!["verified", "published"].includes(value.state) ||
        value.completedParts === value.totalParts) &&
      (!value.restartRequired || value.state === "unknown"),
  );
export type LargeUploadProgress = z.infer<typeof progressSchema>;
type Options = {
  operationId: string;
  courseId: string;
  generateExercises: boolean;
  reviewBeforeArchive: boolean;
  csrfToken: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
  restartUnknown?: boolean;
  restartRestored?: boolean;
  resumeUncertain?: boolean;
  resumeExisting?: boolean;
  resumePublished?: boolean;
  onProgress?: (progress: LargeUploadProgress) => void;
};

export async function hashLargeUploadFile(
  file: File,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
  const cached = fileDigests.get(file);
  if (cached) return cached;
  const digest = newSha256.create();
  for (let offset = 0; offset < file.size; offset += PART_BYTES) {
    if (signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
    const bytes = new Uint8Array(
      await file
        .slice(offset, Math.min(offset + PART_BYTES, file.size))
        .arrayBuffer(),
    );
    if (signal.aborted) throw new IntakeClientError("NETWORK_ERROR", true);
    if (bytes.length !== Math.min(PART_BYTES, file.size - offset))
      throw new IntakeClientError("INVALID_INPUT");
    digest.update(bytes);
  }
  const result = bytesToHex(digest.digest());
  fileDigests.set(file, result);
  return result;
}

// The caller must persist operationId before calling; never mint a new one to
// recover a lost response. A verified result is staging only, not publication.
export async function stageLargeUpload(
  file: File,
  options: Options,
): Promise<LargeUploadProgress> {
  if (
    !uuid.safeParse(options.operationId).success ||
    !uuid.safeParse(options.courseId).success ||
    !options.csrfToken ||
    !file.name ||
    file.name.length > 200 ||
    !/^[^\x00-\x1f\x7f/\\]+$/.test(file.name) ||
    !/\.(?:pdf|docx|pptx|png|jpe?g)$/i.test(file.name) ||
    file.size < 1 ||
    file.size > MAX_BYTES ||
    (file.size > MAX_NEW_UPLOAD_BYTES && !options.resumeExisting)
  )
    throw new IntakeClientError("INVALID_INPUT");
  const checkAbort = () => {
    if (options.signal.aborted)
      throw new IntakeClientError("NETWORK_ERROR", true);
  };
  const read = async (offset: number) => {
    checkAbort();
    const bytes = new Uint8Array(
      await file
        .slice(offset, Math.min(offset + PART_BYTES, file.size))
        .arrayBuffer(),
    );
    checkAbort();
    if (bytes.length !== Math.min(PART_BYTES, file.size - offset))
      throw new IntakeClientError("INVALID_INPUT");
    return bytes;
  };
  const originalSha256 = await hashLargeUploadFile(file, options.signal);
  const request = async (
    path: string,
    method: "GET" | "POST",
    payload?: object | Uint8Array,
    headers: Record<string, string> = {},
  ): Promise<LargeUploadProgress> => {
    checkAbort();
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(
        `/api/local/v2/intake/${path}`,
        {
          method,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([
            options.signal,
            AbortSignal.timeout(method === "GET" ? 15_000 : 120_000),
          ]),
          headers: {
            Accept: "application/json",
            ...(method === "POST"
              ? { "X-Workbench-CSRF": options.csrfToken }
              : {}),
            ...headers,
          },
          ...(payload instanceof Uint8Array
            ? { body: Uint8Array.from(payload).buffer }
            : payload
              ? { body: JSON.stringify(payload) }
              : {}),
        },
      );
    } catch {
      throw new IntakeClientError("NETWORK_ERROR", true);
    }
    if (!response.ok && !(method === "POST" && response.status === 429))
      throw new IntakeClientError("UNAVAILABLE", true, response.status);
    const reader = response.body?.getReader();
    if (!reader) throw new IntakeClientError("INVALID_RESPONSE", true);
    const chunks: Uint8Array[] = [];
    let count = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        count += item.value.length;
        if (count > 16 * 1024) {
          await reader.cancel();
          throw new IntakeClientError("INVALID_RESPONSE", true);
        }
        chunks.push(item.value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(count);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new IntakeClientError("INVALID_RESPONSE", true);
    }
    if (!response.ok)
      throw (
        largeUploadLimitError(response, raw) ??
        new IntakeClientError("UNAVAILABLE", true, response.status)
      );
    const result = progressSchema.safeParse(raw);
    if (
      !result.success ||
      result.data.operationId !== options.operationId ||
      result.data.byteLength !== file.size ||
      result.data.originalSha256 !== originalSha256 ||
      result.data.filename !== file.name ||
      result.data.courseId !== options.courseId ||
      result.data.generateExercises !== options.generateExercises ||
      result.data.reviewBeforeArchive !== options.reviewBeforeArchive
    )
      throw new IntakeClientError("INVALID_RESPONSE", true);
    options.onProgress?.(result.data);
    return result.data;
  };
  const continueUncertain = (value: LargeUploadProgress) =>
    options.resumeUncertain &&
    value.restartRequired !== true &&
    (value.state === "unknown" || value.state === "writing")
      ? {
          ...value,
          state:
            value.completedParts < value.totalParts
              ? ("uploading" as const)
              : ("verifying" as const),
        }
      : value;
  const waitBackoff = async (ms: number) => {
    checkAbort();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        options.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new IntakeClientError("NETWORK_ERROR", true));
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  const readStatus = () =>
    request(
      `large-status?${new URLSearchParams({ operationId: options.operationId })}`,
      "GET",
    );
  // A lost part response can coincide with a brief outage. Retry only
  // the read, once, and require the same validated evidence before resuming.
  const status = async () => {
    try {
      return await readStatus();
    } catch (error) {
      if (
        !(error instanceof IntakeClientError) ||
        !(
          error.code === "NETWORK_ERROR" ||
          (error.status !== null &&
            [408, 500, 502, 503, 504].includes(error.status))
        )
      )
        throw error;
      await waitBackoff(500);
      return readStatus();
    }
  };
  const operation = {
    contractVersion: CONTRACT_VERSION,
    operationId: options.operationId,
  };
  let restored: LargeUploadProgress | undefined;
  if (
    file.size > MAX_NEW_UPLOAD_BYTES ||
    options.resumePublished ||
    options.restartRestored
  ) {
    // The authenticated status must bind the original operation, file digest,
    // owner and options before any old, larger upload can resume.
    try {
      restored = await status();
    } catch (failure) {
      // A lost first request may have left no record. Only an authoritative
      // absence permits a start, still bound to the original operation.
      if (
        !(failure instanceof IntakeClientError) ||
        failure.status !== 404 ||
        file.size > MAX_NEW_UPLOAD_BYTES ||
        options.resumePublished
      )
        throw failure;
    }
    if (options.resumePublished && restored?.state !== "published")
      throw new IntakeClientError("INVALID_RESPONSE", true);
  }
  let current: LargeUploadProgress;
  if (restored) current = restored;
  else
    try {
      current = await request(
        "large-start",
        "POST",
        {
          ...operation,
          filename: file.name,
          byteLength: file.size,
          originalSha256,
          courseId: options.courseId,
          generateExercises: options.generateExercises,
          reviewBeforeArchive: options.reviewBeforeArchive,
        },
        { "Content-Type": "application/json" },
      );
    } catch (failure) {
      if (failure instanceof IntakeClientError && failure.uploadResource)
        throw failure;
      try {
        current = await status();
      } catch {
        throw failure;
      }
    }
  if (
    (options.restartUnknown &&
      ["starting", "writing", "unknown"].includes(current.state)) ||
    (options.restartRestored &&
      current.state === "unknown" &&
      current.restartRequired === true)
  ) {
    try {
      current = await request("large-restart", "POST", operation, {
        "Content-Type": "application/json",
      });
    } catch (failure) {
      if (failure instanceof IntakeClientError && failure.uploadResource)
        throw failure;
      try {
        current = await status();
      } catch {
        throw failure;
      }
    }
  }
  const isResumableUncertain = (value: LargeUploadProgress) =>
    value.restartRequired !== true &&
    (value.state === "unknown" || value.state === "writing");
  const isRetryableFailure = (failure: unknown) =>
    !(
      failure instanceof IntakeClientError &&
      failure.status !== null &&
      [400, 401, 403, 404, 409, 413, 415, 422].includes(failure.status)
    );
  current = continueUncertain(current);
  if (isResumableUncertain(current)) {
    current = {
      ...current,
      state:
        current.completedParts < current.totalParts
          ? ("uploading" as const)
          : ("verifying" as const),
    };
  }
  const hashChunk = async (bytes: Uint8Array): Promise<string> => {
    if (globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        Uint8Array.from(bytes).buffer,
      );
      return bytesToHex(new Uint8Array(digest));
    }
    return bytesToHex(newSha256(bytes));
  };
  let partAttempts = 0;
  while (
    current.state === "uploading" &&
    current.completedParts < current.totalParts
  ) {
    const number = current.completedParts + 1,
      bytes = await read((number - 1) * PART_BYTES);
    try {
      const partSha = await hashChunk(bytes);
      current = await request("large-part", "POST", bytes, {
        "Content-Type": "application/octet-stream",
        "X-Upload-Operation": options.operationId,
        "X-Upload-Part-Number": String(number),
        "X-Upload-Part-Sha256": partSha,
      });
      // A 2xx response without progress is not proof of receipt. Never
      // upload the same bytes in an unbounded loop, or rewind accepted parts.
      if (current.completedParts < number && current.state === "uploading")
        throw new IntakeClientError("INVALID_RESPONSE", true);
      partAttempts = 0;
    } catch (failure) {
      if (failure instanceof IntakeClientError && failure.uploadResource)
        throw failure;
      try {
        current = await status();
      } catch {
        throw failure;
      }
      // Only continue when the durable status proves this exact part completed.
      if (current.completedParts >= number) {
        partAttempts = 0;
        continue;
      }
      if (current.completedParts < number - 1)
        throw new IntakeClientError("INVALID_RESPONSE", true);
      if (
        failure instanceof IntakeClientError &&
        failure.code === "INVALID_RESPONSE"
      )
        return current;
      // A lost response or transient R2/network failure that left the exact
      // part claim resumable (without restartRequired) can be safely retried
      // with the same operationId and part hash.
      if (
        isRetryableFailure(failure) &&
        partAttempts < 3 &&
        (current.state === "uploading" || isResumableUncertain(current))
      ) {
        partAttempts += 1;
        await waitBackoff(400 * 2 ** (partAttempts - 1));
        if (current.state !== "uploading")
          current = { ...current, state: "uploading" as const };
        continue;
      }
      return current;
    }
  }
  current = continueUncertain(current);
  const canFinish = (value: LargeUploadProgress) =>
    value.completedParts === value.totalParts &&
    (value.state === "uploading" ||
      value.state === "completing" ||
      value.state === "verifying" ||
      isResumableUncertain(value));
  for (let finishAttempts = 0; canFinish(current); finishAttempts += 1) {
    try {
      current = await request("large-finish", "POST", operation, {
        "Content-Type": "application/json",
      });
      if (current.state === "verified" || current.state === "published")
        return current;
      if (finishAttempts >= 3 || !canFinish(current)) return current;
      await waitBackoff(600 * 2 ** finishAttempts);
    } catch (failure) {
      if (failure instanceof IntakeClientError && failure.uploadResource)
        throw failure;
      try {
        current = await status();
      } catch {
        throw failure;
      }
      if (current.state === "verified" || current.state === "published")
        return current;
      if (
        !isRetryableFailure(failure) ||
        finishAttempts >= 3 ||
        !canFinish(current)
      )
        return current;
      await waitBackoff(600 * 2 ** finishAttempts);
    }
  }
  return current;
}
