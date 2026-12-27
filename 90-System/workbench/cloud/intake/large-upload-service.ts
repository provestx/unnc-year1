import { z } from "zod";
import { account, bytesHash, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import { MAX_NEW_UPLOAD_BYTES } from "../../lib/intake/upload-limits";
import {
  sha256,
  uuid,
  type IntakeStatus,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { D1LargeUploadRepository } from "./large-upload-repository";
import {
  LARGE_UPLOAD_MAX_BYTES,
  LARGE_UPLOAD_PART_BYTES,
  R2LargeUploadStorage,
  type LargeUploadSession,
} from "./large-upload-storage";
import type { LargeUploadState } from "./large-upload-state";

const inputSchema = z
  .object({
    operationId: uuid,
    filename: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\x00-\x1f\x7f/\\]+$/)
      .regex(/\.(?:pdf|pptx|docx|png|jpe?g)$/i),
    byteLength: z.number().int().min(1).max(LARGE_UPLOAD_MAX_BYTES),
    originalSha256: sha256,
    courseId: uuid,
    generateExercises: z.boolean(),
    extractText: z.literal(true).optional(),
    reviewBeforeArchive: z.boolean(),
  })
  .strict()
  .refine((v) => !(v.extractText && v.generateExercises));
export type LargeUploadInput = z.infer<typeof inputSchema>;

