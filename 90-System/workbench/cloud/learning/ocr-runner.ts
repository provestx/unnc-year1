import { account, bytesHash, requestHash } from "../../lib/intake/primitives";
import { IntakeError, ModelNotSentError } from "../../lib/intake/errors";
import {
  INTAKE_AI_LIMITS,
  intakeCourseCandidates,
  validateVisualDraft,
} from "../../lib/intake/validation";
import { validatedStatus } from "../../lib/intake/status";
import type {
  DraftProviderPort,
  DraftValidationPort,
  TrustedPrincipal,
} from "../../lib/stage2-contracts";
import type { PrivateStorage } from "../intake/ports";
import {
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";
import { IntakeRepository, type Statement } from "../intake/repository";
import {
  advanceVisualBatch,
  resolveVisualBatch,
  retryNotSentVisualBatch,
} from "../intake/visual-batch-state";
import { mergeValidatedBatchDrafts } from "../intake/batch-merge";
import {
  hasReviewedIntakeRecovery,
  recoverReviewedIntakeCapture,
} from "../model-domain-bridges";
import {
  readPrivateOriginalSnapshot,
  privateOriginalSnapshotChecks,
} from "./private-source";
import { D1OcrRevisionStore, type OcrRevision } from "./ocr-revision";
import {
  verifyOcrVisualCheckpoint,
  type OcrVisualCheckpoint,
} from "./ocr-visual-state";

// One durable child per invocation. An expired invocation can only look up an
// existing capture; it never sends the child operation a second time.
export class ArchivedOcrRunner {
  private readonly revisions: D1OcrRevisionStore;
  constructor(
    private readonly options: {
      db: D1Database;
      storage: PrivateStorage;
      largeOriginalStorage?: R2LargeUploadStorage;
      provider: DraftProviderPort;
      validator: DraftValidationPort;
      identityChecks: (
        principal: TrustedPrincipal,
      ) => Promise<readonly Statement[]>;
      now?: () => Date;
      timeoutMs?: number;
      recoverCapture?: typeof recoverReviewedIntakeCapture;
    },
  ) {
    this.revisions = new D1OcrRevisionStore(options.db);
  }
  private now() {
    return this.options.now?.() ?? new Date();
  }
  private async context(principal: TrustedPrincipal, revision: OcrRevision) {
    const owner = account(principal, "own:uploads:write");
    if (
      owner !== revision.ownerId ||
      principal.kind !== "account" ||
      principal.grantRevision !== revision.grantRevision
    )
      throw new IntakeError("FORBIDDEN", 403);
    const source = await readPrivateOriginalSnapshot(
      this.options.db,
      owner,
      revision.versionId,
      {
        materialLifecycle: true,
        allowQuestionGeneration: true,
        intakeId: revision.intakeId,
        receiptId: revision.receiptId,
      },
    );
    if (
      !source ||
      source.original.original.originalId !== revision.originalId ||
      source.receipt.serverSha256 !== revision.originalSha256 ||
      source.receipt.byteLength !== revision.originalByteLength ||
      source.version.pageCount !== revision.pageCount ||
      (await requestHash(source.pages)) !== revision.sourceHash ||
      source.pages.some((page) => page.text.trim())
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const ref = source.original.original;
    if (revision.originalByteLength > 20 * 1024 * 1024) {
      if (
        !this.options.largeOriginalStorage ||
        !(await this.options.largeOriginalStorage.verifyOriginal({
          ownerId: ref.ownerId,
          originalId: ref.originalId,
          byteLength: revision.originalByteLength,
          serverSha256: revision.originalSha256,
          ...largeOriginalIsolation(ref),
        }))
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    } else {
      const original = await this.options.storage.get(ref.privateStorageKey);
      if (
        !original ||
        original.length !== revision.originalByteLength ||
        (await bytesHash(original)) !== revision.originalSha256
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const checks = [
      ...(await this.options.identityChecks(principal)),
      ...privateOriginalSnapshotChecks(source, { materialLifecycle: true }),
    ];
    const courses = intakeCourseCandidates(
      await new IntakeRepository(this.options.db).courses(owner),
    ).courses;
    const status = validatedStatus(
      JSON.parse(source.row.intakePayload).status,
      owner,
      revision.intakeId,
    );
    return { source, checks, courses, document: status.document };
  }
  private async bounded<T>(
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work(controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              controller.abort();
              reject(new IntakeError("UNAVAILABLE", 503, true));
            },
            Math.min(150_000, Math.max(1, this.options.timeoutMs ?? 150_000)),
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort();
    }
  }
  async step(
    principal: TrustedPrincipal,
    revisionId: string,
  ): Promise<OcrRevision> {
    const owner = account(principal, "own:uploads:write");
    let current = await this.revisions.read(owner, revisionId);
    if (!current) throw new IntakeError("NOT_FOUND", 404);
    const initial = await this.context(principal, current);
    let state = current.checkpoint as OcrVisualCheckpoint | null;
    if (
      !state ||
      !state.plan ||
      !(await verifyOcrVisualCheckpoint(current, state))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (
      current.state === "complete" ||
      current.state === "failed" ||
      current.state === "preparing"
    )
      return current;
    if (
      this.options.provider.mode === "disabled" ||
      (this.options.provider.mode === "approved_live" &&
        !hasReviewedIntakeRecovery(this.options.provider))
    )
      throw new IntakeError("MODEL_DISABLED", 503);
    const expired =
      current.state === "running" &&
      !!current.workDeadline &&
      Date.parse(current.workDeadline) <= this.now().getTime();
    if (current.state === "running" && !expired) return current;
    const index = state.plan.batches.findIndex(
      (batch) => batch.state !== "complete",
    );
    const captureOnly = current.state === "unknown" || expired;
    if (current.state !== "queued" && !captureOnly)
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (
      captureOnly &&
      index >= 0 &&
      state.plan.batches[index].state === "pending"
    )
      state = {
        ...state,
        plan: await advanceVisualBatch(
          state.plan,
          current.originalByteLength,
          index,
          { kind: "unknown" },
        ),
      };
    const claimedPlan = state.plan;
    if (!claimedPlan) throw new IntakeError("REVISION_CONFLICT", 409);
    if (index >= 0)
      await resolveVisualBatch(
        claimedPlan,
        current.originalByteLength,
        index,
        captureOnly,
      );
    const running: OcrRevision = {
      ...current,
      state: "running",
      rowRevision: crypto.randomUUID(),
      workDeadline: new Date(this.now().getTime() + 180_000).toISOString(),
      checkpoint: state,
    };
    if (!(await this.revisions.checkpoint(current, running, initial.checks)))
      throw new IntakeError("REVISION_CONFLICT", 409);
    current = running;
    const inputFor = (
      batchIndex: number,
      operationId: string,
      signal: AbortSignal,
    ) => ({
      intakeId: current!.intakeId,
      archivedOcrRevisionId: current!.revisionId,
      extractedPages: claimedPlan.batches[batchIndex].images.map(
        (image) => initial.source.pages[image.page - 1],
      ),
      document: initial.document,
      courses: initial.courses,
      signal,
      operationId,
      generateExercises: true,
      visualBatch: {
        parentOperationId: current!.operationId,
        index: batchIndex,
      },
    });
    try {
      if (index >= 0) {
        const batch = await resolveVisualBatch(
          claimedPlan,
          current.originalByteLength,
          index,
          captureOnly,
        );
        const raw = await this.bounded((signal) =>
          captureOnly
            ? (this.options.recoverCapture ?? recoverReviewedIntakeCapture)(
                this.options.provider,
                inputFor(index, batch.operationId, signal),
              )
            : this.options.provider.classify(
                inputFor(index, batch.operationId, signal),
              ),
        );
        await validateVisualDraft(
          raw,
          inputFor(index, batch.operationId, new AbortController().signal),
        );
        const plan = await advanceVisualBatch(
          claimedPlan,
          current.originalByteLength,
          index,
          { kind: "complete", outputHash: await requestHash(raw) },
        );
        const next: OcrRevision = {
          ...current,
          state: "queued",
          rowRevision: crypto.randomUUID(),
          workDeadline: null,
          checkpoint: { ...state, plan },
        };
        if (
          !(await this.revisions.checkpoint(
            current,
            next,
            (await this.context(principal, current)).checks,
          ))
        )
          throw new IntakeError("REVISION_CONFLICT", 409);
        return next;
      }
      // Completed children are read only through their immutable captures.
      const pages = initial.source.pages.map((page) => ({ ...page }));
      const drafts = [];
      for (let i = 0; i < claimedPlan.batches.length; i++) {
        const batch = await resolveVisualBatch(
          claimedPlan,
          current.originalByteLength,
          i,
          true,
        );
        const raw = await this.bounded((signal) =>
          (this.options.recoverCapture ?? recoverReviewedIntakeCapture)(
            this.options.provider,
            inputFor(i, batch.operationId, signal),
          ),
        );
        if ((await requestHash(raw)) !== batch.outputHash)
          throw new IntakeError("UNAVAILABLE", 503);
        const checked = await validateVisualDraft(
          raw,
          inputFor(i, batch.operationId, new AbortController().signal),
        );
        if (checked.visualPages.some((page) => page.text.trim()))
          drafts.push(checked.draft);
        for (const page of checked.visualPages) pages[page.page - 1] = page;
      }
      if (
        !drafts.length ||
        !pages.some((page) => page.text.trim()) ||
        pages.reduce((sum, page) => sum + page.text.length, 0) >
          INTAKE_AI_LIMITS.parsedCharacters
      )
        throw new IntakeError("UNSAFE_OUTPUT", 422);
      const draft = await this.options.validator.validate(
        mergeValidatedBatchDrafts(drafts),
        {
          intakeId: current.intakeId,
          extractedPages: pages,
          document: initial.document,
          courses: initial.courses,
          generateExercises: true,
        },
      );
      const next: OcrRevision = {
        ...current,
        state: "complete",
        rowRevision: crypto.randomUUID(),
        workDeadline: null,
        checkpoint: { ...state, result: { pages, draft } },
      };
      if (
        !(await this.revisions.checkpoint(
          current,
          next,
          (await this.context(principal, current)).checks,
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return next;
    } catch (error) {
      // A captured response or a failed write can race this catch. Never replace
      // a newer revision or convert uncertain delivery into a fresh send.
      const old = await this.revisions.read(owner, revisionId);
      if (!old || old.rowRevision !== current.rowRevision) throw error;
      if (index < 0) {
        const next: OcrRevision = {
          ...current,
          state:
            error instanceof IntakeError && error.code === "UNSAFE_OUTPUT"
              ? "failed"
              : "queued",
          rowRevision: crypto.randomUUID(),
          workDeadline: null,
        };
        if (
          !(await this.revisions.checkpoint(
            current,
            next,
            (await this.context(principal, current)).checks,
          ))
        )
          throw error;
        return next;
      }
      const pending = claimedPlan.batches[index].state;
      const outcome =
        !captureOnly && error instanceof ModelNotSentError
          ? "not_sent"
          : "unknown";
      const plan =
        pending === "pending"
          ? await advanceVisualBatch(
              claimedPlan,
              current.originalByteLength,
              index,
              { kind: outcome },
            )
          : claimedPlan;
      const next: OcrRevision = {
        ...current,
        state: outcome === "not_sent" ? "failed" : "unknown",
        rowRevision: crypto.randomUUID(),
        workDeadline: null,
        checkpoint: { ...state, plan },
      };
      if (
        !(await this.revisions.checkpoint(
          current,
          next,
          (await this.context(principal, current)).checks,
        ))
      )
        throw error;
      return next;
    }
  }
  async retryUnsent(
    principal: TrustedPrincipal,
    revisionId: string,
  ): Promise<OcrRevision> {
    const owner = account(principal, "own:uploads:write"),
      previous = await this.revisions.read(owner, revisionId);
    if (!previous || previous.state !== "failed")
      throw new IntakeError("REVISION_CONFLICT", 409);
    const context = await this.context(principal, previous),
      state = previous.checkpoint as OcrVisualCheckpoint | null;
    if (
      !state ||
      !state.plan ||
      !(await verifyOcrVisualCheckpoint(previous, state)) ||
      state.plan.batches.some((batch) => batch.state === "unknown")
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const index = state.plan.batches.findIndex(
      (batch) => batch.state === "not_sent",
    );
    const plan = await retryNotSentVisualBatch(
      state.plan,
      previous.originalByteLength,
      index,
    );
    const next: OcrRevision = {
      ...previous,
      state: "queued",
      rowRevision: crypto.randomUUID(),
      checkpoint: { ...state, plan },
    };
    if (!(await this.revisions.checkpoint(previous, next, context.checks)))
      throw new IntakeError("REVISION_CONFLICT", 409);
    return next;
  }
}
