import { sha256 as digestBytes } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { account, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { sha256, uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import { D1LargeUploadRepository } from "./large-upload-repository";
import { LARGE_UPLOAD_MAX_BYTES, LARGE_UPLOAD_PART_BYTES, R2LargeUploadStorage, type LargeUploadSession } from "./large-upload-storage";
import type { LargeUploadState } from "./large-upload-state";

const inputSchema = z.object({
  operationId: uuid, filename: z.string().min(1).max(200).regex(/^[^\x00-\x1f]+$/),
  byteLength: z.number().int().min(1).max(LARGE_UPLOAD_MAX_BYTES), originalSha256: sha256,
  courseId: uuid, generateExercises: z.boolean(), reviewBeforeArchive: z.boolean(),
}).strict();
type Input = z.infer<typeof inputSchema>;

// Internal staging service. Not registered as a route: publication, quota,
// parsing and backup integration must be completed before exposing it.
export class LargeUploadService {
  constructor(private readonly repository: D1LargeUploadRepository, private readonly storage: R2LargeUploadStorage) {}
  private async bound(principal: TrustedPrincipal, raw: Input) {
    const ownerId = account(principal, "own:uploads:write"), input = inputSchema.parse(raw);
    const hash = await requestHash({ domain: "large-intake-upload-v1", ownerId, ...input });
    return { ownerId, input, hash };
  }
  private async current(principal: TrustedPrincipal, input: Input) {
    const bound = await this.bound(principal, input);
    const state = await this.repository.read(bound.ownerId, bound.input.operationId);
    if (!state) throw new IntakeError("NOT_FOUND", 404);
    if (state.requestHash !== bound.hash || state.originalSha256 !== bound.input.originalSha256 || state.byteLength !== bound.input.byteLength)
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return state;
  }
  private session(s: LargeUploadState): LargeUploadSession {
    if (!s.uploadId) throw new IntakeError("REVISION_CONFLICT", 409);
    return { ownerId: s.ownerId, operationId: s.operationId, attemptId: s.attemptId, uploadId: s.uploadId, byteLength: s.byteLength, originalSha256: s.originalSha256 };
  }
  async status(principal: TrustedPrincipal, input: Input) { return this.current(principal, input); }
  async start(principal: TrustedPrincipal, raw: Input): Promise<LargeUploadState> {
    const { ownerId, input, hash } = await this.bound(principal, raw);
    const acquired = await this.repository.createOrRead({ ownerId, operationId: input.operationId, requestHash: hash, originalSha256: input.originalSha256, byteLength: input.byteLength, filename: input.filename, courseId: input.courseId, generateExercises: input.generateExercises, reviewBeforeArchive: input.reviewBeforeArchive });
    if (!acquired.created) return acquired.state;
    return this.startAttempt(acquired.state);
  }
  private async startAttempt(state: LargeUploadState): Promise<LargeUploadState> {
    try {
      const session = await this.storage.begin({ ownerId: state.ownerId, operationId: state.operationId, attemptId: state.attemptId, byteLength: state.byteLength, originalSha256: state.originalSha256 });
      return await this.repository.started(state, session.uploadId);
    } catch (error) {
      try { await this.repository.unknown(state); } catch { /* A newer revision wins. */ }
      throw error;
    }
  }
  async restart(principal: TrustedPrincipal, input: Input): Promise<LargeUploadState> {
    let state = await this.current(principal, input);
    if (["starting", "writing", "completing", "verifying"].includes(state.state)) state = await this.repository.unknown(state);
    if (state.state !== "unknown") throw new IntakeError("REVISION_CONFLICT", 409);
    return this.startAttempt(await this.repository.restart(state));
  }
  async part(principal: TrustedPrincipal, input: Input, partNumber: number, expectedHash: string, bytes: Uint8Array): Promise<LargeUploadState> {
    const state = await this.current(principal, input);
    if (!sha256.safeParse(expectedHash).success || !(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > LARGE_UPLOAD_PART_BYTES || bytesToHex(digestBytes(bytes)) !== expectedHash)
      throw new IntakeError("INVALID_INPUT", 422);
    const existing = state.parts[partNumber - 1];
    if (existing) {
      if (existing.sha256 !== expectedHash || existing.byteLength !== bytes.length) throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      return state;
    }
    const claimed = await this.repository.claimPart(state, { partNumber, sha256: expectedHash, byteLength: bytes.length });
    try {
      const part = await this.storage.uploadPart(this.session(claimed), partNumber, bytes, expectedHash);
      return await this.repository.recordPart(claimed, part);
    } catch (error) {
      try { await this.repository.unknown(claimed); } catch { /* A newer revision wins. */ }
      throw error;
    }
  }
  async finish(principal: TrustedPrincipal, input: Input): Promise<LargeUploadState> {
    let state = await this.current(principal, input);
    if (state.state === "complete" || state.state === "failed" || state.state === "unknown") return state;
    if (state.state === "uploading") {
      state = await this.repository.claimCompletion(state);
      try { await this.storage.complete(this.session(state), state.parts); }
      catch (error) {
        try { await this.repository.unknown(state); } catch { /* A newer revision wins. */ }
        throw error;
      }
    } else if (state.state === "completing") {
      // A second caller may observe an in-flight completion. Never advance or
      // fail it merely because the object is not visible yet.
      const proof = await this.storage.verify(this.session(state));
      if (!proof) return state;
      return this.repository.verified(await this.repository.completed(state), proof);
    }
    if (state.state === "completing") state = await this.repository.completed(state);
    if (state.state !== "verifying") throw new IntakeError("REVISION_CONFLICT", 409);
    try {
      const proof = await this.storage.verify(this.session(state));
      return proof ? await this.repository.verified(state, proof) : await this.repository.verificationFailed(state);
    } catch (error) {
      try { await this.repository.unknown(state); } catch { /* A newer revision wins. */ }
      throw error;
    }
  }
}