// Internal staging service. The route supplies authenticated principals.
export class LargeUploadService {
  constructor(
    private readonly repository: D1LargeUploadRepository,
    private readonly storage: R2LargeUploadStorage,
    private readonly adopt?: (
      principal: TrustedPrincipal,
      state: LargeUploadState,
      storage: R2LargeUploadStorage,
    ) => Promise<IntakeStatus>,
    private readonly allowOffice = false,
    private readonly allowImages = false,
    private readonly mirrorParts = false,
    private readonly adoptionDispatch?: () => void,
  ) {}
  matchesRecoveryPorts(
    repository: D1LargeUploadRepository,
    storage: R2LargeUploadStorage,
  ): boolean {
    return (
      this.repository === repository &&
      this.storage === storage &&
      this.mirrorParts
    );
  }
  tracksDispatch(
    storage: R2LargeUploadStorage,
    beforeDispatch: () => void,
    includeAdoption = false,
  ): boolean {
    return (
      this.storage === storage &&
      this.repository.tracksDispatch(beforeDispatch) &&
      (!includeAdoption || this.adoptionDispatch === beforeDispatch)
    );
  }
  private async bound(principal: TrustedPrincipal, raw: LargeUploadInput) {
    const ownerId = account(principal, "own:uploads:write"),
      parsed = inputSchema.safeParse(raw);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    const input = parsed.data;
    const hash = await requestHash({
      domain: "large-intake-upload-v1",
      ownerId,
      ...input,
    });
    return { ownerId, input, hash };
  }
  private async current(
    principal: TrustedPrincipal,
    input: LargeUploadInput,
    snapshot?: LargeUploadState,
  ) {
    const bound = await this.bound(principal, input);
    const state =
      snapshot ??
      (await this.repository.read(bound.ownerId, bound.input.operationId));
    if (!state) throw new IntakeError("NOT_FOUND", 404);
    if (
      state.ownerId !== bound.ownerId ||
      state.operationId !== bound.input.operationId ||
      state.requestHash !== bound.hash ||
      state.originalSha256 !== bound.input.originalSha256 ||
      state.byteLength !== bound.input.byteLength
    )
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return state;
  }
  private session(s: LargeUploadState): LargeUploadSession {
    if (!s.uploadId) throw new IntakeError("REVISION_CONFLICT", 409);
    return {
      ownerId: s.ownerId,
      operationId: s.operationId,
      attemptId: s.attemptId,
      uploadId: s.uploadId,
      byteLength: s.byteLength,
      originalSha256: s.originalSha256,
    };
  }
  private async stateForOperation(
    principal: TrustedPrincipal,
    operationId: string,
  ): Promise<LargeUploadState> {
    const ownerId = account(principal, "own:uploads:write");
    if (!uuid.safeParse(operationId).success)
      throw new IntakeError("INVALID_INPUT");
    const state = await this.repository.read(ownerId, operationId);
    if (!state) throw new IntakeError("NOT_FOUND", 404);
    const input = {
      operationId,
      filename: state.filename,
      byteLength: state.byteLength,
      originalSha256: state.originalSha256,
      courseId: state.courseId,
      generateExercises: state.generateExercises,
      ...(state.extractText ? { extractText: true as const } : {}),
      reviewBeforeArchive: state.reviewBeforeArchive,
    };
    return this.current(principal, input, state);
  }
  async status(principal: TrustedPrincipal, input: LargeUploadInput) {
    return this.current(principal, input);
  }
  async statusByOperation(principal: TrustedPrincipal, operationId: string) {
    return this.stateForOperation(principal, operationId);
  }
  async partByOperation(
    principal: TrustedPrincipal,
    operationId: string,
    partNumber: number,
    expectedHash: string,
    bytes: Uint8Array,
  ) {
    return this.partState(
      await this.stateForOperation(principal, operationId),
      partNumber,
      expectedHash,
      bytes,
    );
  }
  async finishByOperation(principal: TrustedPrincipal, operationId: string) {
    return this.finishState(
      await this.stateForOperation(principal, operationId),
    );
  }
  async restartByOperation(principal: TrustedPrincipal, operationId: string) {
    return this.restartState(
      await this.stateForOperation(principal, operationId),
    );
  }
  async publishByOperation(principal: TrustedPrincipal, operationId: string) {
    if (!this.adopt) throw new IntakeError("UNAVAILABLE", 503);
    const state = await this.statusByOperation(principal, operationId);
    if (!["complete", "published"].includes(state.state))
      throw new IntakeError("REVISION_CONFLICT", 409);
    return this.adopt(
      principal,
      await this.repository.reserveTransfer(state),
      this.storage,
    );
  }
  async start(
    principal: TrustedPrincipal,
    raw: LargeUploadInput,
  ): Promise<LargeUploadState> {
    const { ownerId, input, hash } = await this.bound(principal, raw);
    // Previously created larger uploads remain readable and replayable; a
    // new operation may not exceed the current upload limit.
    if (input.byteLength > MAX_NEW_UPLOAD_BYTES) {
      const existing = await this.repository.read(ownerId, input.operationId);
      if (!existing) throw new IntakeError("INVALID_INPUT", 413);
      return this.current(principal, input);
    }
    // Only start formats for which the isolated parser is explicitly bound.
    // Existing states remain readable for recovery regardless of this gate.
    if (
      !/\.pdf$/i.test(input.filename) &&
      !(this.allowOffice && /\.(?:docx|pptx)$/i.test(input.filename)) &&
      !(this.allowImages && /\.(?:png|jpe?g)$/i.test(input.filename))
    )
      throw new IntakeError("INVALID_INPUT", 422);
    let acquired: Awaited<ReturnType<D1LargeUploadRepository["createOrRead"]>>;
    try {
      acquired = await this.repository.createOrRead({
        ownerId,
        operationId: input.operationId,
        requestHash: hash,
        originalSha256: input.originalSha256,
        byteLength: input.byteLength,
        filename: input.filename,
        courseId: input.courseId,
        generateExercises: input.generateExercises,
        ...(input.extractText ? { extractText: true as const } : {}),
        reviewBeforeArchive: input.reviewBeforeArchive,
      });
    } catch (error) {
      if (!(error instanceof IntakeError) || error.code === "UNAVAILABLE")
        this.reportStartFailure("reservation");
      throw error;
    }
    if (!acquired.created)
      return acquired.state.state === "uploading"
        ? this.repository.reserveTransfer(acquired.state)
        : acquired.state;
    return this.startAttempt(acquired.state);
  }
  private async startAttempt(
    state: LargeUploadState,
  ): Promise<LargeUploadState> {
    let phase: "multipart_begin" | "started_receipt" = "multipart_begin";
    try {
      const session = await this.storage.begin({
        ownerId: state.ownerId,
        operationId: state.operationId,
        attemptId: state.attemptId,
        byteLength: state.byteLength,
        originalSha256: state.originalSha256,
      });
      phase = "started_receipt";
      return await this.repository.started(state, session.uploadId);
    } catch (error) {
      if (!(error instanceof IntakeError) || error.code === "UNAVAILABLE")
        this.reportStartFailure(phase);
      try {
        await this.repository.unknown(state);
      } catch {
        /* A newer revision wins. */
      }
      throw error;
    }
  }
  private reportStartFailure(
    phase: "reservation" | "multipart_begin" | "started_receipt",
  ) {
    // Never log filenames, account IDs, hashes, provider errors or credentials.
    try {
      console.warn(JSON.stringify({ step: "large_upload_start", phase }));
    } catch {
      /* Preserve the original error. */
    }
  }
  async restart(
    principal: TrustedPrincipal,
    input: LargeUploadInput,
  ): Promise<LargeUploadState> {
    return this.restartState(await this.current(principal, input));
  }
  private async restartState(
    state: LargeUploadState,
  ): Promise<LargeUploadState> {
    if (
      ["starting", "writing", "completing", "verifying"].includes(state.state)
    )
      state = await this.repository.unknown(state);
    if (state.state !== "unknown")
      throw new IntakeError("REVISION_CONFLICT", 409);
    state = await this.repository.reserveTransfer(state);
    return this.startAttempt(await this.repository.restart(state));
  }
  async part(
    principal: TrustedPrincipal,
    input: LargeUploadInput,
    partNumber: number,
    expectedHash: string,
    bytes: Uint8Array,
  ): Promise<LargeUploadState> {
    return this.partState(
      await this.current(principal, input),
      partNumber,
      expectedHash,
      bytes,
    );
  }
  private async partState(
    state: LargeUploadState,
    partNumber: number,
    expectedHash: string,
    bytes: Uint8Array,
  ): Promise<LargeUploadState> {
    if (
      !sha256.safeParse(expectedHash).success ||
      !(bytes instanceof Uint8Array) ||
      bytes.length < 1 ||
      bytes.length > LARGE_UPLOAD_PART_BYTES
    )
      throw new IntakeError("INVALID_INPUT", 422);
    // Keep the checked bytes stable across asynchronous native hashing and R2.
    const partBytes = Uint8Array.from(bytes);
    if ((await bytesHash(partBytes)) !== expectedHash)
      throw new IntakeError("INVALID_INPUT", 422);
    let current = state;
    const existing = current.parts[partNumber - 1];
    if (existing) {
      if (
        existing.sha256 !== expectedHash ||
        existing.byteLength !== partBytes.length
      )
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      return current;
    }
    if (["uploading", "writing", "unknown"].includes(current.state))
      current = await this.repository.reserveTransfer(current);
    const sameClaim =
      current.pending?.partNumber === partNumber &&
      current.pending.sha256 === expectedHash &&
      current.pending.byteLength === partBytes.length;
    if (
      current.state === "unknown" &&
      !current.restartRequired &&
      !current.pending &&
      current.parts.length === 0
    ) {
      // Multipart begin failed before any part existed. A new attempt drops
      // nothing that was already stored.
      current = await this.startAttempt(await this.repository.restart(current));
    } else if (current.state === "unknown") {
      if (current.restartRequired || !sameClaim)
        throw new IntakeError("REVISION_CONFLICT", 409);
      current = await this.repository.resumePart(current);
    }
    const claimed =
      current.state === "writing" && sameClaim
        ? current
        : current.state === "uploading"
          ? await this.repository.claimPart(current, {
              partNumber,
              sha256: expectedHash,
              byteLength: partBytes.length,
            })
          : null;
    if (!claimed) throw new IntakeError("REVISION_CONFLICT", 409);
    try {
      // Candidate only. Do not enable until the backup graph, restoration
      // fence, retention and cost controls have been reviewed and deployed.
      if (this.mirrorParts)
        await this.storage.mirrorPart(
          this.session(claimed),
          partNumber,
          partBytes,
          expectedHash,
        );
      const part = await this.storage.uploadPart(
        this.session(claimed),
        partNumber,
        partBytes,
        expectedHash,
      );
      return await this.repository.recordPart(claimed, part);
    } catch (error) {
      try {
        await this.repository.unknown(claimed);
      } catch {
        /* A newer revision wins. */
      }
      throw error;
    }
  }
  async finish(
    principal: TrustedPrincipal,
    input: LargeUploadInput,
  ): Promise<LargeUploadState> {
    return this.finishState(await this.current(principal, input));
  }
  private async finishState(
    state: LargeUploadState,
  ): Promise<LargeUploadState> {
    // A late retry can arrive after another tab has already published this
    // operation. Its staging object may be gone. Return the durable receipt
    // without attempting to complete, verify or publish it a second time.
    if (["complete", "published", "failed"].includes(state.state)) return state;
    state = await this.repository.reserveTransfer(state);
    if (state.state === "unknown") {
      const count = Math.ceil(state.byteLength / LARGE_UPLOAD_PART_BYTES);
      if (
        state.restartRequired ||
        state.pending ||
        !state.uploadId ||
        state.parts.length !== count
      )
        return state;
      let proof = await this.storage.verify(this.session(state));
      if (!proof) {
        try {
          await this.storage.complete(this.session(state), state.parts);
        } catch {
          // The multipart may already be closed. A second read decides.
        }
        proof = await this.storage.verify(this.session(state));
      }
      if (!proof) return state;
      return this.repository.verified(
        await this.repository.reconcileCompletion(state),
        proof,
      );
    }
    if (state.state === "uploading") {
      state = await this.repository.claimCompletion(state);
      try {
        await this.storage.complete(this.session(state), state.parts);
      } catch (error) {
        try {
          await this.repository.unknown(state);
        } catch {
          /* A newer revision wins. */
        }
        throw error;
      }
    } else if (state.state === "completing") {
      // A second caller may observe an in-flight completion. Never advance or
      // fail it merely because the object is not visible yet.
      const proof = await this.storage.verify(this.session(state));
      if (!proof) return state;
      return this.repository.verified(
        await this.repository.completed(state),
        proof,
      );
    }
    if (state.state === "completing")
      state = await this.repository.completed(state);
    if (state.state !== "verifying")
      throw new IntakeError("REVISION_CONFLICT", 409);
    try {
      const proof = await this.storage.verify(this.session(state));
      return proof
        ? await this.repository.verified(state, proof)
        : await this.repository.verificationFailed(state);
    } catch (error) {
      try {
        await this.repository.unknown(state);
      } catch {
        /* A newer revision wins. */
      }
      throw error;
    }
  }
}
