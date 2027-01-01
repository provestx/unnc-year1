import { runCancellationCleanup } from "./cancel-cleanup";
import { OcrStepError } from "./ocr-diagnostics";
import { intakeReviewReasons } from "../../lib/intake/review";
import { measureIntake, queueResponseTiming } from "./timing";
import {
  DURABLE_SCAN_BATCH_SLOTS_KEY,
  durableScanBatchSlotsSchema,
} from "./durable-batch-slots";
import { z } from "zod";
import { coursePreferenceCheck } from "../materials/course-preferences";
import { createHash } from "node:crypto";
import {
  CONTRACT_VERSION,
  INTAKE_TRANSITIONS,
  confirmationSchema,
  intakeOperationSchema,
  enqueueIntakeSchema,
  regenerateQuestionsSchema,
  uuid,
  sha256,
  uploadMediaSchema,
  intakeDocumentSchema,
  taskIdSchema,
  uploadAutoProcessSchema,
  uploadQueueQuerySchema,
  intakeMetadataSchema,
  visualProgressSchema,
  failedTextBatchRetryQuoteSchema,
  retryFailedTextBatchSchema,
  visualReclassifySchema,
  INTAKE_PARSE_TIMEOUT_MS,
  pdfAnnotationsSchema,
  type IntakeMetadata,
  type LegacyIntakePage,
  type Confirmation,
  type ConfirmationReceipt,
  type CourseIdentity,
  type DraftProviderPort,
  type DraftValidationPort,
  type IntakePort,
  type IntakeStatus,
  type Operation,
  type TaskConfirmationPort,
  type TaskWritePlan,
  type TrustedPrincipal,
  type TaskGatePredicate,
  type UploadQueuePage,
} from "../../lib/stage2-contracts";
import {
  account,
  bytesHash,
  canonical,
  requestHash,
  validId,
} from "../../lib/intake/primitives";
import {
  IntakeError,
  UploadResourceError,
  ModelNotSentError,
  logIntakeFailure,
} from "../../lib/intake/errors";
import {
  inspectDocument,
  inspectOriginalDocument,
} from "../../lib/intake/parsing";
import {
  INTAKE_AI_LIMITS,
  emptyVisualDraft,
  checkedOcrSource,
  validateSelection,
  validateVisualDraft,
  validateRecallQuestionsDraft,
  trustedRecallDiscardedCount,
  isLimitedRecallOutput,
  MODEL_LENGTH_WARNING,
  intakeCourseCandidates,
} from "../../lib/intake/validation";
import { withOptionalRecallWarning } from "../../lib/intake/optional-recall";
import {
  hasReviewedIntakeRecovery,
  recoverReviewedIntakeCapture,
  recoverReviewedSettledScan,
  planReviewedIntakeTextBatches,
} from "../model-domain-bridges";
import {
  advanceTextBatch,
  createTextBatchState,
  resolveTextBatch,
  resumeNotSentTextBatch,
  resumeSettledValidationTextBatch,
  verifyTextBatchState,
} from "./batch-state";
import { runTextBatchStep } from "./text-batch-runner";
import { automaticDispatchWindowOpen } from "./automatic-runner-lease";
import {
  failedTextBatchRetryFingerprint,
  recoverableCaptureExecution,
  safeFinishReason,
  safeQuoteAttemptId,
  safeQuoteReason,
  safeQuoteValidationStage,
  settledValidationExecution,
  unknownBillingExecution,
  type FailedTextBatchExecution,
} from "../../lib/intake/failed-text-batch-retry";
import {
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import {
  LARGE_UPLOAD_MAX_BYTES,
  largeUploadOriginalId,
  isIsolatedLargeOriginal,
  R2LargeUploadStorage,
} from "./large-upload-storage";
import {
  ordinaryCombinedLimit,
  stagedImageBudget,
} from "../../lib/intake/upload-limits";
import {
  planPreparedLargePdf,
  LargePdfPreparationWriter,
} from "./large-pdf-preparation";
import { streamLargePdfVisuals } from "./large-pdf-stream";
import { verifiedLargeRangeSource } from "./verified-large-range-source";
import {
  TEXT_PARSE_CHECKPOINT_PAGES,
  TEXT_PARSE_LOADED_WINDOW_PAGES,
  TEXT_PARSE_LOOP_SLACK_MS,
  TEXT_PARSE_WINDOW_PAGES,
  appendParsedPages,
  compatibleTextParse,
  incompleteTextParse,
  mergePdfAnnotations,
  nextTextParseWindow,
  pendingTextParsePublish,
  fillParsedWindow,
  resumableTextParse,
  uncheckpointedParseProgress,
  uniqueWarnings,
  unreadPageWarning,
} from "./text-parse-progress";
import { closeLargePdfRangeSession } from "./large-range-pdf";
import type {
  LargeRangePdfPageImage,
  LargeRangePdfRenderer,
} from "./large-range-browser";
import { rangeReadPoolActive, withRangeReadPool } from "./range-read-pool";
import {
  createVisualBatchState,
  completedVisualBatches,
  resolveVisualBatch,
  advanceVisualBatch,
  verifyVisualBatchState,
  retryNotSentVisualBatch,
} from "./visual-batch-state";
import {
  mergeValidatedBatchDrafts,
  mergeValidatedBatchQuestions,
} from "./batch-merge";
import { validatedStatus } from "../../lib/intake/status";
import {
  IntakeRepository,
  MAX_PENDING_INTAKES,
  RECLAIM_CRON_OBJECT_LIMIT,
  RECLAIM_ON_DEMAND_OBJECT_LIMIT,
  type IntakeOperation,
  type Statement,
  type VisualUploadArtifact,
} from "./repository";
import type {
  DocumentParser,
  IntakeRecord,
  ParseDispatcher,
  ParseJob,
  ParsePageRange,
  ParsedDocument,
  PrivateStorage,
  StoredReceipt,
  StoredVersion,
} from "./ports";

import {
  readPrivateOriginalSnapshot,
  privateOriginalSnapshotChecks,
} from "../learning/private-source";
import { readAccountAuthority } from "../access/grants";
import { accountLifecycleChecks } from "../access/account-lifecycle";
import { maintenanceOpenChecks } from "../access/release-maintenance";
import {
  AUTOMATIC_TASK_LEASE_PREFIX,
  automaticPayloadLeaseHeld,
  automaticRunnerChecks,
  automaticTaskSnapshotHeld,
  clearAutomaticTaskStall,
} from "./automatic-runner-lease";
import {
  automaticAuthorityContext,
  authorizeAutomaticIntake,
  type AutomaticIntakeAuthority,
} from "../access/automatic-intake-authority";
import type { createTaskConfirmationPort } from "../access/task-confirmation";
import {
  AutomaticReviewRequired,
  automaticQueueCursor,
  automaticUploadIntentSchema,
  automaticQueueItem,
  originalOnlyDraft,
  readAutomaticQueueCursor,
  automaticIntent,
  intakeRecordFacts,
  textProgress,
  incompleteVisualCollection,
  documentWithoutVisualPageCount,
  clientVisualHandoffReady,
  visualContinuationProgress,
  resetRestartableAutomaticParse,
  restartableFailedAutomatic,
  resumableFailedRecognize,
  currentAllowsEnvelopeParentReplacement,
  completedTextBatchesNeedDraft,
} from "./automatic-processing";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PAGES = 2000;
const uploadSchema = z
  .object({
    operationId: z.string().uuid(),
    filename: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\x00-\x1f\x7f/\\]+\.(pdf|pptx|docx|png|jpe?g)$/i),
    bytes: z.instanceof(Uint8Array),
    images: z.array(z.instanceof(Uint8Array)).min(1).max(8).optional(),
    autoProcess: uploadAutoProcessSchema.optional(),
    visualContinuation: z.literal(true).optional(),
  })
  .strict();
const routes = {
  upload: "/intake/upload",
  draft: "/intake/draft",
  regenerate: "/materials/regenerate-questions",
  confirm: "/intake/confirm",
  cancel: "/intake/cancel",
  resume: "/intake/resume",
  retryFailedTextBatch: "/intake/retry-failed-text-batch",
} as const;
type Options = {
  repository: IntakeRepository;
  storage: PrivateStorage;
  parser: DocumentParser;
  largeOriginalStorage?: R2LargeUploadStorage;
  largePdfParser?: { fetch(request: Request): Promise<Response> };
  largePdfRangeRenderer?: LargeRangePdfRenderer;
  allowLargeOffice?: boolean;
  allowLargeImages?: boolean;
  provider: DraftProviderPort;
  validator: DraftValidationPort;
  tasks: TaskConfirmationPort &
    Partial<
      Pick<
        ReturnType<typeof createTaskConfirmationPort>,
        "prepareAutomatic" | "verifyAutomatic"
      >
    >;
  // A's SQL postconditions run inside the SAME batch, before confirmation is
  // committed. verify() after the batch is an additional readback, not rollback.
  taskChecks?: (plan: TaskWritePlan) => readonly Statement[];
  confirmationIdentityChecks?: (
    principal: TrustedPrincipal,
  ) => Promise<readonly Statement[]>;
  taskGate?: (
    plan: TaskWritePlan,
    prerequisite: TaskGatePredicate,
  ) => Statement;
  dispatcher?: ParseDispatcher;
  autoDraft?: boolean;
  requestDrivenIntake?: boolean;
  now?: () => Date;
  parseTimeoutMs?: number;
  maxAttempts?: number;
};
const clone = <T>(value: T): T => structuredClone(value);
export class IntakeService implements IntakePort {
  private readonly controllers = new Map<string, AbortController>();
  private readonly chargeRetryGates = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  lastReclaimStats = { rounds: 0, objects: 0 };
  constructor(private readonly options: Options) {
    this.now = options.now || (() => new Date());
    this.timeoutMs = Math.max(
      10,
      Math.min(
        options.parseTimeoutMs || INTAKE_PARSE_TIMEOUT_MS,
        INTAKE_PARSE_TIMEOUT_MS,
      ),
    );
  }
  private timestamp() {
    return this.now().toISOString();
  }
  private async automaticSendWindow(record: IntakeRecord): Promise<boolean> {
    return automaticDispatchWindowOpen(
      this.options.repository.db,
      automaticIntent(record)?.lease,
      this.now().getTime(),
      "prepare",
    );
  }
  private parkAutomaticLease(record: IntakeRecord) {
    if (!record.autoProcess) return;
    record.autoProcess = {
      ...record.autoProcess,
      state: "queued",
      errorCode: null,
      lease: null,
    };
  }
  // Keep the parent of a partially processed batch. A single unsent call
  // needs a fresh operation because the queued revision changes its hash.
  private async queueForScanCapacity(current: IntakeRecord, hash: string) {
    const fresh = await authorizeAutomaticIntake(
      this.options.repository,
      current,
      this.now(),
    );
    const next = this.next(current);
    next.status.modelJob = {
      ...current.status.modelJob!,
      operationId: current.textBatches || current.visualBatches
        ? current.status.modelJob!.operationId
        : crypto.randomUUID(),
      state: "queued",
      revision: next.status.revision,
    };
    next.workDeadline = null;
    next.status.failure = null;
    this.parkAutomaticLease(next);
    const { checks } = automaticAuthorityContext(
      fresh,
      this.options.repository,
      current,
    );
    const op = this.op(
      current.ownerId,
      routes.draft,
      current.status.modelJob!.operationId,
      hash,
      next.status,
    );
    if (!(await this.options.repository.change(current, next, op, checks)))
      throw new IntakeError("REVISION_CONFLICT", 409);
    return clone(next.status);
  }
  private async provenEnvelopeNotSentParent(
    owner: string,
    record: IntakeRecord,
  ): Promise<boolean> {
    const job = record.status.modelJob;
    if (!job?.operationId) return false;
    const op = await this.options.repository.operation(
      owner,
      routes.draft,
      job.operationId,
    );
    if (!op || op.state !== "complete" || !op.receipt) return false;
    if (op.intakeId !== record.status.intakeId) return false;
    let receipt: IntakeStatus;
    try {
      receipt = validatedStatus(op.receipt, owner, record.status.intakeId);
    } catch {
      return false;
    }
    if (!currentAllowsEnvelopeParentReplacement(record, receipt)) return false;
    if (!sha256.safeParse(op.requestHash).success) return false;
    return !(await this.options.repository.envelopeParentSendConflict(
      owner,
      record.status.intakeId,
      job.operationId,
    ));
  }
  private async textChildProof(
    owner: string,
    operationId: string,
  ): Promise<"not_sent" | "reported_unknown" | "other"> {
    const row = await this.options.repository.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(`stage2-budget:execution.${owner}.${operationId}`)
      .first<{ payload: string }>();
    if (!row?.payload) return "other";
    let parsed: {
      state?: string;
      receipt?: unknown;
      result?: { billing?: string };
    };
    try {
      parsed = JSON.parse(row.payload) as typeof parsed;
    } catch {
      return "other";
    }
    if (parsed.receipt !== undefined) return "other";
    if (parsed.state === "not_sent" && parsed.result?.billing === "not_sent")
      return "not_sent";
    if (parsed.state === "unknown" && parsed.result?.billing === "reported")
      return "reported_unknown";
    return "other";
  }
  private async originalVerified(
    original: IntakeRecord["original"],
    byteLength: number,
  ): Promise<boolean> {
    if (
      byteLength > MAX_BYTES ||
      isIsolatedLargeOriginal(
        original.ownerId,
        original.originalId,
        original.privateStorageKey,
      )
    ) {
      if (
        !this.options.repository.options.largeUploads ||
        !this.options.largeOriginalStorage
      )
        return false;
      return Boolean(
        await this.options.largeOriginalStorage.verifyOriginal({
          ownerId: original.ownerId,
          originalId: original.originalId,
          byteLength,
          serverSha256: original.serverSha256,
          ...(isIsolatedLargeOriginal(
            original.ownerId,
            original.originalId,
            original.privateStorageKey,
          )
            ? { isolated: true as const }
            : {}),
        }),
      );
    }
    const bytes = await this.options.storage.get(original.privateStorageKey);
    return Boolean(
      bytes &&
      bytes.length === byteLength &&
      (await bytesHash(bytes)) === original.serverSha256,
    );
  }
  private unexpired(record: IntakeRecord) {
    if (this.now().getTime() >= Date.parse(record.status.retentionUntil))
      throw new IntakeError("RECLAIMED", 409);
  }
  private async own(
    principal: TrustedPrincipal,
    id: string,
  ): Promise<IntakeRecord> {
    const ownerId = account(principal);
    validId(id);
    const r = await this.options.repository.load(id);
    return this.ownedRecord(ownerId, id, r);
  }
  private ownedRecord(
    ownerId: string,
    id: string,
    r: IntakeRecord | null,
  ): IntakeRecord {
    validId(id);
    if (
      !r ||
      r.ownerId !== ownerId ||
      r.original.ownerId !== ownerId ||
      r.status.intakeId !== id
    )
      throw new IntakeError("NOT_FOUND", 404);
    r.status = validatedStatus(r.status, ownerId, id);
    this.validateOriginalLink(r);
    return r;
  }
  private validateOriginalLink(record: IntakeRecord): void {
    if (
      !uuid.safeParse(record.ownerId).success ||
      !uuid.safeParse(record.original.originalId).success ||
      record.original.ownerId !== record.ownerId ||
      (record.original.privateStorageKey !==
        `original/${record.ownerId}/${record.original.originalId}` &&
        !(
          this.options.repository.options.largeUploads &&
          isIsolatedLargeOriginal(
            record.ownerId,
            record.original.originalId,
            record.original.privateStorageKey,
          )
        )) ||
      !sha256.safeParse(record.original.serverSha256).success ||
      !Number.isInteger(record.byteLength) ||
      record.byteLength < 1 ||
      record.byteLength >
        (this.options.repository.options.largeUploads
          ? LARGE_UPLOAD_MAX_BYTES
          : MAX_BYTES)
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const receipt = record.status.receipt;
    if (
      receipt &&
      (receipt.originalId !== record.original.originalId ||
        receipt.serverSha256 !== record.original.serverSha256 ||
        receipt.byteLength !== record.byteLength)
    )
      throw new IntakeError("UNAVAILABLE", 503);
  }
  private op(
    owner: string,
    route: string,
    id: string,
    hash: string,
    receipt: unknown,
    state: IntakeOperation["state"] = "complete",
  ): IntakeOperation {
    return {
      actorId: owner,
      route,
      operationId: id,
      requestHash: hash,
      state,
      receipt,
      intakeId:
        receipt && typeof receipt === "object" && "intakeId" in receipt
          ? String(receipt.intakeId)
          : null,
    };
  }
  private async replay(
    owner: string,
    route: string,
    id: string,
    hash: string,
  ): Promise<IntakeOperation | null> {
    const found = await this.options.repository.operation(owner, route, id);
    if (found && found.requestHash !== hash)
      throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
    return found;
  }
  private async replayStatus(
    principal: TrustedPrincipal,
    owner: string,
    route: string,
    input: Operation & { intakeId: string },
    hash: string,
    allowPending = false,
  ): Promise<IntakeStatus | null> {
    let op = await this.replay(owner, route, input.operationId, hash);
    if (!op) return null;
    if (op.intakeId !== input.intakeId)
      throw new IntakeError("UNAVAILABLE", 503, true);
    const current = await this.own(principal, input.intakeId);
    if (
      allowPending &&
      ["cancelled", "reclaim_pending", "reclaimed"].includes(
        current.status.state,
      )
    )
      // An old parse/model receipt cannot revive an explicitly removed intake.
      // Keep the operation/hash check above; this never sends or refunds work.
      return clone(current.status);
    if (allowPending && op.state === "pending") {
      if (
        this.options.requestDrivenIntake &&
        ["validating", "parsing"].includes(current.status.state)
      )
        return this.statusSnapshot(current);
      const job = current.status.modelJob;
      if (
        current.workDeadline &&
        Date.parse(current.workDeadline) > this.now().getTime() &&
        (current.status.state === "awaiting_confirmation" ||
          (current.status.state === "committed" &&
            job?.intent === "recall_questions")) &&
        job?.operationId === input.operationId &&
        job.state === "running" &&
        job.revision === current.status.revision &&
        job.attempt === current.status.attempt
      )
        return clone(current.status);
      // Completion/cancellation may have won between the operation and row
      // reads. Only its completed, exact operation receipt can be replayed.
      op = await this.replay(owner, route, input.operationId, hash);
      if (!op) return null;
      if (op.intakeId !== input.intakeId)
        throw new IntakeError("UNAVAILABLE", 503, true);
    }
    if (op.state !== "complete") return null;
    const status = validatedStatus(op.receipt, owner, input.intakeId);
    this.validateOriginalLink({ ...current, status });
    if (
      status.state === "parsing" &&
      current.status.revision === status.revision
    )
      return this.statusSnapshot(current);
    return clone(status);
  }
  private async replayConflict(
    principal: TrustedPrincipal,
    owner: string,
    route: string,
    input: Operation & { intakeId: string },
    hash: string,
    allowPending = false,
  ): Promise<IntakeStatus> {
    const status = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
      allowPending,
    );
    if (status) return status;
    throw new IntakeError(
      "REVISION_CONFLICT",
      409,
      false,
      undefined,
      "state-changed",
    );
  }
  private next(
    previous: IntakeRecord,
    state = previous.status.state,
  ): IntakeRecord {
    if (
      state !== previous.status.state &&
      !INTAKE_TRANSITIONS[previous.status.state].includes(state)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const r = clone(previous);
    r.status.state = state;
    r.status.revision = crypto.randomUUID();
    r.touchedAt = this.timestamp();
    return r;
  }
  private async dispatch(record: IntakeRecord): Promise<void> {
    // The row is the durable outbox; foreground mode only advances via POST.
    if (this.options.requestDrivenIntake) return;
    try {
      await this.options.dispatcher?.enqueue({
        intakeId: record.status.intakeId,
        revision: record.status.revision,
        attempt: record.status.attempt,
      });
    } catch {
      /* A retrying dispatcher may query pendingJobs; never fake parsing success. */
    }
  }
  private async recoveredUpload(
    op: IntakeOperation,
    owner: string,
    serverHash: string,
    byteLength: number,
  ): Promise<IntakeStatus> {
    const recovered = validatedStatus(op.receipt, owner);
    const stored = await this.options.repository.load(recovered.intakeId);
    if (
      !stored ||
      stored.ownerId !== owner ||
      stored.original.serverSha256 !== serverHash ||
      stored.byteLength !== byteLength
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    if (["staged", "validating"].includes(stored.status.state))
      await this.dispatch(stored);
    return recovered;
  }
  private async backgroundConsent(
    principal: TrustedPrincipal,
    autoProcess: z.infer<typeof uploadAutoProcessSchema>,
  ) {
    const owner = account(principal, "own:uploads:write");
    const authority = autoProcess
      ? await readAccountAuthority(this.options.repository.db, owner)
      : null;
    if (
      autoProcess &&
      (!authority ||
        principal.kind !== "account" ||
        authority.principal.grantRevision !== principal.grantRevision ||
        !authority.principal.capabilities.includes("own:intake:confirm"))
    )
      throw new IntakeError("FORBIDDEN", 403);
    const selectedCourse = autoProcess
      ? await this.options.repository.confirmationCourse(
          owner,
          autoProcess.courseId,
        )
      : null;
    const consentChecks: Statement[] =
      authority && selectedCourse
        ? [
            ...(await maintenanceOpenChecks(this.options.repository.db)),
            ...(await accountLifecycleChecks(
              this.options.repository.db,
              owner,
            )),
            ...((await this.options.confirmationIdentityChecks?.(principal)) ??
              []),
            {
              sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users u WHERE u.id=? AND u.role='user'
        AND ('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=u.id),'ungranted')
        ||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=u.id),'-'))=?)
        AND EXISTS(SELECT 1 FROM course_catalog WHERE course_id=? AND payload=?)
        AND COALESCE((SELECT payload FROM workbench_snapshot WHERE id=?),'null')=? THEN 1 ELSE 0 END`,
              bindings: [
                owner,
                authority.principal.grantRevision,
                selectedCourse.course.courseId,
                selectedCourse.payload,
                "private-course:" + selectedCourse.course.courseId,
                selectedCourse.scopePayload ?? "null",
              ],
            },
            coursePreferenceCheck(
              owner,
              selectedCourse.course.courseId,
              selectedCourse.preferenceRevision,
              selectedCourse.preferencePayload,
              selectedCourse.preferenceTablePresent,
            ),
          ]
        : [];
    return {
      authority: authority!,
      selectedCourse: selectedCourse!,
      consentChecks,
    };
  }
  // Reuse the existing account, course ownership and preference guards for
  // every durable large-upload transition. This does not enable its routes.
  async largeUploadConsentChecks(
    principal: TrustedPrincipal,
    courseId: string,
  ): Promise<readonly Statement[]> {
    return (
      await this.backgroundConsent(principal, {
        courseId,
        generateExercises: false,
      })
    ).consentChecks;
  }
  // Candidate internal handoff only. Do not expose until the large-file parser
  // and backup path support the original; staged completion alone is not intake.
  async adoptLargePdf(
    principal: TrustedPrincipal,
    raw: LargeUploadState,
    largeStorage: R2LargeUploadStorage,
    allowOffice = false,
    allowImages = false,
    beforeDatabaseDispatch?: () => void,
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write"),
      state = validateLargeUploadState(raw);
    const officeKind = allowOffice
      ? /\.(docx|pptx)$/i.exec(state.filename)?.[1].toLowerCase()
      : undefined;
    const imageKind = allowImages
      ? /\.(png|jpe?g)$/i.exec(state.filename)?.[1].toLowerCase()
      : undefined;
    if (
      !this.options.repository.options.largeUploads ||
      state.ownerId !== owner ||
      !state.uploadId ||
      !["complete", "published"].includes(state.state) ||
      (!/\.pdf$/i.test(state.filename) && !officeKind && !imageKind)
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const mediaType =
      officeKind === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : officeKind === "pptx"
          ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          : imageKind
            ? imageKind === "png"
              ? "image/png"
              : "image/jpeg"
            : "application/pdf";
    const sourceUnit =
      officeKind === "docx"
        ? "document"
        : officeKind === "pptx"
          ? "slide"
          : imageKind
            ? "image"
            : "page";
    const autoProcess = {
      courseId: state.courseId,
      generateExercises: state.generateExercises,
      ...(state.extractText ? { extractText: true as const } : {}),
      ...(state.reviewBeforeArchive
        ? { reviewBeforeArchive: true as const }
        : {}),
    };
    const hash = await requestHash({
      contractVersion: CONTRACT_VERSION,
      operationId: state.operationId,
      filename: state.filename,
      serverSha256: state.originalSha256,
      byteLength: state.byteLength,
      autoProcess,
    });
    const old = await this.replay(
      owner,
      routes.upload,
      state.operationId,
      hash,
    );
    if (old?.state === "complete") {
      beforeDatabaseDispatch?.();
      return this.recoveredUpload(
        old,
        owner,
        state.originalSha256,
        state.byteLength,
      );
    }
    if (state.state !== "complete")
      throw new IntakeError("REVISION_CONFLICT", 409);
    const expires = new Date(Date.parse(state.createdAt) + 7 * 86400000);
    if (
      !Number.isFinite(expires.getTime()) ||
      expires.getTime() <= this.now().getTime()
    )
      throw new IntakeError("RECLAIMED", 409);
    const { authority, selectedCourse, consentChecks } =
      await this.backgroundConsent(principal, autoProcess);
    // An interrupted transfer may outlive its queue reservation. Recheck
    // before touching R2. A concurrent successful publication takes priority.
    if (
      !(await this.options.repository.canPublishLarge(
        owner,
        state.operationId,
        this.timestamp(),
      ))
    ) {
      const replay = await this.replay(
        owner,
        routes.upload,
        state.operationId,
        hash,
      );
      if (replay?.state === "complete") {
        beforeDatabaseDispatch?.();
        return this.recoveredUpload(
          replay,
          owner,
          state.originalSha256,
          state.byteLength,
        );
      }
      throw new UploadResourceError({
        reason: "ACTIVE_INTAKES",
        stage: "preflight",
      });
    }
    const session = {
      ownerId: owner,
      operationId: state.operationId,
      attemptId: state.attemptId,
      uploadId: state.uploadId,
      byteLength: state.byteLength,
      originalSha256: state.originalSha256,
    };
    const proof = await largeStorage.verify(session);
    if (!proof) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const originalId = await largeUploadOriginalId(session);
    const idHash = await requestHash({
      namespace: "large-upload-intake-v1",
      ownerId: owner,
      operationId: state.operationId,
    });
    const intakeId = `${idHash.slice(0, 8)}-${idHash.slice(8, 12)}-4${idHash.slice(13, 16)}-8${idHash.slice(17, 20)}-${idHash.slice(20, 32)}`;
    const stamp = state.createdAt;
    const status: IntakeStatus = {
      contractVersion: CONTRACT_VERSION,
      intakeId,
      revision: state.revision,
      state: "staged",
      attempt: 0,
      receipt: null,
      document: { mediaType, sourceUnit, unitCount: null },
      draft: null,
      failure: null,
      retentionUntil: expires.toISOString(),
    };
    const record: IntakeRecord = {
      autoProcess: {
        version: 1,
        authorizationRevision: crypto.randomUUID(),
        grantRevision: authority.principal.grantRevision,
        ...autoProcess,
        courseName: selectedCourse.course.name,
        coursePreferenceRevision: selectedCourse.preferenceRevision,
        coursePreferencePayload: selectedCourse.preferencePayload,
        requestedAt: stamp,
        uploadOperationId: state.operationId,
        uploadRequestHash: hash,
        sourceSha256: state.originalSha256,
        parseOperationId: crypto.randomUUID(),
        archiveOperationId: crypto.randomUUID(),
        revokedAt: null,
        reviewRequired: autoProcess.generateExercises!==false || Boolean(autoProcess.reviewBeforeArchive) || Boolean(state.extractText),
        state: "queued",
        stage: "parse",
        errorCode: null,
        lease: null,
      },
      status,
      ownerId: owner,
      filename: state.filename,
      original: {
        originalId,
        ownerId: owner,
        serverSha256: state.originalSha256,
        privateStorageKey: largeStorage.originalKey(owner, originalId),
      },
      byteLength: state.byteLength,
      pages: [],
      parsedRevision: null,
      draft: null,
      touchedAt: this.timestamp(),
      uploadedAt: stamp,
      parseAttempts: 0,
      workDeadline: null,
    };
    beforeDatabaseDispatch?.();
    await this.options.repository.stageLargeArtifact(record, consentChecks);
    const promoted = await largeStorage.promote(session, proof);
    try {
      await this.options.repository.create(
        record,
        this.op(owner, routes.upload, state.operationId, hash, status),
        [],
        consentChecks,
        { state, proof: promoted },
      );
    } catch (error) {
      // A lost transaction response is not proof of rollback. Preserve both
      // objects and replay the exact operation before considering any retry.
      const replay = await this.replay(
        owner,
        routes.upload,
        state.operationId,
        hash,
      );
      if (replay?.state === "complete")
        return this.recoveredUpload(
          replay,
          owner,
          state.originalSha256,
          state.byteLength,
        );
      throw error;
    }
    try {
      await largeStorage.deleteStaging?.(session);
    } catch {
      // Best-effort cleanup; R2 lifecycle expires unremoved staging objects.
    }
    await this.dispatch(record);
    return clone(status);
  }
  async upload(
    principal: TrustedPrincipal,
    raw: Parameters<IntakePort["upload"]>[1],
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write");
    const parsed = uploadSchema.safeParse(raw);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    const input = { ...parsed.data, bytes: Uint8Array.from(parsed.data.bytes) };
    if (
      input.autoProcess?.extractText &&
      (input.images || input.visualContinuation)
    )
      throw new IntakeError("INVALID_INPUT", 422);
    if (!input.bytes.length || input.bytes.length > MAX_BYTES)
      throw new IntakeError("INVALID_INPUT", 413);
    const uploadByteLength =
      input.bytes.length +
      (input.images ?? []).reduce((n, bytes) => n + bytes.length, 0);
    if (
      uploadByteLength >
        ordinaryCombinedLimit(input.bytes.length, input.filename) ||
      uploadByteLength - input.bytes.length > 8 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT", 413);
    input.images = input.images?.map((bytes) => Uint8Array.from(bytes));
    const images = await Promise.all(
      (input.images ?? []).map(async (bytes) => ({
        sha256: await bytesHash(bytes),
        byteLength: bytes.length,
        mediaType: inspectDocument(
          bytes,
          bytes[0] === 137 ? "image.png" : "image.jpg",
        ).mediaType as "image/png" | "image/jpeg",
      })),
    );
    const serverHash = await bytesHash(input.bytes);
    const hash = await requestHash({
      contractVersion: CONTRACT_VERSION,
      operationId: input.operationId,
      filename: input.filename,
      serverSha256: serverHash,
      byteLength: input.bytes.length,
      ...(images.length ? { images } : {}),
      ...(input.autoProcess ? { autoProcess: input.autoProcess } : {}),
      ...(input.visualContinuation ? { visualContinuation: true } : {}),
    });
    const old = await this.replay(
      owner,
      routes.upload,
      input.operationId,
      hash,
    );
    if (old?.state === "complete")
      return this.recoveredUpload(old, owner, serverHash, input.bytes.length);
    const { authority, selectedCourse, consentChecks } = input.autoProcess
      ? await this.backgroundConsent(principal, input.autoProcess)
      : { authority: null, selectedCourse: null, consentChecks: [] };
    const inspected = inspectOriginalDocument(input.bytes, input.filename);
    if (
      ["image/png", "image/jpeg"].includes(inspected.mediaType) &&
      input.bytes.length > 8 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT", 413);
    if (images.length && inspected.mediaType !== "application/pdf")
      throw new IntakeError("INVALID_INPUT");
    if (
      input.visualContinuation &&
      (!input.autoProcess ||
        images.length !== 8 ||
        inspected.mediaType !== "application/pdf")
    )
      throw new IntakeError("INVALID_INPUT");
    const sourceUnit =
      inspected.mediaType === "application/pdf"
        ? "page"
        : inspected.mediaType.includes("presentationml")
          ? "slide"
          : inspected.mediaType.includes("wordprocessingml")
            ? "document"
            : "image";
    const stamp = this.timestamp();
    const usage = await this.options.repository.usage(
      owner,
      stamp.slice(0, 10),
      stamp,
    );
    if (usage.active >= MAX_PENDING_INTAKES)
      throw new UploadResourceError({
        reason: "ACTIVE_INTAKES",
        stage: "preflight",
      });
    const id = crypto.randomUUID(),
      originalId = crypto.randomUUID();
    const status: IntakeStatus = {
      contractVersion: CONTRACT_VERSION,
      intakeId: id,
      revision: crypto.randomUUID(),
      state: "staged",
      attempt: 0,
      receipt: null,
      document: { mediaType: inspected.mediaType, sourceUnit, unitCount: null },
      draft: null,
      failure: null,
      retentionUntil: new Date(
        this.now().getTime() + 7 * 86400000,
      ).toISOString(),
    };
    const record: IntakeRecord = {
      ...(input.autoProcess && authority && selectedCourse
        ? {
            autoProcess: {
              version: 1 as const,
              authorizationRevision: crypto.randomUUID(),
              grantRevision: authority.principal.grantRevision,
              ...input.autoProcess,
              courseName: selectedCourse.course.name,
              coursePreferenceRevision: selectedCourse.preferenceRevision,
              coursePreferencePayload: selectedCourse.preferencePayload,
              requestedAt: stamp,
              uploadOperationId: input.operationId,
              uploadRequestHash: hash,
              sourceSha256: serverHash,
              parseOperationId: crypto.randomUUID(),
              archiveOperationId: crypto.randomUUID(),
              revokedAt: null,
              reviewRequired: input.autoProcess.generateExercises!==false || Boolean(input.autoProcess.reviewBeforeArchive),
              state: "queued" as const,
              stage: "parse" as const,
              errorCode: null,
              lease: null,
            },
          }
        : {}),
      ...(input.visualContinuation
        ? {
            visualPreparation: {
              version: 1 as const,
              uploadOperationId: input.operationId,
              state: "collecting" as const,
              images: [],
            },
          }
        : {}),
      status,
      ownerId: owner,
      filename: input.filename,
      original: {
        originalId,
        ownerId: owner,
        serverSha256: serverHash,
        privateStorageKey: `original/${owner}/${originalId}`,
      },
      byteLength: input.bytes.length,
      ...(images.length ? { images, uploadByteLength } : {}),
      pages: [],
      parsedRevision: null,
      draft: null,
      touchedAt: stamp,
      uploadedAt: stamp,
      parseAttempts: 0,
      workDeadline: null,
    };
    // Index the object intent BEFORE writing bytes, including a nullable intake
    // link. A put/DB failure leaves a durable cleanup record, never an orphan.
    await this.options.repository.stageArtifact(record);
    const visualArtifacts: VisualUploadArtifact[] = [];
    try {
      for (const [index, bytes] of (input.images ?? []).entries()) {
        const artifact =
          await this.options.repository.stageVisualUploadArtifact(
            record,
            index + 1,
          );
        visualArtifacts.push(artifact);
        await this.options.storage.put(artifact.privateRef, bytes);
      }
      await this.options.storage.put(
        record.original.privateStorageKey,
        input.bytes,
      );
      await this.options.repository.create(
        record,
        this.op(owner, routes.upload, input.operationId, hash, status),
        visualArtifacts,
        consentChecks,
      );
    } catch (error) {
      // A rejected response does not prove D1 rolled back. Read the operation
      // first; unavailable/ambiguous state keeps bytes and durable intent.
      let replay: IntakeOperation | null;
      try {
        replay = await this.replay(
          owner,
          routes.upload,
          input.operationId,
          hash,
        );
      } catch (replayError) {
        if (
          replayError instanceof IntakeError &&
          replayError.code === "IDEMPOTENCY_CONFLICT"
        )
          throw replayError;
        throw new IntakeError("UNAVAILABLE", 503, true);
      }
      let claimedUncreated = false;
      try {
        claimedUncreated =
          (await this.options.repository.claimUncreatedUpload(record)) === true;
        if (claimedUncreated) {
          await this.options.storage.remove(record.original.privateStorageKey);
          await this.options.repository.markArtifactReclaimed(originalId);
        }
      } catch {
        /* Uncertain claim/read/delete keeps durable intent for maintenance. */
      }
      if (replay?.state === "complete") {
        return this.recoveredUpload(
          replay,
          owner,
          serverHash,
          input.bytes.length,
        );
      }
      const currentStamp = this.timestamp();
      const currentUsage = await this.options.repository.usage(
        owner,
        currentStamp.slice(0, 10),
        currentStamp,
      );
      if (claimedUncreated && currentUsage.active >= MAX_PENDING_INTAKES)
        throw new UploadResourceError({
          reason: "ACTIVE_INTAKES",
          stage: "after_write_failure",
        });
      throw new IntakeError("UNAVAILABLE", 503, true);
    }
    await this.dispatch(record);
    return clone(status);
  }
  async visualProgress(principal: TrustedPrincipal, intakeId: string) {
    const owner = account(principal, "own:uploads:write");
    const record = await this.own(principal, intakeId);
    const preparation = record.visualPreparation;
    const largePreparation = record.largePdfPreparation;
    const intent = automaticIntent(record);
    if (
      !intent ||
      !(preparation?.version === 1 || largePreparation?.version === 1) ||
      (preparation &&
        intent.uploadOperationId !== preparation.uploadOperationId) ||
      (largePreparation &&
        (largePreparation.originalSha256 !== record.original.serverSha256 ||
          (record.status.modelJob?.state !== "complete" &&
            largePreparation.sourceHash !==
              (await requestHash(record.pages))) ||
          !Array.isArray(largePreparation.images) ||
          largePreparation.images.some(
            (image, index) =>
              image.page !== index + 1 ||
              !sha256.safeParse(image.sha256).success,
          ))) ||
      intent.revokedAt ||
      principal.kind !== "account" ||
      principal.grantRevision !== intent.grantRevision ||
      record.ownerId !== owner ||
      (preparation &&
        (!Array.isArray(preparation.images) ||
          preparation.images.some(
            (image, index) =>
              image.page !== index + 9 ||
              !sha256.safeParse(image.sha256).success,
          )))
    )
      throw new IntakeError("NOT_FOUND", 404);
    this.unexpired(record);
    const totalPages = record.status.document?.unitCount ?? null;
    const continuation = visualContinuationProgress(record);
    const plan = record.visualBatches;
    const resumable = Boolean(
      plan &&
      record.status.modelJob?.state === "failed" &&
      intent.state === "failed" &&
      intent.lease === null &&
      record.failureDiagnostic?.revision === record.status.revision &&
      record.failureDiagnostic.reason === "model_not_sent" &&
      plan.batches.some((batch) => batch.state === "not_sent") &&
      !plan.batches.some((batch) => batch.state === "unknown") &&
      plan.sourceHash === (await requestHash(record.pages)) &&
      (await verifyVisualBatchState(plan, record.byteLength)),
    );
    return visualProgressSchema.parse({
      contractVersion: CONTRACT_VERSION,
      intakeId,
      revision: record.status.revision,
      uploadOperationId: intent.uploadOperationId,
      originalSha256: record.original.serverSha256,
      state: continuation.state,
      stagedThrough: continuation.stagedThrough,
      parsedPages: continuation.parsedPages,
      totalPages,
      resumable,
      ...(record.workDeadline ? { workDeadline: record.workDeadline } : {}),
    });
  }
  async reclassifyVisual(
    principal: TrustedPrincipal,
    raw: unknown,
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write");
    const parsedInput = visualReclassifySchema.safeParse(raw);
    if (!parsedInput.success) throw new IntakeError("INVALID_INPUT");
    const input = parsedInput.data;
    const route = "/intake/visual-reclassify";
    const hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
      true,
    );
    if (replay) return replay;
    const previous = await this.own(principal, input.intakeId);
    if (previous.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, route, input, hash);
    this.unexpired(previous);
    const intent = automaticIntent(previous);
    const preparation = previous.visualPreparation;
    const unitCount = previous.status.document?.unitCount;
    const job = previous.status.modelJob;
    if (
      input.originalSha256 !== previous.original.serverSha256 ||
      !intent ||
      principal.kind !== "account" ||
      principal.grantRevision !== intent.grantRevision ||
      intent.revokedAt ||
      !clientVisualHandoffReady(previous) ||
      !preparation ||
      preparation.version !== 1 ||
      preparation.state !== "collecting" ||
      preparation.uploadOperationId !== intent.uploadOperationId ||
      previous.workDeadline ||
      job?.state !== "queued" ||
      job.revision !== previous.status.revision ||
      previous.status.document?.mediaType !== "application/pdf" ||
      !unitCount ||
      unitCount <= 8 ||
      !Array.isArray(preparation.images)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const storedOriginal = await this.options.repository.original(
      previous.original.originalId,
    );
    const upload = await this.options.repository.operation(
      owner,
      routes.upload,
      intent.uploadOperationId,
    );
    if (
      !storedOriginal ||
      storedOriginal.intakeId !== input.intakeId ||
      JSON.stringify(storedOriginal.original) !==
        JSON.stringify(previous.original) ||
      !upload ||
      upload.state !== "complete" ||
      upload.intakeId !== input.intakeId
    )
      throw new IntakeError("FORBIDDEN", 403);
    if (!(await this.originalVerified(previous.original, previous.byteLength)))
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const bytes = await this.options.storage.get(
      previous.original.privateStorageKey,
    );
    if (
      !bytes ||
      bytes.length !== previous.byteLength ||
      (await bytesHash(bytes)) !== previous.original.serverSha256
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const parsed = await this.options.parser.parse(bytes, previous.filename, {
      allowEmptyPdf: true,
    });
    if (
      parsed.mediaType !== "application/pdf" ||
      parsed.pages.length !== unitCount ||
      parsed.pages.some((page, index) => page.page !== index + 1)
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    for (const stored of previous.pages) {
      const fresh = parsed.pages[stored.page - 1];
      if (!fresh || fresh.page !== stored.page)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      if (stored.text.trim() && stored.text !== fresh.text)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    }
    const visualEmpty = new Set(parsed.visualEmptyPages ?? []);
    for (let page = 1; page <= unitCount; page++) {
      const fresh = parsed.pages[page - 1];
      if (!fresh || fresh.page !== page)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      if (fresh.text.trim()) continue;
      if (visualEmpty.has(page))
        throw new IntakeError("REVISION_CONFLICT", 409);
    }
    const next = this.next(previous);
    next.visualPreparation = { ...preparation, state: "unneeded" };
    if (next.status.document?.visualPageCount !== undefined)
      next.status.document = documentWithoutVisualPageCount(
        next.status.document,
      );
    next.status.modelJob = { ...job, revision: next.status.revision };
    const checks = [
      ...((await this.options.confirmationIdentityChecks?.(principal)) ?? []),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND intake_id=?) AND EXISTS(SELECT 1 FROM material_originals WHERE original_id=? AND owner_id=? AND intake_id=? AND payload=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.upload,
          intent.uploadOperationId,
          intent.uploadRequestHash,
          input.intakeId,
          previous.original.originalId,
          owner,
          input.intakeId,
          JSON.stringify(storedOriginal),
        ],
      },
    ];
    if (
      !(await this.options.repository.change(
        previous,
        next,
        this.op(owner, route, input.operationId, hash, next.status),
        checks,
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash);
    return clone(next.status);
  }
  async resumeVisual(
    principal: TrustedPrincipal,
    raw: Operation & { intakeId: string },
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write"),
      input = this.parseOperation(raw);
    const route = "/intake/visual-resume",
      hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
      true,
    );
    if (replay) return replay;
    const previous = await this.own(principal, input.intakeId);
    if (previous.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, route, input, hash);
    this.unexpired(previous);
    const progress = await this.visualProgress(principal, input.intakeId);
    const intent = automaticIntent(previous),
      plan = previous.visualBatches,
      job = previous.status.modelJob;
    if (
      !progress.resumable ||
      !intent ||
      !plan ||
      !job ||
      (previous.visualPreparation?.state !== "ready" &&
        previous.largePdfPreparation?.state !== "ready") ||
      plan.ownerId !== owner ||
      plan.intakeId !== input.intakeId ||
      plan.parentOperationId !== job.operationId ||
      plan.originalSha256 !== previous.original.serverSha256 ||
      previous.workDeadline ||
      principal.kind !== "account" ||
      principal.grantRevision !== intent.grantRevision
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const original = await this.options.repository.original(
      previous.original.originalId,
    );
    const sourceVerified = await this.originalVerified(
      previous.original,
      previous.byteLength,
    );
    const parent = await this.options.repository.operation(
      owner,
      routes.draft,
      job.operationId,
    );
    if (
      !original ||
      original.intakeId !== input.intakeId ||
      JSON.stringify(original.original) !== JSON.stringify(previous.original) ||
      !sourceVerified ||
      !parent ||
      parent.state !== "complete" ||
      parent.intakeId !== input.intakeId
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const index = plan.batches.findIndex((batch) => batch.state === "not_sent");
    const next = this.next(previous);
    next.visualBatches = await retryNotSentVisualBatch(
      plan,
      previous.byteLength,
      index,
    );
    next.status.failure = null;
    delete next.failureDiagnostic;
    next.status.modelJob = {
      ...job,
      state: "queued",
      revision: next.status.revision,
    };
    next.autoProcess = {
      ...intent,
      state: "queued",
      stage: "recognize",
      errorCode: null,
      lease: null,
    };
    const checks = [
      ...((await this.options.confirmationIdentityChecks?.(principal)) ?? []),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND intake_id=?) AND EXISTS(SELECT 1 FROM material_originals WHERE original_id=? AND owner_id=? AND intake_id=? AND payload=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.draft,
          job.operationId,
          parent.requestHash,
          input.intakeId,
          previous.original.originalId,
          owner,
          input.intakeId,
          JSON.stringify(original),
        ],
      },
    ];
    if (
      !(await this.options.repository.change(
        previous,
        next,
        this.op(owner, route, input.operationId, hash, next.status),
        checks,
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash);
    return clone(next.status);
  }
  private emptyFailedTextBatchQuote(
    intakeId: string,
    revision: string,
    refusal: "not_eligible" | "running" | "unknown_billing",
  ) {
    return failedTextBatchRetryQuoteSchema.parse({
      contractVersion: CONTRACT_VERSION,
      intakeId,
      revision,
      eligible: false,
      captureRecoverable: false,
      resumeKind: null,
      batchIndex: null,
      failedOperationId: null,
      failedAttemptId: null,
      parentOperationId: null,
      fingerprint: null,
      failurePhase: null,
      validationStage: null,
      reason: null,
      finishReason: null,
      contentChars: null,
      completionTokens: null,
      refusal,
    });
  }
  private async readTextChildExecution(
    owner: string,
    operationId: string,
  ): Promise<FailedTextBatchExecution | null> {
    const row = await this.options.repository.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(`stage2-budget:execution.${owner}.${operationId}`)
      .first<{ payload: string }>();
    if (!row?.payload) return null;
    try {
      return JSON.parse(row.payload) as FailedTextBatchExecution;
    } catch {
      return null;
    }
  }
  private async inspectFailedTextBatchRetry(
    principal: TrustedPrincipal,
    intakeId: string,
  ) {
    const owner = account(principal, "own:uploads:write");
    const record = await this.own(principal, intakeId);
    this.unexpired(record);
    const intent = automaticIntent(record);
    const job = record.status.modelJob;
    const plan = record.textBatches;
    const index =
      plan?.batches.findIndex((batch) => batch.state !== "complete") ?? -1;
    const batch = index >= 0 ? plan!.batches[index] : undefined;
    const running =
      job?.state === "running" ||
      (record.workDeadline !== null &&
        Date.parse(record.workDeadline) > this.now().getTime()) ||
      (await automaticPayloadLeaseHeld(
        this.options.repository.db,
        intent?.lease,
        this.now(),
      ));
    if (running) return { owner, record, refusal: "running" as const };
    if (
      !intent ||
      intent.revokedAt ||
      principal.kind !== "account" ||
      principal.grantRevision !== intent.grantRevision ||
      !job ||
      !plan ||
      record.draft ||
      record.status.draft ||
      record.status.receipt?.materialVersionId ||
      !["failed", "unknown", "queued"].includes(job.state) ||
      !(await verifyTextBatchState(plan, record.pages)) ||
      index < 0 ||
      !batch ||
      (batch.state !== "pending" && batch.state !== "unknown")
    )
      return {
        owner,
        record,
        refusal: "not_eligible" as const,
      };
    const execution = await this.readTextChildExecution(
      owner,
      batch.operationId,
    );
    if (unknownBillingExecution(execution))
      return { owner, record, refusal: "unknown_billing" as const };
    const proof = await this.textChildProof(owner, batch.operationId);
    const chargedRetry = batch.chargedRetry ?? 0;
    if (chargedRetry >= 10 && !recoverableCaptureExecution(execution))
      return { owner, record, refusal: "not_eligible" as const };
    const resumeNotSent =
      chargedRetry > 0 &&
      chargedRetry <= 10 &&
      batch.state === "pending" &&
      ["failed", "unknown"].includes(job.state) &&
      (proof === "not_sent" || !execution);
    const resumeSettled =
      settledValidationExecution(execution) && chargedRetry < 10;
    if (!resumeSettled && !resumeNotSent)
      return { owner, record, refusal: "not_eligible" as const };
    const captureRecoverable =
      resumeSettled && recoverableCaptureExecution(execution);
    const resumeKind = captureRecoverable
      ? ("capture" as const)
      : resumeNotSent
        ? ("not_sent" as const)
        : ("settled" as const);
    const fingerprint = await failedTextBatchRetryFingerprint({
      ownerId: owner,
      intakeId,
      revision: record.status.revision,
      parentOperationId: job.operationId,
      batchIndex: index,
      failedOperationId: batch.operationId,
      failedAttemptId: safeQuoteAttemptId(execution?.attemptId),
      sourceHash: plan.sourceHash,
      planHash: plan.planHash,
      originalSha256: record.original.serverSha256,
      grantRevision: intent.grantRevision,
      resumeKind,
    });
    return {
      owner,
      record,
      intent,
      job,
      plan,
      index,
      batch,
      execution,
      captureRecoverable,
      resumeKind,
      fingerprint,
    };
  }
  async failedTextBatchRetryQuote(
    principal: TrustedPrincipal,
    intakeId: string,
  ) {
    const inspected = await this.inspectFailedTextBatchRetry(
      principal,
      intakeId,
    );
    if ("refusal" in inspected && inspected.refusal)
      return this.emptyFailedTextBatchQuote(
        intakeId,
        inspected.record.status.revision,
        inspected.refusal,
      );
    const completion = inspected.execution?.result?.usage?.completionTokens;
    const diagnostic = inspected.execution?.failureDiagnostic;
    return failedTextBatchRetryQuoteSchema.parse({
      contractVersion: CONTRACT_VERSION,
      intakeId,
      revision: inspected.record.status.revision,
      eligible: true,
      captureRecoverable: inspected.captureRecoverable,
      resumeKind: inspected.resumeKind,
      batchIndex: inspected.index,
      failedOperationId: inspected.batch.operationId,
      failedAttemptId: safeQuoteAttemptId(inspected.execution?.attemptId),
      parentOperationId: inspected.job.operationId,
      fingerprint: inspected.fingerprint,
      failurePhase:
        inspected.resumeKind === "not_sent" ? null : "response_validation",
      validationStage: safeQuoteValidationStage(diagnostic?.validationStage),
      reason: safeQuoteReason(diagnostic?.reason),
      finishReason: safeFinishReason(diagnostic?.finishReason),
      contentChars: Number.isSafeInteger(diagnostic?.contentChars)
        ? diagnostic!.contentChars
        : null,
      completionTokens: Number.isSafeInteger(completion) ? completion : null,
      refusal: null,
    });
  }
  async retryFailedTextBatch(
    principal: TrustedPrincipal,
    raw: z.infer<typeof retryFailedTextBatchSchema>,
  ): Promise<IntakeStatus> {
    const input = retryFailedTextBatchSchema.parse(raw);
    const owner = account(principal, "own:uploads:write");
    const gateKey = `${owner}:${input.failedAttemptId ?? input.failedOperationId}`;
    const previous = this.chargeRetryGates.get(gateKey) ?? Promise.resolve();
    const next = previous.then(
      () => this.commitFailedTextBatchRetry(principal, input),
      () => this.commitFailedTextBatchRetry(principal, input),
    );
    this.chargeRetryGates.set(
      gateKey,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }
  private async commitFailedTextBatchRetry(
    principal: TrustedPrincipal,
    input: z.infer<typeof retryFailedTextBatchSchema>,
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write");
    const route = routes.retryFailedTextBatch;
    const hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
    );
    if (replay) return replay;
    const inspected = await this.inspectFailedTextBatchRetry(
      principal,
      input.intakeId,
    );
    if ("refusal" in inspected && inspected.refusal) {
      if (inspected.refusal === "running")
        throw new IntakeError(
          "REVISION_CONFLICT",
          409,
          false,
          undefined,
          "still-processing",
        );
      throw new IntakeError("REVISION_CONFLICT", 409);
    }
    if (inspected.record.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, route, input, hash);
    if (
      inspected.batch.operationId !== input.failedOperationId ||
      (inspected.execution?.attemptId ?? null) !== input.failedAttemptId ||
      inspected.index !== input.batchIndex ||
      inspected.fingerprint !== input.fingerprint
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const grantId = `stage2-budget:text-batch-retry-dispatch.${owner}.${input.failedAttemptId ?? input.failedOperationId}`;
    const grantPayload = JSON.stringify({
      confirmOperationId: input.operationId,
      failedOperationId: input.failedOperationId,
      failedAttemptId: input.failedAttemptId,
      intakeId: input.intakeId,
      fingerprint: input.fingerprint,
    });
    const original = await this.options.repository.original(
      inspected.record.original.originalId,
    );
    const sourceVerified = await this.originalVerified(
      inspected.record.original,
      inspected.record.byteLength,
    );
    const parent = await this.options.repository.operation(
      owner,
      routes.draft,
      inspected.job.operationId,
    );
    if (
      !original ||
      original.intakeId !== input.intakeId ||
      !sourceVerified ||
      !parent ||
      parent.state !== "complete" ||
      parent.intakeId !== input.intakeId
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const next = this.next(inspected.record);
    if (inspected.captureRecoverable) {
      const catalog = await this.options.repository.courses(owner);
      const candidates = intakeCourseCandidates(
        catalog,
        inspected.intent.courseId,
      );
      const selected = await resolveTextBatch(
        inspected.plan,
        inspected.record.pages,
        inspected.index,
        true,
      );
      const context = {
        intakeId: input.intakeId,
        extractedPages: selected.pages,
        document: inspected.record.status.document,
        courses: candidates.courses,
        operationId: inspected.batch.operationId,
        generateExercises: inspected.intent.generateExercises ?? true,
        textBatch: {
          parentOperationId: inspected.job.operationId,
          index: inspected.index,
        },
      };
      const recovered = await recoverReviewedIntakeCapture(
        this.options.provider,
        context,
      );
      const draft = await this.options.validator.validate(recovered, context);
      next.textBatches = (
        await advanceTextBatch(
          inspected.plan,
          inspected.record.pages,
          inspected.index,
          { kind: "complete", outputHash: await requestHash(draft) },
        )
      ).state;
    } else if (inspected.resumeKind === "not_sent") {
      next.textBatches = await resumeNotSentTextBatch(
        inspected.plan,
        inspected.record.pages,
        inspected.index,
      );
    } else {
      next.textBatches = await resumeSettledValidationTextBatch(
        inspected.plan,
        inspected.record.pages,
        inspected.index,
      );
    }
    next.status.failure = null;
    delete next.failureDiagnostic;
    next.status.modelJob = {
      ...inspected.job,
      state: "queued",
      revision: next.status.revision,
    };
    next.autoProcess = {
      ...inspected.intent,
      state: "queued",
      stage: "recognize",
      errorCode: null,
      lease: null,
    };
    next.workDeadline = null;
    const checks = [
      ...((await this.options.confirmationIdentityChecks?.(principal)) ?? []),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND intake_id=?) AND EXISTS(SELECT 1 FROM material_originals WHERE original_id=? AND owner_id=? AND intake_id=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.draft,
          inspected.job.operationId,
          parent.requestHash,
          input.intakeId,
          inspected.record.original.originalId,
          owner,
          input.intakeId,
        ],
      },
    ];
    if (
      !(await this.options.repository.change(
        inspected.record,
        next,
        this.op(owner, route, input.operationId, hash, next.status),
        checks,
        undefined,
        [
          {
            sql: "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)",
            bindings: [grantId, grantPayload, grantId],
          },
          {
            sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND json_extract(payload,'$.confirmOperationId')=? AND json_extract(payload,'$.fingerprint')=?) THEN 1 ELSE json('stage2-transaction-guard-failed') END AS stage2_guard",
            bindings: [grantId, input.operationId, input.fingerprint],
          },
        ],
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash);
    return clone(next.status);
  }
  async stageVisualContinuation(
    principal: TrustedPrincipal,
    input: {
      contractVersion: typeof CONTRACT_VERSION;
      operationId: string;
      intakeId: string;
      expectedRevision: string;
      firstPage: number;
      images: Uint8Array[];
    },
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write");
    if (
      input.contractVersion !== CONTRACT_VERSION ||
      ![input.operationId, input.intakeId, input.expectedRevision].every(
        (id) => uuid.safeParse(id).success,
      ) ||
      !Number.isSafeInteger(input.firstPage) ||
      input.firstPage < 9 ||
      input.firstPage > MAX_PAGES ||
      !Array.isArray(input.images) ||
      input.images.length < 1 ||
      input.images.length > 8 ||
      input.images.some(
        (bytes) => !(bytes instanceof Uint8Array) || bytes.length < 1,
      ) ||
      input.images.reduce((sum, bytes) => sum + bytes.length, 0) >
        8 * 1024 * 1024
    )
      throw new IntakeError("INVALID_INPUT");
    const previous = await this.own(principal, input.intakeId);
    const descriptors = await Promise.all(
      input.images.map(async (value, index) => {
        const bytes = Uint8Array.from(value);
        const inspected = inspectDocument(
          bytes,
          bytes[0] === 137 ? "image.png" : "image.jpg",
        );
        if (
          !["image/png", "image/jpeg"].includes(inspected.mediaType) ||
          inspected.defaultImageDerived
        )
          throw new IntakeError("INVALID_INPUT");
        return {
          page: input.firstPage + index,
          sha256: await bytesHash(bytes),
          byteLength: bytes.length,
          mediaType: inspected.mediaType as "image/png" | "image/jpeg",
          bytes,
        };
      }),
    );
    const manifest = descriptors.map(({ bytes: _bytes, ...value }) => value);
    const hash = await requestHash({
      namespace: "unnc-visual-continuation-v1",
      operationId: input.operationId,
      intakeId: input.intakeId,
      expectedRevision: input.expectedRevision,
      originalSha256: previous.original.serverSha256,
      images: manifest,
    });
    const replay = await this.replayStatus(
      principal,
      owner,
      "/intake/visual-batch",
      input,
      hash,
      true,
    );
    if (replay) return replay;
    this.unexpired(previous);
    const intent = automaticIntent(previous);
    const preparation = previous.visualPreparation;
    const unitCount = previous.status.document?.unitCount;
    const job = previous.status.modelJob;
    if (
      !intent ||
      principal.kind !== "account" ||
      principal.grantRevision !== intent.grantRevision ||
      intent.revokedAt ||
      !clientVisualHandoffReady(previous) ||
      !preparation ||
      preparation.version !== 1 ||
      preparation.uploadOperationId !== intent.uploadOperationId ||
      previous.status.revision !== input.expectedRevision ||
      previous.workDeadline ||
      job?.state !== "queued" ||
      job.revision !== previous.status.revision ||
      job.attempt !== previous.status.attempt ||
      previous.status.document?.mediaType !== "application/pdf" ||
      !unitCount ||
      unitCount <= 8 ||
      !Array.isArray(preparation.images) ||
      preparation.images.some(
        (image, index) =>
          image.page !== index + 9 || !sha256.safeParse(image.sha256).success,
      ) ||
      input.firstPage !== 9 + preparation.images.length ||
      input.images.length !== Math.min(8, unitCount - input.firstPage + 1) ||
      descriptors.reduce((sum, image) => sum + image.byteLength, 0) >
        stagedImageBudget(previous.byteLength)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const uploadHash = await requestHash({
      contractVersion: CONTRACT_VERSION,
      operationId: intent.uploadOperationId,
      filename: previous.filename,
      serverSha256: previous.original.serverSha256,
      byteLength: previous.byteLength,
      images: previous.images,
      autoProcess: {
        courseId: intent.courseId,
        generateExercises: intent.generateExercises,
        ...(intent.extractText ? { extractText: true as const } : {}),
        ...(intent.reviewBeforeArchive ? { reviewBeforeArchive: true } : {}),
      },
      visualContinuation: true,
    });
    const upload = await this.options.repository.operation(
      owner,
      routes.upload,
      intent.uploadOperationId,
    );
    const storedOriginal = await this.options.repository.original(
      previous.original.originalId,
    );
    if (
      uploadHash !== intent.uploadRequestHash ||
      !upload ||
      upload.state !== "complete" ||
      upload.requestHash !== uploadHash ||
      upload.intakeId !== input.intakeId ||
      !storedOriginal ||
      storedOriginal.intakeId !== input.intakeId ||
      JSON.stringify(storedOriginal.original) !==
        JSON.stringify(previous.original)
    )
      throw new IntakeError("FORBIDDEN", 403);
    if (!(await this.originalVerified(previous.original, previous.byteLength)))
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const stamp = this.timestamp();
    let artifacts: VisualUploadArtifact[];
    try {
      // Each page has a content-bound private key and an independently
      // recorded pending artifact. Wait for every write to finish before
      // handling an error or attempting the atomic ordered batch commit.
      artifacts = await measureIntake(
        "visual_object_writes",
        true,
        async () => {
          const staged = await Promise.allSettled(
            descriptors.map(async (image) => {
              const artifact =
                await this.options.repository.stageContinuationArtifact(
                  previous,
                  image.page,
                  image.sha256,
                );
              await this.options.storage.put(artifact.privateRef, image.bytes);
              return artifact;
            }),
          );
          const failed = staged.find((result) => result.status === "rejected");
          if (failed?.status === "rejected") throw failed.reason;
          return staged.map((result) => {
            if (result.status !== "fulfilled")
              throw new IntakeError("UNAVAILABLE", 503);
            return result.value;
          });
        },
      );
    } catch (error) {
      const completed = await this.replayStatus(
        principal,
        owner,
        "/intake/visual-batch",
        input,
        hash,
        true,
      );
      if (completed) return completed;
      throw error;
    }
    const next = this.next(previous);
    next.status.modelJob = { ...job, revision: next.status.revision };
    next.visualPreparation = {
      ...preparation,
      images: [
        ...preparation.images,
        ...manifest.map((image, index) => ({
          ...image,
          ...artifacts[index],
          stagedAt: stamp,
        })),
      ],
      state:
        input.firstPage + descriptors.length - 1 === unitCount
          ? "ready"
          : "collecting",
    };
    const op = this.op(
      owner,
      "/intake/visual-batch",
      input.operationId,
      hash,
      next.status,
    );
    const checks = [
      ...((await this.options.confirmationIdentityChecks?.(principal)) ?? []),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND intake_id=?) AND EXISTS(SELECT 1 FROM material_originals WHERE original_id=? AND owner_id=? AND intake_id=? AND payload=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.upload,
          intent.uploadOperationId,
          uploadHash,
          input.intakeId,
          previous.original.originalId,
          owner,
          input.intakeId,
          JSON.stringify(storedOriginal),
        ],
      },
    ];
    if (
      !(await this.options.repository.commitVisualContinuation(
        previous,
        next,
        op,
        artifacts,
        checks,
        stamp.slice(0, 10),
      ))
    ) {
      const completed = await this.replayStatus(
        principal,
        owner,
        "/intake/visual-batch",
        input,
        hash,
        true,
      );
      if (completed) return completed;
      throw new IntakeError("REVISION_CONFLICT", 409);
    }
    return clone(next.status);
  }
  // The integrator can feed the authenticated multipart file stream here. The
  // hash is updated as bytes arrive; the bounded byte-array port remains v1.
  async uploadStream(
    principal: TrustedPrincipal,
    input: {
      operationId: string;
      filename: string;
      stream: ReadableStream<Uint8Array>;
    },
  ): Promise<IntakeStatus> {
    account(principal, "own:uploads:write");
    validId(input.operationId);
    if (!uploadSchema.shape.filename.safeParse(input.filename).success)
      throw new IntakeError("INVALID_INPUT");
    const reader = input.stream.getReader(),
      chunks: Uint8Array[] = [],
      digest = createHash("sha256");
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_BYTES) throw new IntakeError("INVALID_INPUT", 413);
        digest.update(chunk.value);
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (digest.digest("hex") !== (await bytesHash(bytes)))
      throw new IntakeError("INVALID_INPUT");
    return this.upload(principal, {
      operationId: input.operationId,
      filename: input.filename,
      bytes,
    });
  }
  async status(
    principal: TrustedPrincipal,
    intakeId: string,
    includeFacts = false,
    includeTextProgress = false,
  ): Promise<IntakeStatus> {
    const record = await this.own(principal, intakeId);
    const snapshot = this.statusSnapshot(record);
    if (!includeFacts) return snapshot;
    const { parseProgress: _queueProgress, ...facts } =
      intakeRecordFacts(record);
    void _queueProgress;
    return {
      ...snapshot,
      ...facts,
      ...(includeTextProgress ? { textProgress: textProgress(record) } : {}),
      retentionExpired:
        this.now().getTime() >= Date.parse(record.status.retentionUntil),
    };
  }
  private parsedPdfAnnotations(record: IntakeRecord) {
    if (!record.pdfAnnotations) return null;
    const parsed = pdfAnnotationsSchema.safeParse(record.pdfAnnotations);
    if (
      !parsed.success ||
      record.status.document?.mediaType !== "application/pdf" ||
      !record.status.document.unitCount ||
      parsed.data.entries.some(
        (item) => item.page > record.status.document!.unitCount!,
      ) ||
      parsed.data.handwritingPages.some(
        (page) => page > record.status.document!.unitCount!,
      )
    )
      throw new IntakeError("UNAVAILABLE", 503);
    return parsed.data;
  }
  private async archivedPdfAnnotations(
    source: NonNullable<
      Awaited<ReturnType<typeof readPrivateOriginalSnapshot>>
    >,
  ) {
    const record = JSON.parse(source.row.intakePayload) as IntakeRecord;
    const existing = this.parsedPdfAnnotations(record);
    if (existing || source.version.mediaType !== "application/pdf")
      return existing;
    // Older archives have no annotation field. Re-read the verified original
    // without changing the historic intake or the report source snapshot.
    const bytes = await this.options.storage.get(
      source.original.original.privateStorageKey,
    );
    if (
      !bytes ||
      bytes.length !== source.receipt.byteLength ||
      (await bytesHash(bytes)) !== source.receipt.serverSha256
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const parsed = await this.options.parser.parse(bytes, record.filename, {
      allowEmptyPdf: true,
    });
    if (
      parsed.mediaType !== "application/pdf" ||
      parsed.pages.length !== source.version.pageCount
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const annotations = parsed.pdfAnnotations
      ? pdfAnnotationsSchema.parse(parsed.pdfAnnotations)
      : null;
    if (
      annotations &&
      (annotations.entries.some(
        (item) => item.page > source.version.pageCount,
      ) ||
        annotations.handwritingPages.some(
          (page) => page > source.version.pageCount,
        ))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const current = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      source.ownerId,
      source.version.materialVersionId,
      {
        ...this.options.repository.options,
        allowQuestionGeneration: true,
        intakeId: source.row.intakeId,
        receiptId: source.receipt.receiptId,
      },
    );
    if (
      !current ||
      current.sourceDigest !== source.sourceDigest ||
      current.lifecycleRevision !== source.lifecycleRevision
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return annotations;
  }
  async pdfAnnotations(principal: TrustedPrincipal, intakeId: string) {
    const owner = account(principal, "own:uploads:write"),
      record = await this.own(principal, intakeId);
    if (record.status.state === "committed") {
      const version = record.status.receipt?.materialVersionId;
      if (!version) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      const source = await readPrivateOriginalSnapshot(
        this.options.repository.db,
        owner,
        version,
        {
          ...this.options.repository.options,
          allowQuestionGeneration: true,
          intakeId,
        },
      );
      if (!source) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      return this.archivedPdfAnnotations(source);
    }
    if (
      ["cancelled", "reclaim_pending", "reclaimed"].includes(
        record.status.state,
      )
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return this.parsedPdfAnnotations(record);
  }
  async materialTextProgress(principal: TrustedPrincipal, versionId: string) {
    const owner = account(principal, "own:uploads:write");
    const source = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      owner,
      versionId,
      { ...this.options.repository.options, allowQuestionGeneration: true },
    );
    if (!source) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const record = await this.own(principal, source.row.intakeId);
    if (
      record.status.receipt?.materialVersionId !== versionId ||
      record.status.state !== "committed"
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return textProgress(record);
  }
  async materialPdfAnnotations(principal: TrustedPrincipal, versionId: string) {
    const owner = account(principal, "own:uploads:write");
    const source = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      owner,
      versionId,
      { ...this.options.repository.options, allowQuestionGeneration: true },
    );
    if (!source) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return this.archivedPdfAnnotations(source);
  }
  private statusSnapshot(record: IntakeRecord): IntakeStatus {
    const status = clone(record.status);
    if (
      this.options.largePdfRangeRenderer &&
      !record.autoProcess &&
      status.state === "parsing" &&
      record.largePdfPreparation &&
      ["collecting", "ready"].includes(record.largePdfPreparation.state)
    )
      status.manualPdfPreparation = {
        ready:
          !record.workDeadline ||
          Date.parse(record.workDeadline) <= this.now().getTime(),
      };
    const parseCheckpoint = compatibleTextParse(record);
    const legacyParseProgress = uncheckpointedParseProgress(record);
    if (
      (status.state === "parsing" ||
        status.state === "failed" ||
        status.state === "validating") &&
      (parseCheckpoint || legacyParseProgress)
    )
      status.parseProgress = {
        parsedPages: record.pages.length,
        totalPages: parseCheckpoint
          ? parseCheckpoint.totalPages
          : legacyParseProgress!.totalPages,
        ready:
          !record.workDeadline ||
          Date.parse(record.workDeadline) <= this.now().getTime(),
      };
    if (
      (status.state === "awaiting_confirmation" ||
        (status.state === "committed" &&
          status.modelJob?.intent === "recall_questions")) &&
      status.modelJob?.state === "running" &&
      record.workDeadline &&
      Date.parse(record.workDeadline) <= this.now().getTime()
    ) {
      // A lost worker can leave a persisted claim after its deadline. This is
      // only a read projection: neither a free retry nor proof of zero usage.
      status.modelJob.state = "unknown";
      status.failure = { code: "UNAVAILABLE", retryable: false };
    }
    return status;
  }

  private metadataItem(
    record: IntakeRecord,
    capacity: IntakeMetadata["capacity"],
  ): IntakeMetadata {
    const status = this.statusSnapshot(record);
    const intent = automaticUploadIntentSchema.safeParse(record.autoProcess);
    // Only persisted, validated explicit intent supplies a course; never infer
    // a legacy assignment from a filename or an unconfirmed draft proposal.
    const course =
      intent.success &&
      intent.data.sourceSha256 === record.original.serverSha256
        ? { courseId: intent.data.courseId, name: intent.data.courseName }
        : null;
    return intakeMetadataSchema.parse({
      intakeId: record.status.intakeId,
      filename: record.filename,
      state: status.state,
      revision: record.status.revision,
      attempt: record.status.attempt,
      uploadedAt: record.uploadedAt,
      updatedAt: record.touchedAt,
      retentionUntil: record.status.retentionUntil,
      course,
      hasDraft: record.draft != null || record.status.draft != null,
      hasMaterial: !!record.status.receipt?.materialVersionId,
      modelState: status.modelJob?.state ?? null,
      failureCode: status.failure?.code ?? null,
      capacity,
    });
  }
  async metadata(
    principal: TrustedPrincipal,
    intakeId: string,
  ): Promise<IntakeMetadata> {
    const owner = account(principal);
    validId(intakeId);
    const row = await this.options.repository.metadataRecord(
      owner,
      intakeId,
      this.timestamp(),
    );
    const record = this.ownedRecord(owner, intakeId, row?.record ?? null);
    return this.metadataItem(record, row!.capacity);
  }
  async pending(
    principal: TrustedPrincipal,
    query: { cursor?: string; limit?: number } = {},
  ): Promise<LegacyIntakePage> {
    const owner = account(principal),
      input = uploadQueueQuerySchema.safeParse(query);
    if (!input.success) throw new IntakeError("INVALID_INPUT", 422);
    const limit = input.data.limit ?? 20;
    const rows = await this.options.repository.pendingPage(
      owner,
      readAutomaticQueueCursor(input.data.cursor),
      limit,
      this.timestamp(),
    );
    const records = rows.map((row) => ({
      record: this.ownedRecord(owner, row.intakeId, row.record),
      capacity: row.capacity,
    }));
    return {
      contractVersion: CONTRACT_VERSION,
      items: records
        .slice(0, limit)
        .map(({ record, capacity }) => this.metadataItem(record, capacity)),
      nextCursor:
        records.length > limit
          ? automaticQueueCursor(records[limit - 1].record)
          : null,
    };
  }
  async legacy(
    principal: TrustedPrincipal,
    query: { cursor?: string; limit?: number } = {},
    actionable = false,
  ): Promise<LegacyIntakePage> {
    const owner = account(principal),
      input = uploadQueueQuerySchema.safeParse(query);
    if (!input.success) throw new IntakeError("INVALID_INPUT", 422);
    const limit = input.data.limit ?? 20;
    const rows = await this.options.repository.legacyPage(
      owner,
      readAutomaticQueueCursor(input.data.cursor),
      limit,
      this.timestamp(),
      actionable,
    );
    const records = rows.map((row) => ({
      record: this.ownedRecord(owner, row.intakeId, row.record),
      capacity: row.capacity,
    }));
    return {
      contractVersion: CONTRACT_VERSION,
      items: records
        .slice(0, limit)
        .map(({ record, capacity }) => this.metadataItem(record, capacity)),
      nextCursor:
        records.length > limit
          ? automaticQueueCursor(records[limit - 1].record)
          : null,
    };
  }

  async review(
    principal: TrustedPrincipal,
    query: { cursor?: string; limit?: number } = {},
  ): Promise<LegacyIntakePage> {
    return this.legacy(principal, query, true);
  }
  async queue(
    principal: TrustedPrincipal,
    query: { cursor?: string; limit?: number } = {},
    includeTextProgress = false,
    includeUploadReceipts = false,
    includeCancelRevision = false,
  ): Promise<UploadQueuePage> {
    const owner = account(principal);
    const input = uploadQueueQuerySchema.safeParse(query);
    if (!input.success) throw new IntakeError("INVALID_INPUT", 422);
    const limit = input.data.limit ?? 20;
    const mark = () => {
      try {
        return performance.now();
      } catch {
        return 0;
      }
    };
    const started = mark();
    const rows = await measureIntake("queue_page", true, () =>
      this.options.repository.automaticPage(
        owner,
        readAutomaticQueueCursor(input.data.cursor),
        limit,
      ),
    );
    const afterPage = mark();
    const pageRows = rows.slice(0, limit);
    // One owned catalog read for review reasons; no writes, retries or model
    // calls. Derive reasons from this exact draft, including legacy records.
    const courseIds = [
      ...new Set(
        pageRows.flatMap((row) =>
          row.autoProcess?.state === "needs_review" && row.autoProcess.courseId
            ? [row.autoProcess.courseId]
            : [],
        ),
      ),
    ];
    const versions = this.options.repository.options.materialLifecycle
      ? [
          ...new Set(
            pageRows.flatMap((row) => {
              const id = row.status.receipt?.materialVersionId;
              return id && uuid.safeParse(id).success ? [id] : [];
            }),
          ),
        ]
      : [];
    let catalogMs = 0;
    let lifecycleMs = 0;
    // Catalog and withdrawn-lifecycle reads do not share rows. Start both on
    // this request only; do not reuse the promises, statements or results.
    const catalogTask = courseIds.length
      ? measureIntake("queue_catalog", true, async () => {
          const began = mark();
          try {
            return await this.options.repository.courses(owner, courseIds);
          } finally {
            catalogMs = mark() - began;
          }
        })
      : Promise.resolve([] as CourseIdentity[]);
    const lifecycleTask = versions.length
      ? measureIntake("queue_lifecycle", true, async () => {
          const began = mark();
          try {
            return await this.options.repository.db
              .prepare(
                `SELECT version_id FROM material_lifecycle WHERE owner_id=? AND state='withdrawn' AND version_id IN (${versions.map(() => "?").join(",")})`,
              )
              .bind(owner, ...versions)
              .all<{ version_id: string }>();
          } finally {
            lifecycleMs = mark() - began;
          }
        })
      : Promise.resolve(null);
    // Keep serial error order: catalog first, then lifecycle. Both reads still
    // start on this request; a catalog failure does not hide a later lifecycle
    // rejection, and a faster lifecycle failure does not replace the catalog
    // error.
    const [catalogResult, lifecycleResult] = await Promise.allSettled([
      catalogTask,
      lifecycleTask,
    ]);
    const afterFollow = mark();
    if (catalogResult.status === "rejected") throw catalogResult.reason;
    if (lifecycleResult.status === "rejected") throw lifecycleResult.reason;
    const courses = catalogResult.value;
    const lifecycle = lifecycleResult.value;
    const courseById = new Map(
      courses.map((course) => [course.courseId, course] as const),
    );
    const items = pageRows.map((r) =>
      automaticQueueItem(
        r,
        this.now(),
        courseById.get(r.autoProcess?.courseId ?? ""),
      ),
    );
    // The upload and its automatic intent were committed atomically. A later
    // /enqueue replaces this ID with its own, which is never an upload receipt.
    // Inline only the revision of a currently cancellable owned row.
    // Completed drafts still require the detailed status/review path.
    if (includeCancelRevision)
      items.forEach((item, i) => {
        const { status } = pageRows[i];
        if (
          !item.materialVersionId &&
          status.state !== "committed" &&
          status.state !== "cancelled" &&
          !(
            status.state === "awaiting_confirmation" &&
            status.draft &&
            status.modelJob?.state === "complete"
          )
        )
          item.cancelRevision = status.revision;
      });
    if (includeUploadReceipts)
      items.forEach((item, i) => {
        const intent = pageRows[i].autoProcess;
        if (intent && !intent.authorizationRoute)
          item.uploadReceipt = {
            accountId: owner,
            operationId: intent.uploadOperationId,
          };
      });
    if (lifecycle) {
      const deleted = new Set(lifecycle.results.map((row) => row.version_id));
      for (const item of items)
        if (item.materialVersionId && deleted.has(item.materialVersionId)) {
          item.state = "deleted";
          item.stage = null;
          item.errorCode = null;
        }
    }
    if (includeTextProgress)
      items.forEach((item, i) => {
        if (item.state !== "deleted")
          Object.assign(item, { textProgress: textProgress(pageRows[i]) });
      });
    const page = {
      contractVersion: CONTRACT_VERSION,
      items,
      nextCursor:
        rows.length > limit ? automaticQueueCursor(rows[limit - 1]) : null,
    };
    const round = (value: number) =>
      Math.round(Math.min(86_400_000, Math.max(0, value)) * 1000) / 1000;
    queueResponseTiming.set(
      page,
      `queue_db;dur=${round(afterPage - started)}, queue_catalog;dur=${round(catalogMs)}, queue_lifecycle;dur=${round(lifecycleMs)}, queue_rest;dur=${round(mark() - afterFollow)}`,
    );
    return page;
  }

  // Internal parser entry: callers supply a server-loaded outbox reference,
  // never a user-supplied parse result. Foreground POSTs atomically claim their
  // operation before parsing; background adapters retain the default interface.
  async parseAutomatic(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<boolean> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const input = {
      contractVersion: CONTRACT_VERSION,
      operationId: record.autoProcess!.parseOperationId,
      intakeId: record.status.intakeId,
      expectedRevision: record.status.revision,
    };
    return this.process(
      {
        intakeId: record.status.intakeId,
        revision: record.status.revision,
        attempt: record.status.attempt,
      },
      {
        ...this.op(
          context.ownerId,
          routes.draft,
          input.operationId,
          await requestHash(input),
          null,
          "pending",
        ),
        intakeId: input.intakeId,
      },
      context.executionChecks,
      record,
    );
  }
  async failAutomaticWork(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
    error: unknown,
  ): Promise<boolean> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    let current = record;
    if (current.status.state === "staged") {
      const validating = this.next(current, "validating");
      validating.workDeadline = null;
      if (
        !(await this.options.repository.change(
          current,
          validating,
          undefined,
          context.executionChecks,
        ))
      )
        return false;
      current = validating;
    }
    return this.fail(current, error, context.executionChecks);
  }
  async prepareOriginalWithoutModel(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<boolean> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const intent = automaticIntent(record);
    if (!intent || intent.generateExercises !== false)
      throw new IntakeError("FORBIDDEN", 403);
    const job = record.status.modelJob;
    if (job?.state === "running" || job?.state === "unknown")
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (
      record.status.state === "awaiting_confirmation" &&
      record.draft &&
      !record.status.modelJob
    )
      return true;
    let previous = record;
    if (previous.status.state === "staged") {
      const validating = this.next(previous, "validating");
      validating.status.attempt += 1;
      validating.workDeadline = null;
      if (
        !(await this.options.repository.change(
          previous,
          validating,
          undefined,
          context.executionChecks,
        ))
      )
        return false;
      previous = validating;
    }
    if (previous.status.state === "validating") {
      const parsing = this.next(previous, "parsing");
      parsing.workDeadline = null;
      if (
        !(await this.options.repository.change(
          previous,
          parsing,
          undefined,
          context.executionChecks,
        ))
      )
        return false;
      previous = parsing;
    }
    if (
      previous.status.state !== "parsing" &&
      previous.status.state !== "awaiting_confirmation"
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const course = await this.options.repository.confirmationCourse(
      previous.ownerId,
      intent.courseId,
    );
    const ready =
      previous.status.state === "parsing"
        ? this.next(previous, "awaiting_confirmation")
        : this.next(previous);
    delete ready.textParse;
    // The derived manifest stays with the archived text. Its objects remain
    // charged until reclaim removes them and marks the rows reclaimed.
    delete ready.textBatches;
    delete ready.visualBatches;
    if (ready.visualPreparation?.state === "collecting")
      ready.visualPreparation.state = "unneeded";
    delete ready.status.modelJob;
    ready.workDeadline = null;
    ready.status.failure = null;
    delete ready.failureDiagnostic;
    ready.parsedRevision = ready.status.revision;
    if (!ready.status.receipt)
      ready.status.receipt = {
        receiptId: crypto.randomUUID(),
        intakeId: ready.status.intakeId,
        accountId: ready.ownerId,
        serverSha256: ready.original.serverSha256,
        byteLength: ready.byteLength,
        originalId: ready.original.originalId,
        verifiedAt: this.timestamp(),
        materialVersionId: null,
        committedAt: null,
      };
    const value = originalOnlyDraft(course.course, ready.filename);
    ready.draft = { revision: crypto.randomUUID(), value };
    ready.status.draft = clone(ready.draft);
    return this.options.repository.change(
      previous,
      ready,
      undefined,
      context.executionChecks,
    );
  }
  // Restore may give an identical object a new R2 version. Rebind only after
  // rehashing the owner-bound original under the current automatic lease. The
  // source hash, page plan, operation IDs and capture states never change.
  async rebindLargePdfOriginal(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeRecord> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const prep = record.largePdfPreparation,
      large = this.options.largeOriginalStorage;
    if (!prep || record.status.modelJob?.state === "complete") return record;
    if (
      !large ||
      prep.originalSha256 !== record.original.serverSha256 ||
      record.original.ownerId !== record.ownerId ||
      prep.sourceHash !== (await requestHash(record.pages)) ||
      !["collecting", "ready"].includes(prep.state)
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const original = {
      ownerId: record.ownerId,
      originalId: record.original.originalId,
      byteLength: record.byteLength,
      serverSha256: record.original.serverSha256,
      ...(isIsolatedLargeOriginal(
        record.ownerId,
        record.original.originalId,
        record.original.privateStorageKey,
      )
        ? { isolated: true as const }
        : {}),
    };
    if (
      record.original.privateStorageKey !==
      `original/${original.isolated ? "large/" : ""}${record.ownerId}/${record.original.originalId}`
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    if (await large.matchesVerifiedVersion(original, prep.originalVersion))
      return record;
    const controller = new AbortController();
    try {
      const proof = await this.withTimeout(
        large.verifyOriginal(original, controller.signal),
        controller,
      );
      if (!proof) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      const version = large.verifiedVersion(original, proof),
        next = this.next(record);
      next.largePdfPreparation = { ...prep, originalVersion: version };
      if (next.status.modelJob) {
        if (next.status.modelJob.revision !== record.status.revision)
          throw new IntakeError("REVISION_CONFLICT", 409);
        next.status.modelJob.revision = next.status.revision;
      }
      if (
        !(await this.options.repository.change(
          record,
          next,
          undefined,
          context.executionChecks,
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return next;
    } finally {
      controller.abort();
    }
  }
  async process(
    job: ParseJob,
    requestOperation?: IntakeOperation,
    automaticChecks: readonly Statement[] = [],
    automaticSnapshot?: IntakeRecord,
  ): Promise<boolean> {
    if (!rangeReadPoolActive())
      return withRangeReadPool(() =>
        this.process(job, requestOperation, automaticChecks, automaticSnapshot),
      );
    let previous = await this.options.repository.load(validId(job.intakeId));
    if (
      automaticSnapshot &&
      JSON.stringify(previous) !== JSON.stringify(automaticSnapshot)
    )
      throw new IntakeError("FORBIDDEN", 403);
    const continueDeadlineReady = (record: IntakeRecord) =>
      automaticChecks.length > 0 ||
      !record.workDeadline ||
      Date.parse(record.workDeadline) <= this.now().getTime();
    const canContinueParsing = (record: IntakeRecord) =>
      record.status.state === "parsing" &&
      continueDeadlineReady(record) &&
      (["collecting", "ready"].includes(
        record.largePdfPreparation?.state ?? "",
      ) ||
        resumableTextParse(record));
    if (
      !previous ||
      previous.status.state === "failed" ||
      previous.status.state === "cancelled" ||
      previous.autoProcess?.state === "failed" ||
      previous.autoProcess?.revokedAt ||
      previous.autoProcess?.errorCode === "CANCELLED" ||
      previous.status.revision !== job.revision ||
      previous.status.attempt !== job.attempt ||
      !(
        ["staged", "validating"].includes(previous.status.state) ||
        (resumableTextParse(previous) && continueDeadlineReady(previous)) ||
        (((automaticChecks.length && previous.autoProcess) ||
          (requestOperation && !previous.autoProcess)) &&
          canContinueParsing(previous) &&
          (!previous.largePdfPreparation ||
            Boolean(this.options.largePdfRangeRenderer) ||
            automaticChecks.length > 0))
      )
    )
      return false;
    if (this.now().getTime() >= Date.parse(previous.status.retentionUntil))
      return false;
    this.validateOriginalLink(previous);
    const original = await this.options.repository.original(
      previous.original.originalId,
    );
    if (
      !original ||
      original.intakeId !== previous.status.intakeId ||
      original.original.ownerId !== previous.ownerId ||
      original.original.privateStorageKey !==
        previous.original.privateStorageKey ||
      original.original.serverSha256 !== previous.original.serverSha256
    )
      throw new IntakeError("UNAVAILABLE", 503);
    if (
      previous.largePdfPreparation &&
      previous.status.state === "validating"
    ) {
      const resumed = this.next(previous, "parsing");
      if (
        !(await this.options.repository.change(
          previous,
          resumed,
          undefined,
          automaticChecks,
        ))
      )
        return false;
      previous = resumed;
    }
    // Text-only continuation keeps an existing derived manifest. Deleting it
    // would leave the objects stored and drop them from the account quota.
    if (
      previous.largePdfPreparation?.state === "collecting" &&
      (previous.autoProcess?.generateExercises !== false ||
        (previous.autoProcess.extractText &&
          previous.largePdfPreparation.pageOcr))
    ) {
      if (
        (!automaticChecks.length || !previous.autoProcess) &&
        !(
          requestOperation &&
          !previous.autoProcess &&
          this.options.largePdfRangeRenderer
        )
      )
        throw new IntakeError("FORBIDDEN", 403);
      return this.continueLargePdfPreparation(
        previous,
        automaticChecks,
        !previous.autoProcess ? requestOperation : undefined,
      );
    }
    if (
      previous.largePdfPreparation?.state === "ready" &&
      previous.autoProcess?.generateExercises !== false
    ) {
      if (
        (!automaticChecks.length || !previous.autoProcess) &&
        !(
          requestOperation &&
          !previous.autoProcess &&
          this.options.largePdfRangeRenderer
        )
      )
        throw new IntakeError("FORBIDDEN", 403);
      return this.finishLargePdfPreparation(
        previous,
        automaticChecks,
        !previous.autoProcess ? requestOperation : undefined,
      );
    }
    if (
      previous.parseAttempts >= (this.options.maxAttempts || 3) &&
      !incompleteTextParse(previous) &&
      !pendingTextParsePublish(previous)
    )
      return this.fail(
        previous,
        new IntakeError("UNAVAILABLE", 503, false),
        automaticChecks,
      );
    if (
      previous.status.state === "staged" ||
      (requestOperation &&
        !previous.workDeadline &&
        previous.status.state === "validating")
    ) {
      const validating = this.next(previous, "validating");
      if (previous.status.state === "staged") validating.status.attempt += 1;
      validating.workDeadline = new Date(
        this.now().getTime() + this.timeoutMs,
      ).toISOString();
      if (
        !(await this.options.repository.change(
          previous,
          validating,
          requestOperation,
          automaticChecks,
        ))
      )
        return false;
      previous = validating;
    }
    const controller = new AbortController();
    this.controllers.set(job.intakeId, controller);
    let rangeSource: ReturnType<typeof verifiedLargeRangeSource> | undefined;
    try {
      let parse: (pageRange?: ParsePageRange) => Promise<ParsedDocument>;
      let originalVersion: string | undefined;
      const extractText = previous.autoProcess?.extractText === true;
      const largeDocument =
        (extractText &&
          /\.pdf$/i.test(previous.filename) &&
          !!this.options.parser.parseRange &&
          !!this.options.largeOriginalStorage &&
          !!this.options.repository.options.largeUploads) ||
        previous.byteLength > MAX_BYTES ||
        isIsolatedLargeOriginal(
          previous.ownerId,
          previous.original.originalId,
          previous.original.privateStorageKey,
        ) ||
        (this.options.allowLargeImages &&
          previous.byteLength > 8 * 1024 * 1024 &&
          /\.(?:png|jpe?g)$/i.test(previous.filename));
      if (largeDocument) {
        const storage = this.options.largeOriginalStorage,
          parser = this.options.parser.parseRange;
        if (
          !this.options.repository.options.largeUploads ||
          !storage ||
          !parser ||
          (!/\.pdf$/i.test(previous.filename) &&
            !(
              this.options.allowLargeOffice &&
              /\.(?:docx|pptx)$/i.test(previous.filename)
            ) &&
            !(
              this.options.allowLargeImages &&
              /\.(?:png|jpe?g)$/i.test(previous.filename)
            ))
        )
          throw new IntakeError("UNAVAILABLE", 503, false);
        const source = {
          ownerId: previous.ownerId,
          originalId: previous.original.originalId,
          byteLength: previous.byteLength,
          serverSha256: previous.original.serverSha256,
          ...(isIsolatedLargeOriginal(
            previous.ownerId,
            previous.original.originalId,
            previous.original.privateStorageKey,
          )
            ? { isolated: true as const }
            : {}),
        };
        const trustedOriginalVersion = previous.textParse?.originalVersion;
        const proof = await measureIntake(
          "original_read",
          automaticChecks.length > 0,
          () =>
            this.withTimeout(
              storage.verifyOriginal(
                source,
                controller.signal,
                trustedOriginalVersion,
              ),
              controller,
            ),
        );
        if (!proof)
          throw new IntakeError(
            "INVALID_INPUT",
            422,
            false,
            "source_unavailable",
          );
        originalVersion = storage.verifiedVersion(source, proof);
        const reader = verifiedLargeRangeSource(
          storage,
          source,
          proof,
          controller.signal,
        );
        rangeSource = reader;
        const filename = previous.filename,
          allowEmptyPdf = true;
        parse = (pageRange) =>
          parser.call(this.options.parser, reader, filename, {
            signal: controller.signal,
            allowEmptyPdf,
            ...(pageRange ? { pageRange } : {}),
          });
      } else {
        const bytes = await measureIntake(
          "original_read",
          automaticChecks.length > 0,
          () => this.options.storage.get(previous!.original.privateStorageKey),
        );
        if (
          !bytes ||
          bytes.length !== previous.byteLength ||
          bytes.length > MAX_BYTES ||
          (await measureIntake(
            "original_hash",
            automaticChecks.length > 0,
            () => bytesHash(bytes),
          )) !== previous.original.serverSha256
        )
          throw new IntakeError(
            "INVALID_INPUT",
            422,
            false,
            "source_unavailable",
          );
        const filename = previous.filename,
          allowEmptyPdf =
            previous.status.document?.mediaType === "application/pdf";
        parse = (pageRange) =>
          this.options.parser.parse(bytes, filename, {
            signal: controller.signal,
            allowEmptyPdf,
            ...(pageRange ? { pageRange } : {}),
          });
      }
      const resumingText = resumableTextParse(previous);
      if (!(
        pendingTextParsePublish(previous) && previous.status.state === "parsing"
      )) {
        const parsing = this.next(previous, "parsing");
        if (!resumingText) parsing.parseAttempts += 1;
        parsing.workDeadline = new Date(
          this.now().getTime() + this.timeoutMs,
        ).toISOString();
        if (
          !(await this.options.repository.change(
            previous,
            parsing,
            undefined,
            automaticChecks,
          ))
        )
          return false;
        previous = parsing;
      }
      const slack = Math.min(
        TEXT_PARSE_LOOP_SLACK_MS,
        Math.max(0, Math.floor(this.timeoutMs / 4)),
      );
      const roundDeadline = this.now().getTime() + this.timeoutMs - slack;
      let pages = [...previous.pages];
      let sourceWarnings = [...(previous.sourceWarnings ?? [])];
      let pdfAnnotations = previous.pdfAnnotations;
      let totalPages =
        compatibleTextParse(previous)?.totalPages ??
        previous.textParse?.totalPages ??
        null;
      let document: ParsedDocument | undefined;
      let progressed = false;
      let windowPages = largeDocument
        ? automaticChecks.length > 0
          ? TEXT_PARSE_WINDOW_PAGES
          : TEXT_PARSE_LOADED_WINDOW_PAGES
        : TEXT_PARSE_WINDOW_PAGES;
      const originalOnlyParse =
        previous.autoProcess?.generateExercises === false;
      const persistTextProgress = async (release = false) => {
        const current = previous;
        if (!current || totalPages === null || pages.length > totalPages)
          return false;
        if (
          !release &&
          pages.length < totalPages &&
          pages.length % TEXT_PARSE_CHECKPOINT_PAGES !== 0 &&
          !largeDocument
        )
          return true;
        if (
          pages.reduce((n, p) => n + p.text.length, 0) >
            INTAKE_AI_LIMITS.parsedCharacters ||
          pages.some((p) => p.text.length > INTAKE_AI_LIMITS.parsedCharacters)
        )
          throw new IntakeError(
            "INVALID_INPUT",
            413,
            false,
            "parsed_characters",
          );
        const pending = this.next(current);
        pending.pages = pages;
        pending.sourceWarnings = sourceWarnings;
        pending.pdfAnnotations = pdfAnnotations;
        pending.textParse = {
          version: 1,
          originalSha256: current.original.serverSha256,
          totalPages,
          emptyPages: pages.filter((page) => !page.text.trim()).length,
          ...(originalVersion ? { originalVersion } : {}),
        };
        pending.emptyPageCount = pending.textParse.emptyPages;
        if (pending.status.document)
          pending.status.document = intakeDocumentSchema.parse({
            ...pending.status.document,
            unitCount: totalPages,
          });
        pending.workDeadline = release ? null : current.workDeadline;
        if (
          !(await measureIntake(
            "parse_checkpoint",
            automaticChecks.length > 0,
            () =>
              this.options.repository.change(
                current,
                pending,
                undefined,
                automaticChecks,
              ),
          ))
        )
          return false;
        previous = pending;
        return true;
      };
      if (pendingTextParsePublish(previous)) {
        document = {
          mediaType: previous.status.document?.mediaType ?? "application/pdf",
          sourceUnit: previous.status.document?.sourceUnit ?? "page",
          pages,
          pageCount: compatibleTextParse(previous)!.totalPages,
          warnings: sourceWarnings,
          ...(pdfAnnotations ? { pdfAnnotations } : {}),
        };
      }
      while (!document) {
        const window = nextTextParseWindow(
          pages.length,
          totalPages,
          windowPages,
        );
        if (!window) break;
        if (progressed && this.now().getTime() >= roundDeadline) {
          if (!(await persistTextProgress(true))) return false;
          await this.dispatch(previous);
          return true;
        }
        let chunk: ParsedDocument;
        try {
          chunk = await measureIntake(
            windowPages === 1 ? "parser_retry" : "parser",
            automaticChecks.length > 0,
            () => this.withTimeout(parse(window), controller),
          );
        } catch (error) {
          const timedOut =
            error instanceof IntakeError &&
            (error.failureReason === "parser_timeout" ||
              (error.code === "UNAVAILABLE" && error.retryable));
          if (timedOut && window.last > window.first) {
            windowPages = 1;
            continue;
          }
          if (timedOut && progressed) {
            if (!(await persistTextProgress(true))) return false;
            await this.dispatch(previous);
            return true;
          }
          throw error;
        }
        if (
          !uploadMediaSchema.safeParse(chunk.mediaType).success ||
          chunk.mediaType !==
            (previous.status.document?.mediaType ?? "application/pdf") ||
          chunk.pages.length > MAX_PAGES
        )
          throw new IntakeError("INVALID_INPUT");
        if (!chunk.pages.length) {
          if (
            !originalOnlyParse ||
            totalPages === null ||
            window.first > totalPages
          )
            throw new IntakeError("INVALID_INPUT");
          const fillLast =
            window.last >= totalPages ? totalPages : window.first;
          chunk = {
            ...chunk,
            pages: Array.from(
              { length: fillLast - window.first + 1 },
              (_, index) => ({
                page: window.first + index,
                text: "",
                unit: "page" as const,
              }),
            ),
            warnings: uniqueWarnings(chunk.warnings, [
              unreadPageWarning(
                Array.from(
                  { length: fillLast - window.first + 1 },
                  (_, index) => window.first + index,
                ),
              ),
            ]),
          };
          windowPages = fillLast === window.first ? 1 : windowPages;
        }
        const expectedLast =
          totalPages === null ? window.last : Math.min(window.last, totalPages);
        if (
          typeof chunk.pageCount === "number" &&
          (!Number.isSafeInteger(chunk.pageCount) ||
            chunk.pageCount < 1 ||
            chunk.pageCount > MAX_PAGES ||
            (totalPages !== null && chunk.pageCount !== totalPages))
        )
          throw new IntakeError("INVALID_INPUT");
        if (typeof chunk.pageCount === "number") totalPages = chunk.pageCount;
        else if (
          window.first === 1 &&
          chunk.pages[0]?.page === 1 &&
          chunk.pages.every((page, index) => page.page === index + 1) &&
          (chunk.pages.length < expectedLast - window.first + 1 ||
            chunk.pages.length > expectedLast - window.first + 1)
        )
          totalPages = chunk.pages.length;
        else if (
          totalPages === null &&
          chunk.pages.length < expectedLast - window.first + 1
        )
          totalPages = pages.length + chunk.pages.length;
        let incoming =
          totalPages !== null &&
          window.first === 1 &&
          chunk.pages.length === totalPages
            ? [...chunk.pages]
            : chunk.pages.filter(
                (page) =>
                  page.page >= window.first &&
                  page.page <= (totalPages ?? window.last),
              );
        if (
          originalOnlyParse &&
          totalPages !== null &&
          window.last >= totalPages &&
          window.first <= totalPages
        ) {
          const before = incoming.length;
          incoming = fillParsedWindow(incoming, window.first, totalPages);
          if (incoming.length > before) {
            const filled = incoming
              .filter((page) => !page.text.trim())
              .map((page) => page.page);
            if (filled.length)
              sourceWarnings = uniqueWarnings(sourceWarnings, [
                unreadPageWarning(filled),
              ]);
          }
        }
        const appended = appendParsedPages(pages, incoming, window.first);
        if (!appended) throw new IntakeError("INVALID_INPUT");
        pages = appended;
        progressed = true;
        // Request-driven large reads may grow to 32 pages. Automatic rounds
        // stay at 8 so a Worker CPU kill cannot replay a 32-page window and
        // stall with no new checkpoint.
        if (
          largeDocument &&
          automaticChecks.length === 0 &&
          windowPages < TEXT_PARSE_LOADED_WINDOW_PAGES
        )
          windowPages = TEXT_PARSE_LOADED_WINDOW_PAGES;
        sourceWarnings = uniqueWarnings(sourceWarnings, chunk.warnings);
        pdfAnnotations = mergePdfAnnotations(
          pdfAnnotations,
          chunk.pdfAnnotations,
        );
        if (totalPages !== null && pages.length >= totalPages) {
          // Keep the parse deadline. Releasing it would complete the pending
          // draft operation with a still-parsing receipt, and the publish step
          // below could not update that completed row.
          if (!(await persistTextProgress(false))) return false;
          document = {
            ...chunk,
            pages,
            pageCount: totalPages,
            warnings: sourceWarnings,
            ...(pdfAnnotations ? { pdfAnnotations } : {}),
          };
          break;
        }
        if (!(await persistTextProgress(false))) return false;
      }
      if (!document) {
        if (!(await persistTextProgress(true))) return false;
        await this.dispatch(previous);
        return true;
      }
      if (
        !document.pages.length ||
        document.pages.length > MAX_PAGES ||
        !document.pages.every(
          (p, i) => p.page === i + 1 && typeof p.text === "string",
        )
      )
        throw new IntakeError("INVALID_INPUT");
      // Text extraction and pdfimages cannot detect vector diagrams. Every
      // large PDF without the existing short-scan path therefore needs page
      // renderings to preserve visual content, subject to batch/cost limits.
      const originalOnly = previous.autoProcess?.generateExercises === false;
      const scanText =
        extractText &&
        document.mediaType === "application/pdf" &&
        document.pages.some((page) => !page.text.trim());
      if (
        scanText &&
        (!largeDocument ||
          !originalVersion ||
          !automaticChecks.length ||
          !this.options.largePdfRangeRenderer?.readText)
      )
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
      const preparingVisual =
        scanText ||
        Boolean(
          !originalOnly &&
          largeDocument &&
          document.mediaType === "application/pdf" &&
          !document.derivedVisualPages &&
          ((automaticChecks.length > 0 && previous.autoProcess) ||
            (requestOperation &&
              !previous.autoProcess &&
              this.options.largePdfRangeRenderer)) &&
          (this.options.largePdfParser || this.options.largePdfRangeRenderer) &&
          originalVersion &&
          hasReviewedIntakeRecovery(this.options.provider),
        );
      // The range parser never proves that text includes visual content. Until
      // manual uploads have a resumable visual-preparation path, do not publish
      // their text-only result as if the original PDF had been fully handled.
      if (
        !originalOnly &&
        largeDocument &&
        document.mediaType === "application/pdf" &&
        this.options.largePdfRangeRenderer &&
        !preparingVisual
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      const derivedVisuals = extractText
        ? undefined
        : document.derivedVisualPages;
      if (
        derivedVisuals &&
        (!largeDocument ||
          document.mediaType !== "application/pdf" ||
          previous.images ||
          document.pages.length > 8 ||
          document.pages.some((page) => page.text.trim()) ||
          derivedVisuals.length !== document.pages.length ||
          derivedVisuals.some(
            (image, index) =>
              image.page !== index + 1 ||
              image.mediaType !== "image/jpeg" ||
              !(image.bytes instanceof Uint8Array) ||
              image.bytes.length < 1 ||
              image.bytes.length > 1_000_000,
          ) ||
          derivedVisuals.reduce((sum, image) => sum + image.bytes.length, 0) >
            2_000_000)
      )
        throw new IntakeError("INVALID_INPUT");
      if (derivedVisuals)
        for (const image of derivedVisuals) {
          const inspected = inspectDocument(image.bytes, "preview.jpg");
          if (
            inspected.mediaType !== "image/jpeg" ||
            !inspected.width ||
            !inspected.height ||
            inspected.width * inspected.height > 40_000_000
          )
            throw new IntakeError("INVALID_INPUT");
        }
      if (
        document.mediaType === "application/pdf" &&
        !document.pages.some((p) => p.text.trim()) &&
        !derivedVisuals &&
        !preparingVisual &&
        !previous.images?.length
      )
        sourceWarnings.push("PDF 没有可用文字，可归档后补做识别。");
      // Ordinary uploads can fall back to the original when browser page
      // preparation fails. If any unpictured page has no text, its visual
      // content has not been assessed; keep the draft behind human review.
      // A bound continuation is held until all its page images are staged.
      if (
        !largeDocument &&
        document.mediaType === "application/pdf" &&
        document.pages.some((page) => page.text.trim()) &&
        previous.visualPreparation?.state !== "collecting" &&
        document.pages
          .slice(previous.images?.length ?? 0)
          .some((page) => !page.text.trim()) &&
        sourceWarnings.length < 9
      )
        sourceWarnings.push(
          "PDF 部分页面没有可用文字，可能是空白页或图片页，请对照原件。",
        );
      if (
        document.pdfAnnotations &&
        (document.mediaType !== "application/pdf" ||
          !pdfAnnotationsSchema.safeParse(document.pdfAnnotations).success ||
          document.pdfAnnotations.entries.some(
            (item) => item.page > document.pages.length,
          ) ||
          document.pdfAnnotations.handwritingPages.some(
            (page) => page > document.pages.length,
          ))
      )
        throw new IntakeError("INVALID_INPUT", 422);
      if (
        !Array.isArray(sourceWarnings) ||
        sourceWarnings.length > 9 ||
        sourceWarnings.some(
          (warning) =>
            ![
              "嵌入对象未提取，请对照原件。",
              "合并导入的片段未提取，请对照原件。",
              "兼容内容使用备用分支提取，原件显示可能不同，请对照原件。",
              "列表编号可能未完整，请对照原件。",
              "表格合并单元格关系可能未完整保留，请对照原件。",
              "脚注、尾注或演讲者备注可能未完整提取，请对照原件。",
              "脚注、尾注或演讲者备注超出处理范围，未完整提取，请对照原件。",
              "动态图像仅使用静态默认画面，请对照原件。",
              "大图片已转换为预览用于识别，请对照原件。",
              "部分公式结构未提取，请对照原件。",
              "PDF 批注未提取，请对照原件。",
              "PDF 没有可用文字，可归档后补做识别。",
              "PDF 部分页面没有可用文字，可能是空白页或图片页，请对照原件。",
            ].includes(warning) &&
            !(
              typeof warning === "string" &&
              warning.length <= 500 &&
              (/^PDF 页面(?:文字提取失败|阅读顺序可能与显示不同)（第 [1-9][0-9]*(?:、[1-9][0-9]*){0,49} 页(?:，另有 [1-9][0-9]* 页)?），请对照原件。$/.test(
                warning,
              ) ||
                /^幻灯片(?:阅读顺序可能与显示不同|图片未识别)（第 [1-9][0-9]*(?:、[1-9][0-9]*){0,49} 张(?:，另有 [1-9][0-9]* 张)?），请对照原件。$/.test(
                  warning,
                ))
            ),
        )
      )
        throw new IntakeError("INVALID_INPUT");
      if (
        document.pages.reduce((n, p) => n + p.text.length, 0) >
          INTAKE_AI_LIMITS.parsedCharacters ||
        document.pages.some(
          (p) => p.text.length > INTAKE_AI_LIMITS.parsedCharacters,
        )
      )
        throw new IntakeError("INVALID_INPUT", 413, false, "parsed_characters");
      if (preparingVisual && originalVersion) {
        const preparing = this.next(previous);
        preparing.pages = clone(document.pages);
        preparing.emptyPageCount = preparing.pages.filter(
          (page) => !page.text.trim(),
        ).length;
        preparing.sourceWarnings = sourceWarnings;
        preparing.largePdfPreparation = {
          // Bind only new automatic, fully scanned PDFs. In-flight and paid
          // legacy tasks must continue with their original immutable plan.
          ...((scanText ||
            preparing.emptyPageCount === preparing.pages.length) &&
          automaticChecks.length &&
          previous.autoProcess &&
          this.options.largePdfRangeRenderer?.readText
            ? { pageOcr: { engine: "tesseract-v1" as const, through: 0 } }
            : {}),
          // Persist the encoding choice across retries and deployment changes.
          ...(scanText || preparing.emptyPageCount === preparing.pages.length
            ? { compactOcr: true as const }
            : {}),
          version: 1,
          originalSha256: previous.original.serverSha256,
          originalVersion,
          sourceHash: await requestHash(preparing.pages),
          state: "collecting",
          images: [],
        };
        preparing.status.document = intakeDocumentSchema.parse({
          mediaType: "application/pdf",
          sourceUnit: "page",
          unitCount: preparing.pages.length,
        });
        preparing.workDeadline = null;
        return this.options.repository.change(
          previous,
          preparing,
          undefined,
          automaticChecks,
        );
      }
      const ready = this.next(previous, "awaiting_confirmation");
      delete ready.textParse;
      if (derivedVisuals) {
        ready.derivedLargePdfVisual = true;
        ready.images = await Promise.all(
          derivedVisuals.map(async (image) => ({
            sha256: await bytesHash(image.bytes),
            byteLength: image.bytes.length,
            mediaType: image.mediaType,
          })),
        );
      }
      if (
        previous.images &&
        (document.mediaType !== "application/pdf" ||
          previous.images.length !== Math.min(document.pages.length, 8))
      )
        throw new IntakeError("INVALID_INPUT");
      const metadata = intakeDocumentSchema.parse({
        mediaType: document.mediaType,
        sourceUnit: document.sourceUnit ?? "page",
        unitCount: document.pages.length,
        ...(ready.images ? { visualPageCount: ready.images.length } : {}),
      });
      ready.status.document = metadata;
      if (
        ready.visualPreparation?.state === "collecting" &&
        document.pages.length <= 8
      )
        ready.visualPreparation.state = "unneeded";
      ready.pages = clone(document.pages);
      if (extractText && document.mediaType === "application/pdf")
        ready.finalTextPages = {
          total: ready.pages.length,
          missing: [],
          engine: "embedded",
        };
      ready.emptyPageCount = ready.pages.filter(
        (page) => !page.text.trim(),
      ).length;
      if (document.pdfAnnotations)
        ready.pdfAnnotations = clone(document.pdfAnnotations);
      ready.sourceWarnings = [...sourceWarnings];
      ready.parsedRevision = ready.status.revision;
      ready.workDeadline = null;
      ready.status.receipt = {
        receiptId: crypto.randomUUID(),
        intakeId: ready.status.intakeId,
        accountId: ready.ownerId,
        serverSha256: ready.original.serverSha256,
        byteLength: ready.byteLength,
        originalId: ready.original.originalId,
        verifiedAt: this.timestamp(),
        materialVersionId: null,
        committedAt: null,
      };
      if (
        this.options.autoDraft &&
        previous.autoProcess?.generateExercises !== false &&
        !(
          (document.mediaType === "application/pdf" ||
            document.sourceUnit === "slide") &&
          !document.pages.some((p) => p.text.trim()) &&
          !ready.images?.length &&
          !preparingVisual
        ) &&
        (!largeDocument ||
          derivedVisuals ||
          document.pages.some((p) => p.text.trim()) ||
          (this.options.allowLargeImages && document.sourceUnit === "image"))
      )
        ready.status.modelJob = {
          operationId: crypto.randomUUID(),
          state: "queued",
          revision: ready.status.revision,
          attempt: ready.status.attempt,
        };
      return measureIntake("parse_save", automaticChecks.length > 0, () =>
        this.options.repository.change(
          previous!,
          ready,
          undefined,
          automaticChecks,
        ),
      );
    } catch (error) {
      return this.fail(previous, error, automaticChecks);
    } finally {
      if (rangeSource) closeLargePdfRangeSession(rangeSource);
      controller.abort();
      if (this.controllers.get(job.intakeId) === controller)
        this.controllers.delete(job.intakeId);
    }
  }
  private async continueLargePdfPreparation(
    previous: IntakeRecord,
    checks: readonly Statement[],
    requestOperation?: IntakeOperation,
  ): Promise<boolean> {
    const large = this.options.largeOriginalStorage,
      fetcher = this.options.largePdfParser,
      rangeRenderer = this.options.largePdfRangeRenderer,
      prep = previous.largePdfPreparation;
    if (
      !large ||
      (!fetcher && !rangeRenderer) ||
      !prep ||
      prep.state !== "collecting" ||
      !previous.pages.length ||
      prep.images.length > previous.pages.length ||
      prep.sourceHash !== (await requestHash(previous.pages))
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const started = this.next(previous);
    started.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    if (
      !(await this.options.repository.change(
        previous,
        started,
        requestOperation,
        checks,
      ))
    )
      return false;
    const controller = new AbortController();
    this.controllers.set(started.status.intakeId, controller);
    let writer: LargePdfPreparationWriter | undefined;
    let savedText = started;
    try {
      const original = {
        ownerId: started.ownerId,
        originalId: started.original.originalId,
        byteLength: started.byteLength,
        serverSha256: started.original.serverSha256,
        ...(isIsolatedLargeOriginal(
          started.ownerId,
          started.original.originalId,
          started.original.privateStorageKey,
        )
          ? { isolated: true as const }
          : {}),
      };
      if (prep.originalSha256 !== started.original.serverSha256)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      // This version was persisted after verification. Recheck metadata and
      // bind each range to it, even when the next window runs on a cold worker.
      const proof = await measureIntake(
        "original_read",
        checks.length > 0,
        () =>
          this.withTimeout(
            large.verifyOriginal(
              original,
              controller.signal,
              prep.originalVersion,
            ),
            controller,
          ),
      );
      if (
        !proof ||
        large.verifiedVersion(original, proof) !== prep.originalVersion
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      const reader = verifiedLargeRangeSource(
        large,
        original,
        proof,
        controller.signal,
      );
      if (prep.pageOcr) {
        const read = rangeRenderer?.readText;
        const count = started.pages.length;
        const first = prep.pageOcr.through + 1;
        if (
          !read ||
          !checks.length ||
          !started.autoProcess ||
          requestOperation ||
          prep.pageOcr.engine !== "tesseract-v1" ||
          !prep.compactOcr ||
          prep.images.length ||
          prep.reservations?.length ||
          started.images?.length ||
          started.visualBatches ||
          started.status.modelJob ||
          !Number.isSafeInteger(first) ||
          first < 1 ||
          first > count ||
          count !== started.status.document?.unitCount ||
          started.pages.some(
            (p, i) =>
              p.page !== i + 1 ||
              (!started.autoProcess?.extractText &&
                p.page >= first &&
                p.text.trim()),
          )
        )
          throw new IntakeError("SOURCE_UNAVAILABLE", 403);
        const pages = clone(started.pages);
        // Preserve embedded text. Render only gaps, advancing the persisted
        // prefix over intact pages even when gaps are far apart.
        const window = pages
          .slice(first - 1)
          .filter((p) => !p.text.trim())
          .slice(0, 16)
          .map((p) => p.page);
        let nextPage = first;
        const advance = () => {
          while (nextPage <= count && pages[nextPage - 1].text.trim())
            nextPage++;
        };
        advance();
        let received = 0;
        let characters = pages.reduce((n, page) => n + page.text.length, 0);
        const checkpoint = async (end: boolean) => {
          if (controller.signal.aborted)
            throw new IntakeError("UNAVAILABLE", 503, true);
          const next = this.next(savedText);
          next.pages = clone(pages);
          next.largePdfPreparation = {
            ...prep,
            sourceHash: await requestHash(next.pages),
            pageOcr: { engine: "tesseract-v1", through: nextPage - 1 },
          };
          if (end) next.workDeadline = null;
          if (
            !(await this.options.repository.change(
              savedText,
              next,
              undefined,
              checks,
            ))
          )
            throw new IntakeError("REVISION_CONFLICT", 409);
          savedText = next;
        };
        if (window.length)
          await this.withTimeout(
            read(reader, window, controller.signal, async (result) => {
              if (
                controller.signal.aborted ||
                result.page !== nextPage ||
                result.pageCount !== count ||
                result.page !== window[received]
              )
                throw new IntakeError("SOURCE_UNAVAILABLE", 403);
              const existing = pages[nextPage - 1].text;
              const text = checkedOcrSource(result.text);
              characters += text.length - existing.length;
              if (characters > INTAKE_AI_LIMITS.parsedCharacters)
                throw new IntakeError(
                  "INVALID_INPUT",
                  413,
                  false,
                  "parsed_characters",
                );
              pages[nextPage - 1].text = text;
              nextPage++;
              received++;
              advance();
              // Never checkpoint the final page before the renderer resolves.
              if (received % 4 === 0 && received < window.length)
                await checkpoint(false);
            }),
            controller,
          );
        if (received !== window.length)
          throw new IntakeError("UNAVAILABLE", 503, true, "parser_render");
        if (nextPage <= count) {
          await checkpoint(true);
          return true;
        }
        if (
          !(await large.matchesVerifiedVersion(original, prep.originalVersion))
        )
          throw new IntakeError("SOURCE_UNAVAILABLE", 403);
        const course = await this.options.repository.confirmationCourse(
          started.ownerId,
          started.autoProcess.courseId,
        );
        const ready = this.next(savedText, "awaiting_confirmation");
        delete ready.textParse;
        delete ready.largePdfPreparation;
        delete ready.failureDiagnostic;
        ready.pages = pages;
        ready.finalTextPages = {
          total: count,
          missing: pages.filter((p) => !p.text.trim()).map((p) => p.page),
          engine: "tesseract-v1",
        };
        ready.emptyPageCount = pages.filter((p) => !p.text.trim()).length;
        ready.parsedRevision = ready.status.revision;
        ready.workDeadline = null;
        ready.status.failure = null;
        ready.status.receipt = {
          receiptId: crypto.randomUUID(),
          intakeId: ready.status.intakeId,
          accountId: ready.ownerId,
          serverSha256: ready.original.serverSha256,
          byteLength: ready.byteLength,
          originalId: ready.original.originalId,
          verifiedAt: this.timestamp(),
          materialVersionId: null,
          committedAt: null,
        };
        const value = originalOnlyDraft(course.course, ready.filename);
        value.warnings = [
          ready.emptyPageCount
            ? `已逐页识别文字，${ready.emptyPageCount} 页未读到文字，请核对原件。`
            : "已逐页识别文字，请核对原件和分类。",
          ...(ready.sourceWarnings ?? []),
        ].slice(0, 20);
        ready.draft = { revision: crypto.randomUUID(), value };
        ready.status.draft = clone(ready.draft);
        return this.options.repository.change(
          savedText,
          ready,
          undefined,
          checks,
        );
      }
      writer = new LargePdfPreparationWriter(
        started,
        this.options.repository,
        this.options.storage,
        checks,
        prep.originalVersion,
        async (ownerId, neededBytes) => {
          await this.reclaim(false, {
            ownerId,
            neededBytes,
            objectLimit: RECLAIM_ON_DEMAND_OBJECT_LIMIT,
          });
        },
      );
      const visualWriter = writer;
      const count = started.pages.length,
        offset = prep.images.length;
      // If every page was committed before a lost completion receipt, replay
      // the last window and require the renderer's final receipt again.
      // Only the automatic batch renderer checkpoints each page as it arrives.
      // Amortize browser startup and repeated PDF range reads only when the
      // automatic lease has room for a full render timeout plus final writes.
      // A lost final receipt always rechecks at most the old eight-page tail.
      const leaseUntil = Date.parse(started.autoProcess?.lease?.until ?? "");
      const widerWindow =
        prep.compactOcr &&
        offset < count &&
        this.timeoutMs === INTAKE_PARSE_TIMEOUT_MS &&
        leaseUntil - this.now().getTime() >= this.timeoutMs + 30_000;
      const windowSize = !rangeRenderer
        ? 32
        : checks.length && rangeRenderer.renderPages
          ? widerWindow
            ? 16
            : 8
          : 2;
      const first =
        offset === count
          ? Math.floor((count - 1) / windowSize) * windowSize + 1
          : offset + 1;
      const last = Math.min(count, first + windowSize - 1);
      if (rangeRenderer) {
        const pages = Array.from(
          { length: last - first + 1 },
          (_, index) => first + index,
        );
        const persisted = new Set<number>();
        const persistVisual = async (
          visual: LargeRangePdfPageImage,
          page = visual.page,
        ) => {
          if (persisted.has(page)) return;
          if (
            visual.page !== page ||
            visual.pageCount !== count ||
            visual.mediaType !== "image/jpeg" ||
            !(visual.bytes instanceof Uint8Array) ||
            visual.bytes.length < 1 ||
            visual.bytes.length > 250_000 ||
            (await bytesHash(visual.bytes)) !== visual.sha256
          )
            throw new IntakeError("SOURCE_UNAVAILABLE", 403);
          await visualWriter.append(
            {
              page,
              sha256: visual.sha256,
              byteLength: visual.bytes.length,
              mediaType: "image/jpeg",
            },
            visual.bytes,
          );
          persisted.add(page);
        };
        const visuals = rangeRenderer.renderPages
          ? await measureIntake("visual_window", checks.length > 0, () =>
              this.withTimeout(
                rangeRenderer.renderPages!(
                  reader,
                  pages,
                  controller.signal,
                  persistVisual,
                  prep.compactOcr,
                ),
                controller,
              ),
            )
          : await this.withTimeout(
              (async () => {
                const collected = [];
                for (const page of pages) {
                  const visual = await rangeRenderer.render(
                    reader,
                    page,
                    controller.signal,
                  );
                  await persistVisual(visual, page);
                  collected.push(visual);
                }
                return collected;
              })(),
              controller,
            );
        if (visuals.length !== pages.length)
          throw new IntakeError("SOURCE_UNAVAILABLE", 403);
        for (const [index, visual] of visuals.entries())
          await persistVisual(visual, pages[index]!);
      } else {
        const result = await this.withTimeout(
          streamLargePdfVisuals(
            reader,
            started.filename,
            fetcher!,
            controller.signal,
            (meta, bytes) => writer!.append(meta, bytes),
            { first, last },
          ),
          controller,
        );
        if ((await requestHash(result.pages)) !== prep.sourceHash)
          throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      }
      const current = writer.record;
      if (current.largePdfPreparation!.images.length < count) {
        const pending = this.next(current);
        pending.workDeadline = null;
        return this.options.repository.change(
          current,
          pending,
          undefined,
          checks,
        );
      }
      const complete = await writer.complete();
      return this.finishLargePdfPreparation(complete, checks);
    } catch (error) {
      const current = writer?.record ?? savedText;
      const live = await this.options.repository.load(started.status.intakeId);
      if (
        live?.status.state === "cancelled" ||
        live?.autoProcess?.revokedAt ||
        live?.autoProcess?.errorCode === "CANCELLED"
      )
        return false;
      if (
        current.status.state === "parsing" &&
        error instanceof IntakeError &&
        error.retryable &&
        (error.failureReason === "parser_timeout" ||
          error.code === "UNAVAILABLE")
      ) {
        const pending = this.next(current);
        pending.workDeadline = null;
        pending.status.failure = null;
        if (pending.largePdfPreparation?.pageOcr)
          pending.largePdfPreparation.pageOcr.failure =
            error instanceof OcrStepError
              ? error.detail
              : (error.failureReason ?? "unavailable");
        pending.failureDiagnostic = {
          revision: pending.status.revision,
          reason:
            error.failureReason === "parser_timeout" ||
            error.failureReason === "parser_render" ||
            error.failureReason === "parser_engine" ||
            error.failureReason === "parser_range"
              ? error.failureReason
              : current.largePdfPreparation?.state === "collecting"
                ? "parser_engine"
                : "parser_timeout",
        };
        return this.options.repository.change(
          current,
          pending,
          undefined,
          checks,
        );
      }
      const marked =
        error instanceof IntakeError &&
        error.code === "INVALID_INPUT" &&
        !error.failureReason
          ? new IntakeError(
              "INVALID_INPUT",
              error.status,
              false,
              error.status === 413 ? "parser_limit" : "parser_rejected",
            )
          : error;
      return this.fail(current, marked, checks);
    } finally {
      controller.abort();
      if (this.controllers.get(started.status.intakeId) === controller)
        this.controllers.delete(started.status.intakeId);
    }
  }
  private async finishLargePdfPreparation(
    complete: IntakeRecord,
    checks: readonly Statement[],
    requestOperation?: IntakeOperation,
  ): Promise<boolean> {
    const prep = complete.largePdfPreparation,
      large = this.options.largeOriginalStorage;
    if (
      !prep ||
      prep.state !== "ready" ||
      !large ||
      prep.images.length !== complete.pages.length ||
      prep.sourceHash !== (await requestHash(complete.pages)) ||
      prep.originalSha256 !== complete.original.serverSha256 ||
      !(await large.matchesVerifiedVersion(
        {
          ownerId: complete.ownerId,
          originalId: complete.original.originalId,
          byteLength: complete.byteLength,
          serverSha256: complete.original.serverSha256,
          ...(isIsolatedLargeOriginal(
            complete.ownerId,
            complete.original.originalId,
            complete.original.privateStorageKey,
          )
            ? { isolated: true as const }
            : {}),
        },
        prep.originalVersion,
      ))
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const count = complete.pages.length,
      ready = this.next(complete, "awaiting_confirmation");
    ready.status.document = intakeDocumentSchema.parse({
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: count,
      visualPageCount: Math.min(count, 8),
    });
    ready.images = complete
      .largePdfPreparation!.images.slice(0, Math.min(count, 8))
      .map(({ sha256, byteLength, mediaType }) => ({
        sha256,
        byteLength,
        mediaType,
      }));
    ready.parsedRevision = ready.status.revision;
    ready.workDeadline = null;
    ready.status.receipt = {
      receiptId: crypto.randomUUID(),
      intakeId: ready.status.intakeId,
      accountId: ready.ownerId,
      serverSha256: ready.original.serverSha256,
      byteLength: ready.byteLength,
      originalId: ready.original.originalId,
      verifiedAt: this.timestamp(),
      materialVersionId: null,
      committedAt: null,
    };
    if (
      this.options.autoDraft &&
      complete.autoProcess?.generateExercises !== false
    )
      ready.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "queued",
        revision: ready.status.revision,
        attempt: ready.status.attempt,
      };
    return this.options.repository.change(
      complete,
      ready,
      requestOperation
        ? { ...requestOperation, state: "complete", receipt: ready.status }
        : undefined,
      checks,
    );
  }
  private async withTimeout<T>(
    work: Promise<T>,
    controller?: AbortController,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            controller?.abort();
            reject(new IntakeError("UNAVAILABLE", 503, true));
          }, this.timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private async fail(
    previous: IntakeRecord,
    error: unknown,
    checks: readonly Statement[] = [],
  ): Promise<boolean> {
    const live = await this.options.repository.load(previous.status.intakeId);
    if (
      live &&
      (live.status.state === "cancelled" ||
        live.autoProcess?.revokedAt ||
        live.autoProcess?.errorCode === "CANCELLED")
    )
      return false;
    logIntakeFailure("intake_background", error, previous.status.intakeId);
    const terminalRecognizeFailure =
      error instanceof IntakeError &&
      error.code === "UNSAFE_OUTPUT" &&
      previous.status.state === "awaiting_confirmation";
    const next = this.next(
      previous,
      previous.status.state === "committed"
        ? "committed"
        : previous.status.state === "awaiting_confirmation" &&
            !terminalRecognizeFailure
          ? "awaiting_confirmation"
          : "failed",
    );
    next.workDeadline = null;
    const safe =
      error instanceof IntakeError
        ? error
        : new IntakeError("UNAVAILABLE", 503, true);
    next.status.failure = { code: safe.code, retryable: safe.retryable };
    const reason =
      safe.failureReason ??
      (previous.largePdfPreparation?.state === "collecting" &&
      safe.code === "UNAVAILABLE"
        ? "parser_engine"
        : previous.status.state === "parsing" && safe.code === "INVALID_INPUT"
          ? safe.status === 413
            ? "parser_limit"
            : "parser_rejected"
          : undefined);
    if (reason)
      next.failureDiagnostic = { revision: next.status.revision, reason };
    if (
      next.status.modelJob?.state === "running" ||
      (next.status.modelJob?.intent === "recall_questions" &&
        next.status.modelJob.state === "queued")
    )
      next.status.modelJob = {
        ...next.status.modelJob,
        state:
          next.status.modelJob.state === "running" &&
          this.options.provider.mode === "approved_live"
            ? "unknown"
            : "failed",
        revision: next.status.revision,
      };
    if (previous.status.state !== "committed") {
      next.status.draft = null;
      next.draft = null;
      delete next.draftCompletion;
    }
    return this.options.repository.change(previous, next, undefined, checks);
  }
  private parseOperation(input: Operation & { intakeId: string }) {
    const parsed = intakeOperationSchema.safeParse(input);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    return parsed.data;
  }
  async draft(
    principal: TrustedPrincipal,
    raw: Operation & { intakeId: string },
  ): Promise<IntakeStatus> {
    if (!this.options.requestDrivenIntake)
      return this.draftAttempt(principal, raw);
    const owner = account(principal, "own:uploads:write");
    const input = this.parseOperation(raw);
    const hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      routes.draft,
      input,
      hash,
      true,
    );
    if (replay) return replay;
    const previous = await this.own(principal, input.intakeId);
    this.unexpired(previous);
    if (previous.autoProcess?.extractText)
      throw new IntakeError("FORBIDDEN", 403);
    // A manual range PDF uses this very request to collect the next window.
    // Client-supplied visuals and automatic jobs must finish on their own path.
    const manualRangeCollection =
      this.options.largePdfRangeRenderer &&
      previous.largePdfPreparation?.state === "collecting" &&
      previous.status.state === "parsing" &&
      !previous.autoProcess &&
      !previous.visualPreparation;
    if (incompleteVisualCollection(previous) && !manualRangeCollection)
      throw new IntakeError("UNAVAILABLE", 503, true);
    if (
      previous.status.state === "staged" ||
      (previous.status.state === "validating" && !previous.workDeadline) ||
      (previous.status.state === "parsing" &&
        !previous.autoProcess &&
        (!previous.workDeadline ||
          Date.parse(previous.workDeadline) <= this.now().getTime()) &&
        ((this.options.largePdfRangeRenderer && previous.largePdfPreparation) ||
          incompleteTextParse(previous)))
    ) {
      if (previous.status.revision !== input.expectedRevision)
        return this.replayConflict(
          principal,
          owner,
          routes.draft,
          input,
          hash,
          true,
        );
      await this.process(
        {
          intakeId: previous.status.intakeId,
          revision: previous.status.revision,
          attempt: previous.status.attempt,
        },
        {
          ...this.op(
            owner,
            routes.draft,
            input.operationId,
            hash,
            null,
            "pending",
          ),
          intakeId: input.intakeId,
        },
      );
      return (
        (await this.replayStatus(
          principal,
          owner,
          routes.draft,
          input,
          hash,
          true,
        )) ?? (await this.status(principal, input.intakeId))
      );
    }
    if (["validating", "parsing"].includes(previous.status.state))
      return clone(previous.status);
    return this.draftAttempt(principal, input);
  }
  private rejectedQuestionAttemptCheck(
    owner: string,
    intakeId: string,
    operationId: string,
    revision: string,
    attempt: number,
    executionOperationId = operationId,
  ): Statement {
    return {
      sql: `SELECT CASE WHEN EXISTS(
        SELECT 1 FROM material_intake_operations o
        JOIN workbench_snapshot w ON w.id='stage2-budget:execution.'||o.actor_id||'.'||?
        WHERE o.actor_id=? AND o.intake_id=? AND o.route='/materials/regenerate-questions'
          AND o.operation_id=? AND o.state='complete' AND json_valid(o.receipt)
          AND json_extract(o.receipt,'$.modelJob.operationId')=o.operation_id
          AND json_extract(o.receipt,'$.modelJob.state')='unknown'
          AND json_extract(o.receipt,'$.modelJob.intent')='recall_questions'
          AND json_extract(o.receipt,'$.modelJob.revision')=?
          AND json_extract(o.receipt,'$.modelJob.attempt')=?
          AND json_valid(w.payload) AND json_extract(w.payload,'$.state')='unknown'
          AND json_extract(w.payload,'$.failurePhase')='transport'
          AND json_extract(w.payload,'$.result.providerHttpStatus')=403
          AND json_type(w.payload,'$.receipt') IS NULL
      ) THEN 1 ELSE 0 END`,
      bindings: [
        executionOperationId,
        owner,
        intakeId,
        operationId,
        revision,
        attempt,
      ],
    };
  }

  private async rejectedQuestionChild(
    record: IntakeRecord,
    singleOnly: boolean,
  ): Promise<string | null> {
    const state = record.textBatches;
    const marker = record.questionRecovery;
    const job = record.status.modelJob;
    if (
      !state ||
      !marker ||
      !job ||
      (singleOnly && state.batches.length !== 1) ||
      state.ownerId !== record.ownerId ||
      state.intakeId !== record.status.intakeId ||
      state.parentOperationId !== job.operationId ||
      marker.operationId !== job.operationId ||
      state.workingRevision !== marker.workingRevision ||
      marker.attempt !== job.attempt ||
      state.originalSha256 !== record.original.serverSha256 ||
      !(await verifyTextBatchState(state, record.pages))
    )
      return null;
    return (
      state.batches.find((batch) => batch.state === "unknown")?.operationId ??
      null
    );
  }

  async regenerateQuestionsStatus(
    principal: TrustedPrincipal,
    raw: z.infer<typeof regenerateQuestionsSchema>,
  ): Promise<IntakeStatus> {
    const input = regenerateQuestionsSchema.parse(raw);
    const owner = account(principal, "own:uploads:write");
    const operation = await this.replay(
      owner,
      routes.regenerate,
      input.operationId,
      await requestHash(input),
    );
    if (!operation?.intakeId) throw new IntakeError("NOT_FOUND", 404);
    const current = await this.own(principal, operation.intakeId);
    const source = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      owner,
      input.materialVersionId,
      {
        ...this.options.repository.options,
        allowQuestionGeneration: true,
        intakeId: operation.intakeId,
      },
    );
    if (!source || source.receipt.materialVersionId !== input.materialVersionId)
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const live = current.status.modelJob;
    const status =
      live?.operationId === input.operationId &&
      live.intent === "recall_questions"
        ? this.statusSnapshot(current)
        : operation.state === "complete"
          ? validatedStatus(operation.receipt, owner, operation.intakeId)
          : this.statusSnapshot(current);
    const job = status.modelJob;
    if (
      status.receipt?.materialVersionId !== input.materialVersionId ||
      job?.operationId !== input.operationId ||
      job.intent !== "recall_questions" ||
      job.revision !== status.revision ||
      job.attempt !== status.attempt
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    this.validateOriginalLink({ ...current, status });
    // Read only bounded execution metadata for this already-authorized owner
    // and operation. A provider rejection is not evidence of zero billing.
    let providerRejection:
      "access_denied" | "access_denied_partial" | undefined;
    if (
      job.state === "unknown" &&
      current.status.modelJob?.operationId === input.operationId &&
      current.status.modelJob.state === "unknown" &&
      !current.workDeadline &&
      !current.visualBatches
    ) {
      try {
        const child = current.textBatches
          ? await this.rejectedQuestionChild(current, false)
          : undefined;
        if (current.textBatches && !child) return clone(status);
        const check = this.rejectedQuestionAttemptCheck(
          owner,
          operation.intakeId,
          input.operationId,
          current.status.revision,
          current.status.attempt,
          child ?? input.operationId,
        );
        const result = await this.options.repository.db
          .prepare(check.sql)
          .bind(...check.bindings)
          .first<Record<string, number>>();
        if (result && Object.values(result)[0] === 1)
          providerRejection =
            current.textBatches && current.textBatches.batches.length > 1
              ? "access_denied_partial"
              : "access_denied";
      } catch {
        // An unavailable diagnostic never changes the underlying job state.
      }
    }
    // A settled, empty single response is terminal. Only disclose a new
    // user-initiated action. Never replay or edit the original attempt here.
    const plan = current.textBatches;
    const child = plan?.batches[0];
    if (
      operation.state === "complete" &&
      job.state === "failed" &&
      status.failure?.code === "UNSAFE_OUTPUT" &&
      live?.operationId === input.operationId &&
      !current.workDeadline &&
      current.status.revision === status.revision &&
      !current.visualBatches &&
      !status.generatedQuestions?.questions.length &&
      !status.draft?.value.recallQuestions?.length &&
      plan?.batches.length === 1 &&
      child?.state === "pending" &&
      plan.parentOperationId === input.operationId &&
      plan.ownerId === owner &&
      plan.intakeId === operation.intakeId &&
      plan.originalSha256 === current.original.serverSha256 &&
      current.questionRecovery?.operationId === input.operationId &&
      current.questionRecovery.attempt === job.attempt &&
      plan.workingRevision === current.questionRecovery.workingRevision &&
      (await verifyTextBatchState(plan, current.pages))
    ) {
      const proof = await this.options.repository.db
        .prepare(
          `SELECT 1 AS confirmed FROM material_model_calls m
         JOIN ai_daily_usage a ON a.attempt_id=m.attempt_id
         JOIN workbench_snapshot w ON w.id='stage2-budget:execution.'||?||'.'||?
         WHERE m.intake_id=? AND json_extract(m.payload,'$.operationId')=?
           AND json_extract(m.payload,'$.code')='UNSAFE_OUTPUT'
           AND json_extract(m.payload,'$.billing')='reported'
           AND a.state='settled' AND a.charged_cost_micros IS NOT NULL
           AND a.sent_at IS NOT NULL AND a.settled_at IS NOT NULL
           AND json_extract(w.payload,'$.attemptId')=m.attempt_id
           AND json_extract(w.payload,'$.result.intakeId')=m.intake_id
           AND json_extract(w.payload,'$.result.operationId')=?
           AND json_extract(w.payload,'$.failurePhase')='response_validation'
           AND json_extract(w.payload,'$.failureDiagnostic.finishReason')='length'
           AND json_extract(w.payload,'$.failureDiagnostic.contentChars')=0
           AND json_type(w.payload,'$.receipt') IS NULL`,
        )
        .bind(
          owner,
          child.operationId,
          operation.intakeId,
          child.operationId,
          child.operationId,
        )
        .first<{ confirmed: number }>();
      if (proof?.confirmed === 1)
        return { ...clone(status), failureDiagnostic: "recall_empty_settled" };
    }
    // Reading an expired running job never claims cancellation or not-sent.
    // Only the original POST may finish it; this path cannot resume model work.
    return {
      ...clone(status),
      ...(providerRejection ? { providerRejection } : {}),
      ...(operation.state === "complete" &&
      job.state === "failed" &&
      current.status.revision === status.revision &&
      current.failureDiagnostic?.revision === status.revision &&
      current.failureDiagnostic.reason === "model_not_sent"
        ? { failureDiagnostic: "model_not_sent" as const }
        : {}),
    };
  }
  async regenerateQuestions(
    principal: TrustedPrincipal,
    raw: z.infer<typeof regenerateQuestionsSchema>,
  ): Promise<IntakeStatus> {
    const input = regenerateQuestionsSchema.parse(raw);
    const owner = account(principal, "own:uploads:write");
    const hash = await requestHash(input);
    const existing = await this.replay(
      owner,
      routes.regenerate,
      input.operationId,
      hash,
    );
    if (existing && !existing.intakeId)
      throw new IntakeError("UNAVAILABLE", 503);
    const source = existing
      ? null
      : await readPrivateOriginalSnapshot(
          this.options.repository.db,
          owner,
          input.materialVersionId,
          {
            ...this.options.repository.options,
            allowQuestionGeneration: true,
            preferQuestions: true,
          },
        );
    const intakeId = existing?.intakeId ?? source?.row.intakeId;
    if (!intakeId) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const previous = await this.own(principal, intakeId);
    const status = await this.draftAttempt(
      principal,
      {
        contractVersion: CONTRACT_VERSION,
        operationId: input.operationId,
        intakeId,
        expectedRevision: previous.status.revision,
      },
      { versionId: input.materialVersionId, hash },
    );
    // Read the durable diagnostic rather than interpreting a transport error as
    // proof of a zero-send attempt. Old clients do not receive this field.
    if (
      (status.modelJob?.state === "failed" ||
        status.modelJob?.state === "unknown") &&
      status.modelJob.operationId === input.operationId
    ) {
      try {
        return await this.regenerateQuestionsStatus(principal, input);
      } catch {
        // A transient read failure must never turn uncertainty into a retry.
      }
    }
    return status;
  }
  private async questionIdentityChecks(
    principal: TrustedPrincipal,
    record: IntakeRecord,
    background: boolean,
    runnerToken?: string,
    requireBinding = true,
  ): Promise<readonly Statement[]> {
    if (!background)
      return (await this.options.confirmationIdentityChecks?.(principal)) ?? [];
    const owner = account(principal, "own:uploads:write");
    const revision = record.questionRecovery?.authorizationRevision;
    const current = await readAccountAuthority(
      this.options.repository.db,
      owner,
    );
    if (
      !revision ||
      principal.kind !== "account" ||
      principal.grantRevision !== revision ||
      !current ||
      current.principal.grantRevision !== revision ||
      !current.principal.capabilities.includes("own:uploads:write")
    )
      throw new IntakeError("FORBIDDEN", 403);
    if (
      runnerToken &&
      requireBinding &&
      record.questionRecovery?.runnerToken !== runnerToken
    )
      throw new IntakeError("FORBIDDEN", 403);
    return [
      ...(runnerToken
        ? await automaticRunnerChecks(this.options.repository.db, runnerToken)
        : []),
      ...(await maintenanceOpenChecks(this.options.repository.db)),
      ...(await accountLifecycleChecks(this.options.repository.db, owner)),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_users u WHERE u.id=? AND u.role='user' AND ('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=u.id),'ungranted')||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=u.id),'-'))=?) THEN 1 ELSE 0 END",
        bindings: [owner, revision],
      },
    ];
  }
  async recoverQuestions(
    principal: TrustedPrincipal,
    raw: z.infer<typeof regenerateQuestionsSchema>,
    background = false,
    runnerToken?: string,
  ): Promise<IntakeStatus> {
    const input = regenerateQuestionsSchema.parse(raw);
    const owner = account(principal, "own:uploads:write");
    const hash = await requestHash(input);
    const op = await this.replay(
      owner,
      routes.regenerate,
      input.operationId,
      hash,
    );
    if (!op?.intakeId) throw new IntakeError("NOT_FOUND", 404);
    const previous = await this.own(principal, op.intakeId);
    const job = previous.status.modelJob;
    if (job?.operationId === input.operationId && job.state === "complete")
      return this.regenerateQuestionsStatus(principal, input);
    const marker = previous.questionRecovery;
    const expiredRunning =
      job?.state === "running" &&
      !!previous.workDeadline &&
      Date.parse(previous.workDeadline) <= this.now().getTime();
    if (
      previous.status.state !== "committed" ||
      job?.intent !== "recall_questions" ||
      job.operationId !== input.operationId ||
      job.revision !== previous.status.revision ||
      job.attempt !== previous.status.attempt ||
      !(job.state === "unknown" || expiredRunning) ||
      !marker ||
      marker.operationId !== input.operationId ||
      marker.attempt !== job.attempt ||
      !uuid.safeParse(marker.workingRevision).success ||
      previous.status.receipt?.materialVersionId !== input.materialVersionId ||
      !hasReviewedIntakeRecovery(this.options.provider)
    )
      throw new IntakeError("UNAVAILABLE", 503, false);
    const source = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      owner,
      input.materialVersionId,
      {
        ...this.options.repository.options,
        allowQuestionGeneration: true,
        intakeId: op.intakeId,
      },
    );
    if (!source || source.row.intakeId !== op.intakeId)
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    if (
      !(await this.originalVerified(
        source.original.original,
        source.receipt.byteLength,
      ))
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    if (previous.textBatches) {
      const state = previous.textBatches;
      if (
        state.ownerId !== owner ||
        state.intakeId !== op.intakeId ||
        state.parentOperationId !== input.operationId ||
        state.workingRevision !== marker.workingRevision ||
        state.originalSha256 !== previous.original.serverSha256 ||
        !(await verifyTextBatchState(state, previous.pages))
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      const next = this.next(previous);
      next.questionRecovery = { ...marker };
      if (runnerToken) next.questionRecovery.runnerToken = runnerToken;
      else delete next.questionRecovery.runnerToken;
      next.status.failure = null;
      next.status.modelJob = {
        ...job,
        state: "running",
        revision: next.status.revision,
      };
      next.workDeadline = new Date(
        this.now().getTime() + this.timeoutMs,
      ).toISOString();
      const checks = [
        ...privateOriginalSnapshotChecks(
          source,
          this.options.repository.options,
        ),
        ...(await this.questionIdentityChecks(
          principal,
          previous,
          background,
          runnerToken,
          false,
        )),
        {
          sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state=? AND receipt IS ? AND intake_id=?) THEN 1 ELSE 0 END",
          bindings: [
            owner,
            routes.regenerate,
            input.operationId,
            hash,
            op.state,
            op.receipt === null ? null : JSON.stringify(op.receipt),
            op.intakeId,
          ],
        },
      ];
      if (
        !(await this.options.repository.change(
          previous,
          next,
          undefined,
          checks,
        ))
      )
        return this.regenerateQuestionsStatus(principal, input);
      // This invocation is capture-only. A later, separate scheduled step may
      // continue remaining batches after the verified capture is checkpointed.
      return this.processTextBatches(
        principal,
        next,
        hash,
        { versionId: input.materialVersionId, hash },
        undefined,
        true,
        background,
        false,
        runnerToken,
      );
    }
    const controller = new AbortController();
    const context = {
      intakeId: op.intakeId,
      extractedPages: previous.pages,
      document: previous.status.document,
      courses: [],
      signal: controller.signal,
      operationId: input.operationId,
      generateExercises: true,
      generationIntent: "recall_questions" as const,
    };
    let rawDraft: unknown;
    try {
      rawDraft = await this.withTimeout(
        recoverReviewedIntakeCapture(this.options.provider, context),
        controller,
      );
    } finally {
      controller.abort();
    }
    const discarded = trustedRecallDiscardedCount(rawDraft);
    const limited = isLimitedRecallOutput(rawDraft);
    if (discarded === undefined)
      throw new IntakeError("UNAVAILABLE", 503, false);
    const checked = await validateRecallQuestionsDraft(rawDraft, context);
    if (checked.discardedQuestionCount !== undefined)
      throw new IntakeError("UNAVAILABLE", 503, false);
    const next = this.next(previous);
    if (previous.draft) {
      const value = {
        ...previous.draft.value,
        recallQuestions: checked.recallQuestions,
        warnings: discarded
          ? withOptionalRecallWarning(
              previous.draft.value.warnings,
              `本次生成有 ${discarded} 道题因核对或数量限制未保留。`,
            )
          : previous.draft.value.warnings,
      };
      if (limited)
        value.warnings = withOptionalRecallWarning(
          value.warnings,
          MODEL_LENGTH_WARNING,
        );
      next.draft = { revision: crypto.randomUUID(), value };
      next.draftCompletion = {
        draftRevision: next.draft.revision,
        operationId: input.operationId,
        route: routes.regenerate,
        attempt: job.attempt,
      };
      next.status.draft = clone(next.draft);
    } else {
      next.status.generatedQuestions = {
        operationId: input.operationId,
        questions: checked.recallQuestions,
        ...(discarded && discarded + checked.recallQuestions.length <= 8
          ? { discardedQuestionCount: discarded }
          : {}),
        ...(limited || discarded + checked.recallQuestions.length > 8
          ? {
              batchNotice: [
                discarded + checked.recallQuestions.length > 8
                  ? `本次生成有 ${discarded} 道题因核对或数量限制未保留。`
                  : undefined,
                limited ? MODEL_LENGTH_WARNING : undefined,
              ]
                .filter(Boolean)
                .join(" "),
            }
          : {}),
      };
    }
    next.status.failure = null;
    next.status.modelJob = {
      ...job,
      state: "complete",
      revision: next.status.revision,
    };
    next.workDeadline = null;
    delete next.questionRecovery;
    const checks = [
      ...privateOriginalSnapshotChecks(source, this.options.repository.options),
      ...((await this.options.confirmationIdentityChecks?.(principal)) ?? []),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state=? AND receipt IS ? AND intake_id=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.regenerate,
          input.operationId,
          hash,
          op.state,
          op.receipt === null ? null : JSON.stringify(op.receipt),
          op.intakeId,
        ],
      },
    ];
    const completed = this.op(
      owner,
      routes.regenerate,
      input.operationId,
      hash,
      next.status,
    );
    if (
      !(await this.options.repository.change(previous, next, completed, checks))
    )
      return this.regenerateQuestionsStatus(principal, input);
    return clone(next.status);
  }
  async runPendingQuestionBatches(
    dryRun = true,
    scope?: { ownerId: string; intakeId: string },
  ): Promise<readonly string[]> {
    const scoped = Boolean(scope);
    const nowIso = this.timestamp();
    const recoverableUnknown = `(
      json_extract(payload,'$.status.modelJob.state')='unknown'
      AND (
        EXISTS(SELECT 1 FROM json_each(payload,'$.textBatches.batches') b WHERE json_extract(b.value,'$.state')='queued')
        OR NOT EXISTS(SELECT 1 FROM json_each(payload,'$.textBatches.batches') b WHERE json_extract(b.value,'$.state')!='complete')
        OR EXISTS(
          SELECT 1 FROM json_each(payload,'$.textBatches.batches') b
          JOIN workbench_snapshot e ON e.id='stage2-budget:execution.' || owner_id || '.' || json_extract(b.value,'$.operationId')
          WHERE json_extract(b.value,'$.state')='unknown'
            AND json_valid(e.payload)
            AND (
              (json_extract(e.payload,'$.state')='complete' AND json_type(e.payload,'$.receipt')='object')
              OR (json_extract(e.payload,'$.state')='unknown' AND json_extract(e.payload,'$.result.billing')='reported')
            )
        )
      )
    )`;
    const row = await this.options.repository.db
      .prepare(
        scoped
          ? `SELECT intake_id,owner_id,payload FROM material_intakes
      WHERE intake_id=? AND owner_id=? AND state='committed' AND retention_until>? AND json_valid(payload) AND json_type(payload,'$.textBatches')='object'
      AND json_extract(payload,'$.status.modelJob.intent')='recall_questions'
      AND (json_extract(payload,'$.status.modelJob.state')='queued' OR
        ${recoverableUnknown} OR
        (json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.workDeadline')<=?))
      LIMIT 1`
          : `SELECT intake_id,owner_id,payload FROM material_intakes
      WHERE state='committed' AND retention_until>? AND json_valid(payload) AND json_type(payload,'$.textBatches')='object'
      AND json_extract(payload,'$.status.modelJob.intent')='recall_questions'
      AND (json_extract(payload,'$.status.modelJob.state')='queued' OR
        ${recoverableUnknown} OR
        (json_extract(payload,'$.status.modelJob.state')='running' AND json_extract(payload,'$.workDeadline')<=?))
      ORDER BY CASE WHEN json_extract(payload,'$.status.modelJob.state')='unknown' THEN 1 ELSE 0 END, json_extract(payload,'$.touchedAt'), intake_id LIMIT 1`,
      )
      .bind(
        ...(scoped
          ? [scope!.intakeId, scope!.ownerId, nowIso, nowIso]
          : [nowIso, nowIso]),
      )
      .first<{ intake_id: string; owner_id: string; payload: string }>();
    if (!row) return [];
    if (dryRun) return [row.intake_id];
    try {
      const record = this.ownedRecord(
        row.owner_id,
        row.intake_id,
        JSON.parse(row.payload) as IntakeRecord,
      );
      const job = record.status.modelJob;
      const versionId = record.status.receipt?.materialVersionId;
      const actor = await readAccountAuthority(
        this.options.repository.db,
        row.owner_id,
      );
      if (!job || !versionId || !actor) {
        if (
          scoped &&
          job?.intent === "recall_questions" &&
          job.state === "queued" &&
          (!versionId || !actor)
        ) {
          try {
            await this.fail(record, new IntakeError("UNAVAILABLE", 503, true));
          } catch (persistError) {
            logIntakeFailure("intake_background", persistError, row.intake_id);
          }
        }
        return [row.intake_id];
      }
      const input = {
        contractVersion: CONTRACT_VERSION,
        operationId: job.operationId,
        materialVersionId: versionId,
      };
      if (job.state === "queued")
        await this.continueQuestionBatches(actor.principal, input);
      else await this.recoverQuestions(actor.principal, input, true);
    } catch (error) {
      logIntakeFailure("intake_background", error, row.intake_id);
      try {
        const current = await this.options.repository.load(row.intake_id);
        const job = current?.status.modelJob;
        const conflict =
          error instanceof IntakeError && error.code === "REVISION_CONFLICT";
        // Unscoped sweeps rotate a skipped queued row via touchedAt. A
        // per-intake wakeup has nowhere else to go: leaving it queued
        // retriggers the 1ms upload-task alarm forever.
        if (
          current &&
          job?.intent === "recall_questions" &&
          (job.state === "running" ||
            (scoped && job.state === "queued" && !conflict))
        )
          await this.fail(current, error);
      } catch (persistError) {
        logIntakeFailure("intake_background", persistError, row.intake_id);
      }
    } finally {
      // Rotate an unmodified row behind other work. The full-payload CAS
      // preserves concurrent progress, receipts and leases; it changes no
      // operation state and never authorizes a model resend.
      try {
        const prior = Date.parse(
          (JSON.parse(row.payload) as IntakeRecord).touchedAt,
        );
        const next = Math.max(
          this.now().getTime(),
          Number.isFinite(prior) ? prior + 1 : 0,
        );
        await this.options.repository.db
          .prepare(
            "UPDATE material_intakes SET payload=json_set(payload,'$.touchedAt',?) WHERE intake_id=? AND owner_id=? AND payload=?",
          )
          .bind(
            new Date(next).toISOString(),
            row.intake_id,
            row.owner_id,
            row.payload,
          )
          .run();
      } catch (error) {
        logIntakeFailure("intake_background", error, row.intake_id);
      }
    }
    return [row.intake_id];
  }
  async continueQuestionBatches(
    principal: TrustedPrincipal,
    raw: z.infer<typeof regenerateQuestionsSchema>,
    runnerToken?: string,
  ): Promise<IntakeStatus> {
    const input = regenerateQuestionsSchema.parse(raw);
    const owner = account(principal, "own:uploads:write");
    const hash = await requestHash(input);
    const op = await this.replay(
      owner,
      routes.regenerate,
      input.operationId,
      hash,
    );
    if (!op?.intakeId || op.state !== "complete")
      throw new IntakeError("NOT_FOUND", 404);
    const record = await this.own(principal, op.intakeId);
    const job = record.status.modelJob,
      state = record.textBatches,
      marker = record.questionRecovery;
    if (
      record.status.state !== "committed" ||
      job?.state !== "queued" ||
      job.intent !== "recall_questions" ||
      job.operationId !== input.operationId ||
      job.revision !== record.status.revision ||
      job.attempt !== record.status.attempt ||
      record.status.receipt?.materialVersionId !== input.materialVersionId ||
      !state ||
      !marker ||
      state.ownerId !== owner ||
      state.intakeId !== op.intakeId ||
      state.parentOperationId !== input.operationId ||
      state.workingRevision !== marker.workingRevision ||
      marker.operationId !== input.operationId ||
      marker.attempt !== job.attempt ||
      state.originalSha256 !== record.original.serverSha256 ||
      !(await verifyTextBatchState(state, record.pages))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const source = await readPrivateOriginalSnapshot(
      this.options.repository.db,
      owner,
      input.materialVersionId,
      {
        ...this.options.repository.options,
        allowQuestionGeneration: true,
        intakeId: op.intakeId,
      },
    );
    if (!source) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    if (
      !(await this.originalVerified(
        source.original.original,
        source.receipt.byteLength,
      ))
    )
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const next = this.next(record);
    next.questionRecovery = { ...marker };
    if (runnerToken) next.questionRecovery.runnerToken = runnerToken;
    else delete next.questionRecovery.runnerToken;
    next.status.modelJob = {
      ...job,
      state: "running",
      revision: next.status.revision,
    };
    next.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    const checks = [
      ...privateOriginalSnapshotChecks(source, this.options.repository.options),
      ...(await this.questionIdentityChecks(
        principal,
        record,
        true,
        runnerToken,
        false,
      )),
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND state='complete' AND receipt IS ? AND intake_id=?) THEN 1 ELSE 0 END",
        bindings: [
          owner,
          routes.regenerate,
          input.operationId,
          hash,
          op.receipt === null ? null : JSON.stringify(op.receipt),
          op.intakeId,
        ],
      },
    ];
    if (
      !(await this.options.repository.change(record, next, undefined, checks))
    )
      return this.regenerateQuestionsStatus(principal, input);
    return this.processTextBatches(
      principal,
      next,
      hash,
      {
        versionId: input.materialVersionId,
        hash,
      },
      undefined,
      false,
      true,
      false,
      runnerToken,
    );
  }
  async recognizeAutomatic(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob;
    if (
      record.status.state !== "awaiting_confirmation" ||
      job?.state !== "queued" ||
      job.revision !== record.status.revision ||
      job.attempt !== record.status.attempt
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return this.draftAttempt(
      context.principal,
      {
        contractVersion: CONTRACT_VERSION,
        operationId: job.operationId,
        intakeId: record.status.intakeId,
        expectedRevision: record.status.revision,
      },
      undefined,
      authority,
    );
  }
  async continueAutomaticVisualBatches(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob,
      state = record.visualBatches;
    if (
      !job ||
      job.state !== "queued" ||
      job.revision !== record.status.revision ||
      job.attempt !== record.status.attempt ||
      !state ||
      state.ownerId !== record.ownerId ||
      state.intakeId !== record.status.intakeId ||
      state.parentOperationId !== job.operationId ||
      state.originalSha256 !== record.original.serverSha256 ||
      state.sourceHash !== (await requestHash(record.pages)) ||
      !(await verifyVisualBatchState(state, record.byteLength))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const op = await this.options.repository.operation(
      record.ownerId,
      routes.draft,
      job.operationId,
    );
    if (
      !op ||
      op.state !== "complete" ||
      op.intakeId !== record.status.intakeId
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const next = this.next(record);
    next.status.modelJob = {
      ...job,
      state: "running",
      revision: next.status.revision,
    };
    next.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    if (
      !(await this.options.repository.change(
        record,
        next,
        undefined,
        context.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return this.processVisualBatches(
      context.principal,
      next,
      op.requestHash,
      authority,
      false,
    );
  }
  async continueAutomaticTextBatches(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob,
      state = record.textBatches;
    if (
      !job ||
      (job.state !== "queued" && !completedTextBatchesNeedDraft(record)) ||
      job.revision !== record.status.revision ||
      job.attempt !== record.status.attempt ||
      !state ||
      state.ownerId !== record.ownerId ||
      state.intakeId !== record.status.intakeId ||
      state.parentOperationId !== job.operationId ||
      state.originalSha256 !== record.original.serverSha256 ||
      !(await verifyTextBatchState(state, record.pages))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const op = await this.options.repository.operation(
      record.ownerId,
      routes.draft,
      job.operationId,
    );
    if (
      !op ||
      op.state !== "complete" ||
      op.intakeId !== record.status.intakeId
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const next = this.next(record);
    next.status.modelJob = {
      ...job,
      state: "running",
      revision: next.status.revision,
    };
    next.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    if (
      !(await this.options.repository.change(
        record,
        next,
        undefined,
        context.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return this.processTextBatches(
      context.principal,
      next,
      op.requestHash,
      undefined,
      authority,
      false,
      false,
      false,
    );
  }

  async recoverAutomaticBatches(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob;
    if (record.textBatches && record.visualBatches)
      throw new IntakeError("REVISION_CONFLICT", 409);
    const state = record.textBatches ?? record.visualBatches;
    const visual = Boolean(record.visualBatches);
    const expired =
      job?.state === "running" &&
      !!record.workDeadline &&
      Date.parse(record.workDeadline) <= this.now().getTime();
    if (
      !job ||
      !state ||
      !(job.state === "unknown" || expired) ||
      state.ownerId !== record.ownerId ||
      state.intakeId !== record.status.intakeId ||
      state.parentOperationId !== job.operationId ||
      state.originalSha256 !== record.original.serverSha256 ||
      !(visual
        ? await verifyVisualBatchState(record.visualBatches!, record.byteLength)
        : await verifyTextBatchState(record.textBatches!, record.pages)) ||
      (visual &&
        record.visualBatches!.sourceHash !== (await requestHash(record.pages)))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const op = await this.options.repository.operation(
      record.ownerId,
      routes.draft,
      job.operationId,
    );
    if (!op || op.intakeId !== record.status.intakeId)
      throw new IntakeError("UNAVAILABLE", 503);
    const next = this.next(record);
    next.status.failure = null;
    next.status.modelJob = {
      ...job,
      state: "running",
      revision: next.status.revision,
    };
    next.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    if (
      !(await this.options.repository.change(
        record,
        next,
        undefined,
        context.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    if (visual)
      return this.processVisualBatches(
        context.principal,
        next,
        op.requestHash,
        authority,
        true,
      );
    return this.processTextBatches(
      context.principal,
      next,
      op.requestHash,
      undefined,
      authority,
      false,
      false,
      true,
    );
  }
  async recoverAutomaticSingleFailure(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob;
    const expired =
      job?.state === "running" &&
      !!record.workDeadline &&
      Date.parse(record.workDeadline) <= this.now().getTime();
    if (
      !job ||
      (job.state !== "unknown" && !expired) ||
      record.textBatches ||
      record.visualBatches ||
      record.status.state !== "awaiting_confirmation" ||
      job.revision !== record.status.revision ||
      job.attempt !== record.status.attempt ||
      !hasReviewedIntakeRecovery(this.options.provider)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    validatedStatus(record.status, record.ownerId, record.status.intakeId);
    this.validateOriginalLink(record);
    const op = await this.options.repository.operation(
      record.ownerId,
      routes.draft,
      job.operationId,
    );
    if (!op || op.intakeId !== record.status.intakeId)
      throw new IntakeError("UNAVAILABLE", 503);
    const execution = await this.options.repository.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(`stage2-budget:execution.${record.ownerId}.${job.operationId}`)
      .first<{ payload: string }>();
    if (execution && JSON.parse(execution.payload).state === "complete")
      return this.recoverAutomaticSingleSuccess(
        authority,
        record,
        op.requestHash,
      );
    const recovered = await recoverReviewedSettledScan(
      this.options.provider,
      {
        ownerId: record.ownerId,
        intakeId: record.status.intakeId,
        operationId: job.operationId,
      },
      context.principal,
    );
    const next = this.next(record);
    next.workDeadline = null;
    next.status.failure = { code: recovered.code, retryable: false };
    next.status.modelJob = {
      ...job,
      state: "failed",
      revision: next.status.revision,
    };
    const result = this.op(
      record.ownerId,
      routes.draft,
      job.operationId,
      op.requestHash,
      next.status,
    );
    if (
      !(await this.options.repository.change(
        record,
        next,
        result,
        context.checks,
        recovered.transition,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return clone(next.status);
  }
  private async recoverAutomaticSingleSuccess(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
    operationHash: string,
  ): Promise<IntakeStatus> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const job = record.status.modelJob!;
    const running = this.next(record);
    running.status.failure = null;
    running.status.modelJob = {
      ...job,
      state: "running",
      revision: running.status.revision,
    };
    running.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    if (
      !(await this.options.repository.change(
        record,
        running,
        undefined,
        context.checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    await authorizeAutomaticIntake(
      this.options.repository,
      running,
      this.now(),
    );
    const candidates = intakeCourseCandidates(
      await this.options.repository.courses(running.ownerId),
      automaticIntent(running)?.courseId,
    );
    const controller = new AbortController();
    const input = {
      intakeId: running.status.intakeId,
      extractedPages: running.pages,
      document: running.status.document,
      courses: candidates.courses,
      signal: controller.signal,
      operationId: job.operationId,
      generateExercises: running.autoProcess?.generateExercises ?? true,
    };
    let rawDraft: unknown;
    try {
      rawDraft = await this.withTimeout(
        recoverReviewedIntakeCapture(this.options.provider, input),
        controller,
      );
    } finally {
      controller.abort();
    }
    const next = this.next(running);
    const visual =
      rawDraft &&
      typeof rawDraft === "object" &&
      Object.hasOwn(rawDraft, "visualPages")
        ? await validateVisualDraft(rawDraft, input)
        : null;
    if (visual)
      next.pages = running.pages.map((page, index) =>
        page.text.trim() ? page : (visual.visualPages[index] ?? page),
      );
    let value = await this.options.validator.validate(
      visual?.draft ?? rawDraft,
      visual ? { ...input, extractedPages: next.pages } : input,
    );
    for (const warning of running.sourceWarnings ?? [])
      value = {
        ...value,
        warnings: withOptionalRecallWarning(value.warnings, warning),
      };
    if (candidates.truncated)
      value = {
        ...value,
        warnings: withOptionalRecallWarning(
          value.warnings,
          "课程候选过多或别名过多，未全部提供给识别；请人工核对所选课程。",
        ),
      };
    next.draft = { revision: crypto.randomUUID(), value };
    next.draftCompletion = {
      draftRevision: next.draft.revision,
      operationId: job.operationId,
      route: routes.draft,
      attempt: running.status.attempt,
    };
    next.status.draft = clone(next.draft);
    next.status.modelJob = {
      ...running.status.modelJob!,
      state: "complete",
      revision: next.status.revision,
    };
    next.workDeadline = null;
    const op = this.op(
      running.ownerId,
      routes.draft,
      job.operationId,
      operationHash,
      next.status,
    );
    const fresh = await authorizeAutomaticIntake(
      this.options.repository,
      running,
      this.now(),
    );
    if (
      !(await this.options.repository.change(
        running,
        next,
        op,
        automaticAuthorityContext(fresh, this.options.repository, running)
          .checks,
      ))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    return clone(next.status);
  }
  private async processVisualBatches(
    principal: TrustedPrincipal,
    initial: IntakeRecord,
    operationHash: string,
    automatic: AutomaticIntakeAuthority,
    captureFirst = false,
  ): Promise<IntakeStatus> {
    let current = initial;
    const owner = account(principal, "own:uploads:write");
    const operationId = initial.status.modelJob!.operationId;
    const controller = new AbortController();
    const catalog = await this.options.repository.courses(owner);
    const candidates = intakeCourseCandidates(
      catalog,
      automaticIntent(initial)?.courseId,
    );
    this.controllers.set(initial.status.intakeId, controller);
    const checks = async () =>
      automaticAuthorityContext(
        await authorizeAutomaticIntake(
          this.options.repository,
          current,
          this.now(),
        ),
        this.options.repository,
        current,
      ).checks;
    const inputFor = (index: number, child: string) => {
      const images = current.visualBatches!.batches[index].images;
      return {
        intakeId: current.status.intakeId,
        extractedPages: images.map((image) => current.pages[image.page - 1]),
        document: current.status.document,
        courses: candidates.courses,
        signal: controller.signal,
        operationId: child,
        generateExercises: current.autoProcess?.generateExercises ?? true,
        visualBatch: {
          parentOperationId: operationId,
          index,
          ...(current.visualBatches!.ocrPagesPerBatch
            ? { ocrPagesPerBatch: 4 as const }
            : {}),
        },
      };
    };
    // A compact scan can take a second serial step without re-entering
    // the dispatcher. Never chain recovery, and never hold the scan slot
    // across steps. Each child checks the live lease and claims its own slot.
    let canContinue =
      !captureFirst && initial.visualBatches?.ocrPagesPerBatch === 4;
    try {
      while (
        current.visualBatches!.batches.some(
          (batch) => batch.state !== "complete",
        )
      ) {
        const index = current.visualBatches!.batches.findIndex(
          (batch) => batch.state !== "complete",
        );
        const previous = current.visualBatches!;
        const capturedOnly =
          previous.batches[index].state === "unknown" ||
          (captureFirst && previous.batches[index].state === "pending");
        if (!capturedOnly && !(await this.automaticSendWindow(current))) {
          const next = this.next(current);
          next.status.failure = null;
          next.status.modelJob = {
            ...current.status.modelJob!,
            state: "queued",
            revision: next.status.revision,
          };
          next.workDeadline = null;
          this.parkAutomaticLease(next);
          const op = this.op(
            owner,
            routes.draft,
            operationId,
            operationHash,
            next.status,
          );
          if (
            !(await this.options.repository.change(
              current,
              next,
              op,
              await checks(),
            ))
          )
            throw new IntakeError("REVISION_CONFLICT", 409);
          return clone(next.status);
        }
        const batch = await resolveVisualBatch(
          previous,
          current.byteLength,
          index,
          capturedOnly,
        );
        const context = inputFor(index, batch.operationId);
        let result: unknown;
        try {
          result = await this.withTimeout(
            capturedOnly
              ? recoverReviewedIntakeCapture(this.options.provider, context)
              : this.options.provider.classify(context),
            controller,
          );
        } catch (error) {
          if (
            error instanceof IntakeError &&
            error.code === "UNSAFE_OUTPUT" &&
            !error.retryable
          )
            throw error;
          if (
            !capturedOnly &&
            error instanceof ModelNotSentError &&
            error.failureReason === "model_slots_busy"
          )
            return await this.queueForScanCapacity(current, operationHash);
          if (previous.batches[index].state === "pending") {
            const next = this.next(current);
            next.visualBatches = await advanceVisualBatch(
              previous,
              current.byteLength,
              index,
              {
                kind:
                  !capturedOnly && error instanceof ModelNotSentError
                    ? "not_sent"
                    : "unknown",
              },
            );
            next.status.modelJob = {
              ...current.status.modelJob!,
              revision: next.status.revision,
            };
            if (
              !(await this.options.repository.change(
                current,
                next,
                undefined,
                await checks(),
              ))
            )
              throw new IntakeError("REVISION_CONFLICT", 409);
            current = next;
          }
          throw error;
        }
        await validateVisualDraft(result, context);
        const next = this.next(current);
        next.visualBatches = await advanceVisualBatch(
          previous,
          current.byteLength,
          index,
          { kind: "complete", outputHash: await requestHash(result) },
        );
        const more = next.visualBatches.batches.some(
          (item) => item.state !== "complete",
        );
        const continueHere =
          more &&
          canContinue &&
          !capturedOnly &&
          next.visualBatches.batches[index + 1]?.state === "pending";
        const queue = more && !continueHere;
        next.status.modelJob = {
          ...current.status.modelJob!,
          state: queue ? "queued" : "running",
          revision: next.status.revision,
        };
        next.workDeadline = queue
          ? null
          : new Date(this.now().getTime() + this.timeoutMs).toISOString();
        const checkpointOp = queue
          ? this.op(
              owner,
              routes.draft,
              operationId,
              operationHash,
              next.status,
            )
          : undefined;
        if (
          !(await this.options.repository.change(
            current,
            next,
            checkpointOp,
            await checks(),
          ))
        )
          throw new IntakeError("REVISION_CONFLICT", 409);
        current = next;
        if (queue) return clone(next.status);
        canContinue = false;
        captureFirst = false;
      }
      const pages = current.pages.map((page) => ({ ...page }));
      const drafts = [];
      const completed = await completedVisualBatches(
        current.visualBatches!,
        current.byteLength,
      );
      // This path can only read already completed captures. Keep the
      // provider send loop above serial. Drain each bounded group, then
      // consume in document order even when reads finish out of order.
      const restore = async (
        batch: (typeof completed)[number],
        index: number,
      ) => {
        const context = inputFor(index, batch.operationId);
        const captured = await this.withTimeout(
          recoverReviewedIntakeCapture(this.options.provider, context),
          controller,
        );
        if ((await requestHash(captured)) !== batch.outputHash)
          throw new IntakeError("UNAVAILABLE", 503);
        const checked = await validateVisualDraft(captured, context);
        return { context, checked };
      };
      const groupSize = 3;
      for (let start = 0; start < completed.length; start += groupSize) {
        const restored = await Promise.allSettled(
          completed
            .slice(start, start + groupSize)
            .map((batch, offset) => restore(batch, start + offset)),
        );
        for (const result of restored) {
          if (result.status === "rejected") throw result.reason;
          const { context, checked } = result.value;
          if (
            context.extractedPages.some((page) => page.text.trim()) ||
            checked.visualPages.some((page) => page.text.trim())
          )
            drafts.push(checked.draft);
          for (const recognized of checked.visualPages) {
            const position = recognized.page - 1;
            if (!pages[position] || pages[position].page !== recognized.page)
              throw new IntakeError("UNAVAILABLE", 503);
            if (!pages[position].text.trim()) pages[position] = recognized;
          }
        }
      }
      if (
        pages.reduce((sum, page) => sum + page.text.length, 0) >
        INTAKE_AI_LIMITS.parsedCharacters
      )
        throw new IntakeError("INVALID_INPUT", 413, false, "parsed_characters");
      let value = pages.some((page) => page.text.trim())
        ? mergeValidatedBatchDrafts(drafts)
        : emptyVisualDraft();
      for (const warning of current.sourceWarnings ?? [])
        value = {
          ...value,
          warnings: withOptionalRecallWarning(value.warnings, warning),
        };
      if (candidates.truncated)
        value = {
          ...value,
          warnings: withOptionalRecallWarning(
            value.warnings,
            "课程候选过多或别名过多，未全部提供给识别；请人工核对所选课程。",
          ),
        };
      value = await this.options.validator.validate(value, {
        intakeId: current.status.intakeId,
        extractedPages: pages,
        document: current.status.document,
        courses: candidates.courses,
        generateExercises: current.autoProcess?.generateExercises ?? true,
      });
      const next = this.next(current);
      next.pages = pages;
      next.draft = { revision: crypto.randomUUID(), value };
      next.draftCompletion = {
        draftRevision: next.draft.revision,
        operationId,
        route: routes.draft,
        attempt: current.status.attempt,
      };
      next.status.draft = clone(next.draft);
      next.status.failure = null;
      next.status.modelJob = {
        ...current.status.modelJob!,
        state: "complete",
        revision: next.status.revision,
      };
      next.workDeadline = null;
      const op = this.op(
        owner,
        routes.draft,
        operationId,
        operationHash,
        next.status,
      );
      if (
        !(await this.options.repository.change(
          current,
          next,
          op,
          await checks(),
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return clone(next.status);
    } catch (error) {
      const next = this.next(current);
      const safe =
        error instanceof IntakeError
          ? error
          : new IntakeError("UNAVAILABLE", 503, true);
      next.status.failure = { code: safe.code, retryable: safe.retryable };
      if (
        current.visualBatches?.batches.some(
          (batch) => batch.state === "not_sent",
        )
      )
        next.failureDiagnostic = {
          revision: next.status.revision,
          reason: "model_not_sent",
        };
      next.status.modelJob = {
        ...current.status.modelJob!,
        state: current.visualBatches?.batches.some(
          (batch) => batch.state === "unknown",
        )
          ? "unknown"
          : "failed",
        revision: next.status.revision,
      };
      next.workDeadline = null;
      const op = this.op(
        owner,
        routes.draft,
        operationId,
        operationHash,
        next.status,
      );
      if (
        !(await this.options.repository.change(
          current,
          next,
          op,
          await checks(),
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return clone(next.status);
    } finally {
      controller.abort();
      if (this.controllers.get(initial.status.intakeId) === controller)
        this.controllers.delete(initial.status.intakeId);
    }
  }
  private async processTextBatches(
    principal: TrustedPrincipal,
    initial: IntakeRecord,
    operationHash: string,
    regenerate?: { versionId: string; hash: string },
    automatic?: AutomaticIntakeAuthority,
    recoveryOnly = false,
    background = false,
    captureFirst = false,
    runnerToken?: string,
  ): Promise<IntakeStatus> {
    let current = initial;
    const owner = account(principal, "own:uploads:write");
    const operationId = initial.status.modelJob!.operationId;
    const controller = new AbortController();
    const catalog = regenerate
      ? []
      : await this.options.repository.courses(owner);
    const candidates = intakeCourseCandidates(
      catalog,
      automaticIntent(current)?.courseId,
    );
    this.controllers.set(initial.status.intakeId, controller);
    const inputFor = (
      index: number,
      operation: string,
      pages: IntakeRecord["pages"],
    ) => ({
      intakeId: current.status.intakeId,
      extractedPages: pages,
      document: current.status.document,
      courses: candidates.courses,
      signal: controller.signal,
      operationId: operation,
      generateExercises: regenerate
        ? true
        : (current.autoProcess?.generateExercises ?? true),
      ...(regenerate ? { generationIntent: "recall_questions" as const } : {}),
      textBatch: { parentOperationId: operationId, index },
    });
    const checks = async () => {
      if (regenerate) {
        const source = await readPrivateOriginalSnapshot(
          this.options.repository.db,
          owner,
          regenerate.versionId,
          {
            ...this.options.repository.options,
            allowQuestionGeneration: true,
            intakeId: current.status.intakeId,
          },
        );
        if (!source) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
        return [
          ...privateOriginalSnapshotChecks(
            source,
            this.options.repository.options,
          ),
          ...(await this.questionIdentityChecks(
            principal,
            current,
            background,
            runnerToken,
          )),
        ];
      }
      if (!automatic)
        return (
          (await this.options.confirmationIdentityChecks?.(principal)) ?? []
        );
      const authority = await authorizeAutomaticIntake(
        this.options.repository,
        current,
        this.now(),
      );
      return automaticAuthorityContext(
        authority,
        this.options.repository,
        current,
      ).checks;
    };
    try {
      let deferredForLease = false;
      while (
        current.textBatches!.batches.some((batch) => batch.state !== "complete")
      ) {
        const incomplete = current.textBatches!.batches.find(
          (batch) => batch.state !== "complete",
        );
        const step = await runTextBatchStep({
          state: current.textBatches!,
          pages: current.pages,
          captureOnly:
            recoveryOnly || (captureFirst && incomplete?.state === "pending"),
          ...(automatic
            ? { beforeSend: () => this.automaticSendWindow(current) }
            : {}),
          run: ({ index, operationId: child, pages, capturedOnly }) => {
            const context = inputFor(index, child, pages);
            const send = async () => {
              if (!capturedOnly && !recoveryOnly) {
                const proof = await this.textChildProof(owner, child);
                // A proved zero-send stays fenced. Reported-unknown money is
                // capture-only. Neither path may open a new provider send.
                if (proof === "not_sent") throw new ModelNotSentError();
                if (proof === "reported_unknown")
                  return recoverReviewedIntakeCapture(
                    this.options.provider,
                    context,
                  );
              }
              return capturedOnly || recoveryOnly
                ? recoverReviewedIntakeCapture(this.options.provider, context)
                : this.options.provider.classify(context);
            };
            return this.withTimeout(send(), controller);
          },
          checkpoint: async (previous, state) => {
            if (
              (await requestHash(current.textBatches)) !==
              (await requestHash(previous))
            )
              return false;
            const next = this.next(current);
            next.textBatches = state;
            next.status.modelJob = {
              ...current.status.modelJob!,
              revision: next.status.revision,
            };
            next.workDeadline = new Date(
              this.now().getTime() + this.timeoutMs,
            ).toISOString();
            if (
              !(await this.options.repository.change(
                current,
                next,
                undefined,
                await checks(),
              ))
            )
              return false;
            current = next;
            return true;
          },
        });
        if (step.deferred) {
          deferredForLease = true;
          break;
        }
        captureFirst = false;
        if (recoveryOnly) break;
      }
      if (
        current.textBatches!.batches.some((batch) => batch.state !== "complete")
      ) {
        if (!deferredForLease && (!recoveryOnly || !regenerate))
          throw new IntakeError("UNAVAILABLE", 503);
        const next = this.next(current);
        next.status.failure = null;
        next.status.modelJob = {
          ...current.status.modelJob!,
          state: "queued",
          revision: next.status.revision,
        };
        next.workDeadline = null;
        if (deferredForLease) this.parkAutomaticLease(next);
        if (next.questionRecovery) delete next.questionRecovery.runnerToken;
        const op = this.op(
          owner,
          regenerate ? routes.regenerate : routes.draft,
          operationId,
          operationHash,
          next.status,
        );
        if (
          !(await this.options.repository.change(
            current,
            next,
            op,
            await checks(),
          ))
        )
          throw new IntakeError("REVISION_CONFLICT", 409);
        return clone(next.status);
      }
      const drafts = [];
      const questionBatches = [];
      let limitedQuestions = false;
      for (
        let index = 0;
        index < current.textBatches!.batches.length;
        index++
      ) {
        const batch = await resolveTextBatch(
          current.textBatches!,
          current.pages,
          index,
          true,
        );
        const context = inputFor(index, batch.operationId, batch.pages);
        const result = await this.withTimeout(
          recoverReviewedIntakeCapture(this.options.provider, context),
          controller,
        );
        if (
          (await requestHash(result)) !==
          current.textBatches!.batches[index].outputHash
        )
          throw new IntakeError("UNAVAILABLE", 503);
        if (regenerate) {
          limitedQuestions ||= isLimitedRecallOutput(result);
          const rejected = trustedRecallDiscardedCount(result);
          if (rejected === undefined) throw new IntakeError("UNAVAILABLE", 503);
          const checked = await validateRecallQuestionsDraft(result, context);
          if (checked.discardedQuestionCount !== undefined)
            throw new IntakeError("UNAVAILABLE", 503);
          questionBatches.push({
            questions: checked.recallQuestions,
            rejected,
          });
        } else
          drafts.push(await this.options.validator.validate(result, context));
      }
      const combinedQuestions = regenerate
        ? mergeValidatedBatchQuestions(questionBatches)
        : null;
      let value = regenerate
        ? current.draft
          ? {
              ...current.draft.value,
              recallQuestions: combinedQuestions!.questions,
              warnings: combinedQuestions!.notice
                ? withOptionalRecallWarning(
                    current.draft.value.warnings,
                    combinedQuestions!.notice,
                  )
                : current.draft.value.warnings,
            }
          : null
        : mergeValidatedBatchDrafts(drafts);
      if (value && limitedQuestions)
        value = {
          ...value,
          warnings: withOptionalRecallWarning(
            value.warnings,
            MODEL_LENGTH_WARNING,
          ),
        };
      if (value && !regenerate)
        for (const warning of current.sourceWarnings ?? [])
          value = {
            ...value,
            warnings: withOptionalRecallWarning(value.warnings, warning),
          };
      if (value && candidates.truncated)
        value = {
          ...value,
          warnings: withOptionalRecallWarning(
            value.warnings,
            "课程候选过多或别名过多，未全部提供给识别；请人工核对所选课程。",
          ),
        };
      const next = this.next(current);
      if (value) {
        next.draft = { revision: crypto.randomUUID(), value };
        next.draftCompletion = {
          draftRevision: next.draft.revision,
          operationId,
          route: regenerate ? routes.regenerate : routes.draft,
          attempt: current.status.attempt,
        };
        next.status.draft = clone(next.draft);
      } else if (combinedQuestions) {
        next.status.generatedQuestions = {
          operationId,
          questions: combinedQuestions.questions,
          ...(combinedQuestions.notice || limitedQuestions
            ? {
                batchNotice: [
                  combinedQuestions.notice,
                  limitedQuestions ? MODEL_LENGTH_WARNING : undefined,
                ]
                  .filter(Boolean)
                  .join(" "),
              }
            : {}),
        };
      }
      next.status.failure = null;
      next.status.modelJob = {
        ...current.status.modelJob!,
        state: "complete",
        revision: next.status.revision,
      };
      next.workDeadline = null;
      if (regenerate) delete next.questionRecovery;
      const op = this.op(
        owner,
        regenerate ? routes.regenerate : routes.draft,
        operationId,
        operationHash,
        next.status,
      );
      if (
        !(await this.options.repository.change(
          current,
          next,
          op,
          await checks(),
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return clone(next.status);
    } catch (error) {
      if (
        automatic &&
        error instanceof ModelNotSentError &&
        error.failureReason === "model_slots_busy"
      )
        return this.queueForScanCapacity(current, operationHash);
      const next = this.next(current);
      const safe =
        error instanceof IntakeError
          ? error
          : new IntakeError("UNAVAILABLE", 503, true);
      next.status.failure = { code: safe.code, retryable: safe.retryable };
      if (
        regenerate &&
        error instanceof ModelNotSentError &&
        !current.textBatches?.batches.some(
          (batch) => batch.state === "complete",
        )
      )
        next.failureDiagnostic = {
          revision: next.status.revision,
          reason: "model_not_sent",
        };
      next.status.modelJob = {
        ...current.status.modelJob!,
        state: current.textBatches?.batches.some(
          (batch) => batch.state === "unknown",
        )
          ? "unknown"
          : "failed",
        revision: next.status.revision,
      };
      next.workDeadline = null;
      const op = this.op(
        owner,
        regenerate ? routes.regenerate : routes.draft,
        operationId,
        operationHash,
        next.status,
      );
      if (
        !(await this.options.repository.change(
          current,
          next,
          op,
          await checks(),
        ))
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      return clone(next.status);
    } finally {
      controller.abort();
      if (this.controllers.get(initial.status.intakeId) === controller)
        this.controllers.delete(initial.status.intakeId);
    }
  }
  private async draftAttempt(
    principal: TrustedPrincipal,
    raw: Operation & { intakeId: string },
    regenerate?: { versionId: string; hash: string },
    automatic?: AutomaticIntakeAuthority,
  ): Promise<IntakeStatus> {
    const route = regenerate ? routes.regenerate : routes.draft;
    const owner = account(principal, "own:uploads:write"),
      input = this.parseOperation(raw),
      hash = regenerate?.hash ?? (await requestHash(input));
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
      true,
    );
    if (replay) return replay;
    const previous = automatic
      ? await this.options.repository.load(input.intakeId)
      : await this.own(principal, input.intakeId);
    if (!previous) throw new IntakeError("NOT_FOUND", 404);
    if (automatic) {
      validatedStatus(previous.status, owner, input.intakeId);
      this.validateOriginalLink(previous);
    }
    if (!regenerate && previous.autoProcess?.extractText)
      throw new IntakeError("FORBIDDEN", 403);
    // Neither visual continuation nor large-PDF collection may draft or
    // archive while screenshots are still missing.
    if (!regenerate && incompleteVisualCollection(previous))
      throw new IntakeError("UNAVAILABLE", 503, true);
    // A failed visual plan can already contain paid, completed children. A new
    // parent would lose their accounting and repeat work; it needs an explicit
    // same-plan recovery path instead.
    if (
      !regenerate &&
      previous.visualBatches &&
      previous.status.modelJob?.state === "failed"
    )
      throw new IntakeError("UNAVAILABLE", 503, false);
    const automaticContext = automatic
      ? automaticAuthorityContext(automatic, this.options.repository, previous)
      : null;
    if (!regenerate) this.unexpired(previous);
    let rejectedAttemptCheck: Statement | undefined;
    // A queued job has no lease yet; never replace it with a second request.
    if (
      regenerate &&
      previous.status.modelJob?.intent === "recall_questions" &&
      previous.status.modelJob.state === "queued"
    )
      return clone(previous.status);
    // A failed later batch may follow completed, paid children. Starting a
    // fresh parent would throw away the plan and repeat those children.
    if (
      regenerate &&
      previous.status.modelJob?.state === "failed" &&
      previous.textBatches?.batches.some((batch) => batch.state === "complete")
    )
      return clone(previous.status);
    if (regenerate && previous.status.modelJob?.state === "unknown") {
      // Only a complete, single-call operation with a recorded provider 403
      // and no capture may be superseded. Keep its receipt and unknown charge.
      if (previous.visualBatches || previous.workDeadline)
        return clone(previous.status);
      const child = previous.textBatches
        ? await this.rejectedQuestionChild(previous, true)
        : undefined;
      if (previous.textBatches && !child) return clone(previous.status);
      const check = this.rejectedQuestionAttemptCheck(
        owner,
        input.intakeId,
        previous.status.modelJob.operationId,
        previous.status.revision,
        previous.status.attempt,
        child ?? previous.status.modelJob.operationId,
      );
      const proof = await this.options.repository.db
        .prepare(check.sql)
        .bind(...check.bindings)
        .first<Record<string, number>>();
      if (!proof || Object.values(proof)[0] !== 1)
        return clone(previous.status);
      rejectedAttemptCheck = check;
    }
    if (
      regenerate &&
      previous.workDeadline &&
      Date.parse(previous.workDeadline) <= this.now().getTime()
    ) {
      await this.fail(previous, new IntakeError("UNAVAILABLE", 503, true));
      return clone((await this.own(principal, input.intakeId)).status);
    }
    if (
      regenerate &&
      (previous.draft?.value.recallQuestions?.length ||
        previous.status.generatedQuestions?.questions.length)
    )
      return clone(previous.status);
    const source = regenerate
      ? await readPrivateOriginalSnapshot(
          this.options.repository.db,
          owner,
          regenerate.versionId,
          {
            ...this.options.repository.options,
            allowQuestionGeneration: true,
            intakeId: input.intakeId,
          },
        )
      : null;
    if (regenerate) {
      if (!source || source.row.intakeId !== input.intakeId)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      // A missing file stays a permission-style refusal. Only an owned original
      // that is present but has no extractable text asks for a later OCR pass.
      if (
        !(await this.originalVerified(
          source.original.original,
          source.receipt.byteLength,
        ))
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      if (!source.pages.some((page) => page.text.trim()))
        throw new IntakeError("NO_PAGE_TEXT", 409);
    }
    const sourceChecks = source
      ? [
          ...privateOriginalSnapshotChecks(
            source,
            this.options.repository.options,
          ),
          ...((await this.options.confirmationIdentityChecks?.(principal)) ??
            []),
        ]
      : (automaticContext?.checks ?? []);
    if (
      previous.workDeadline ||
      (previous.status.modelJob?.state === "unknown" &&
        !rejectedAttemptCheck) ||
      previous.status.revision !== input.expectedRevision ||
      previous.status.state !==
        (regenerate ? "committed" : "awaiting_confirmation") ||
      !previous.parsedRevision ||
      !previous.status.receipt
    )
      return this.replayConflict(principal, owner, route, input, hash, true);
    if (
      this.options.requestDrivenIntake &&
      !regenerate &&
      (previous.status.modelJob?.state === "running" ||
        (previous.status.modelJob?.state === "queued" &&
          (previous.status.modelJob.operationId !== input.operationId ||
            previous.status.modelJob.revision !== previous.status.revision ||
            previous.status.modelJob.attempt !== previous.status.attempt)))
    )
      return this.replayConflict(principal, owner, route, input, hash, true);
    const working = this.next(previous);
    delete working.textBatches;
    if (
      !regenerate &&
      working.visualPreparation?.state === "unneeded" &&
      working.status.document?.visualPageCount !== undefined
    )
      working.status.document = documentWithoutVisualPageCount(
        working.status.document,
      );
    const queueQuestion = Boolean(
      regenerate &&
      this.options.requestDrivenIntake &&
      hasReviewedIntakeRecovery(this.options.provider) &&
      working.status.document?.sourceUnit !== "image" &&
      working.status.document?.visualPageCount === undefined,
    );
    if (
      queueQuestion &&
      (principal.kind !== "account" || !principal.grantRevision)
    )
      throw new IntakeError("UNAVAILABLE", 503, false);
    working.status.attempt += 1;
    working.workDeadline = new Date(
      this.now().getTime() + this.timeoutMs,
    ).toISOString();
    working.status.failure = null;
    working.status.modelJob = {
      operationId: input.operationId,
      state: queueQuestion ? "queued" : "running",
      revision: working.status.revision,
      attempt: working.status.attempt,
      ...(regenerate ? { intent: "recall_questions" as const } : {}),
    };
    if (regenerate)
      working.questionRecovery = {
        operationId: input.operationId,
        workingRevision: working.status.revision,
        attempt: working.status.attempt,
        ...(principal.kind === "account"
          ? { authorizationRevision: principal.grantRevision }
          : {}),
      };
    if (!regenerate && working.visualPreparation?.state === "ready") {
      const preparation = working.visualPreparation;
      if (
        !automatic ||
        !hasReviewedIntakeRecovery(this.options.provider) ||
        !working.images ||
        working.images.length !== 8 ||
        working.status.document?.mediaType !== "application/pdf" ||
        working.pages.length !== working.status.document.unitCount ||
        preparation.images.length + working.images.length !==
          working.pages.length
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      const images = [
        ...working.images.map((image, index) => ({
          page: index + 1,
          ...image,
        })),
        ...preparation.images.map(
          ({ page, sha256, byteLength, mediaType }) => ({
            page,
            sha256,
            byteLength,
            mediaType,
          }),
        ),
      ];
      working.visualBatches = await createVisualBatchState({
        ownerId: owner,
        intakeId: input.intakeId,
        parentOperationId: input.operationId,
        workingRevision: working.status.revision,
        originalSha256: working.original.serverSha256,
        originalByteLength: working.byteLength,
        sourceHash: await requestHash(working.pages),
        images,
      });
    }
    if (!regenerate && working.largePdfPreparation?.state === "ready") {
      if (
        !automatic ||
        !hasReviewedIntakeRecovery(this.options.provider) ||
        working.visualBatches ||
        working.status.document?.mediaType !== "application/pdf" ||
        working.pages.length !== working.status.document.unitCount
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      working.visualBatches = await planPreparedLargePdf(
        working,
        input.operationId,
        working.status.revision,
      );
    }
    if (
      hasReviewedIntakeRecovery(this.options.provider) &&
      working.status.document?.sourceUnit !== "image" &&
      working.status.document?.visualPageCount === undefined &&
      (queueQuestion ||
        working.pages.reduce((sum, page) => sum + page.text.length, 0) > 10_000)
    ) {
      const catalog = regenerate
        ? []
        : await this.options.repository.courses(owner);
      const candidates = intakeCourseCandidates(
        catalog,
        automaticIntent(working)?.courseId,
      );
      const batches = await planReviewedIntakeTextBatches(
        this.options.provider,
        {
          intakeId: input.intakeId,
          extractedPages: working.pages,
          document: working.status.document,
          courses: candidates.courses,
          operationId: input.operationId,
          generateExercises: regenerate
            ? true
            : (working.autoProcess?.generateExercises ?? true),
          ...(regenerate
            ? { generationIntent: "recall_questions" as const }
            : {}),
        },
        principal,
        working.original.serverSha256,
      );
      if (queueQuestion || batches.length > 1)
        working.textBatches = await createTextBatchState({
          ownerId: owner,
          intakeId: input.intakeId,
          parentOperationId: input.operationId,
          workingRevision: working.status.revision,
          originalSha256: working.original.serverSha256,
          pages: working.pages,
          batches,
        });
    }
    if (queueQuestion) {
      if (!working.textBatches)
        throw new IntakeError("UNAVAILABLE", 503, false);
      working.workDeadline = null;
    }
    if (
      !(await this.options.repository.change(
        previous,
        working,
        {
          ...this.op(
            owner,
            route,
            input.operationId,
            hash,
            queueQuestion ? working.status : null,
            queueQuestion ? "complete" : "pending",
          ),
          intakeId: input.intakeId,
        },
        rejectedAttemptCheck
          ? [...sourceChecks, rejectedAttemptCheck]
          : sourceChecks,
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash, true);
    if (queueQuestion) return clone(working.status);
    if (working.visualBatches)
      return this.processVisualBatches(principal, working, hash, automatic!);
    if (working.textBatches)
      return this.processTextBatches(
        principal,
        working,
        hash,
        regenerate,
        automatic,
      );
    let workingSource: Awaited<ReturnType<typeof readPrivateOriginalSnapshot>> =
      null;
    let providerStarted = false;
    const next = this.next(working);
    const controller = new AbortController();
    this.controllers.set(input.intakeId, controller);
    try {
      workingSource = regenerate
        ? await readPrivateOriginalSnapshot(
            this.options.repository.db,
            owner,
            regenerate.versionId,
            {
              ...this.options.repository.options,
              allowQuestionGeneration: true,
              intakeId: input.intakeId,
            },
          )
        : null;
      if (regenerate && !workingSource)
        throw new IntakeError("SOURCE_UNAVAILABLE", 403);
      if (
        !regenerate &&
        working.status.document?.sourceUnit === "slide" &&
        !working.pages.some((page) => page.text.trim()) &&
        !working.images?.length
      )
        // The original is retained for manual confirmation, but no text or
        // bound visual input exists to send to the model.
        throw new IntakeError("UNAVAILABLE", 503, false);
      if (
        !["deepseek", "openai"].includes(this.options.provider.provider) ||
        this.options.provider.mode === "disabled"
      )
        throw new IntakeError("MODEL_DISABLED", 503);
      const catalog = regenerate
        ? []
        : await this.options.repository.courses(owner);
      const candidates = intakeCourseCandidates(
        catalog,
        automaticIntent(working)?.courseId,
      );
      const context = {
        intakeId: input.intakeId,
        extractedPages: working.pages,
        document: working.status.document,
        // Question generation cannot reclassify the confirmed source.
        courses: candidates.courses,
        signal: controller.signal,
        operationId: input.operationId,
        generateExercises: regenerate
          ? true
          : (working.autoProcess?.generateExercises ?? true),
        ...(regenerate
          ? { generationIntent: "recall_questions" as const }
          : {}),
      };
      providerStarted = true;
      let rawDraft: unknown;
      try {
        rawDraft = await this.withTimeout(
          this.options.provider.classify(context),
          controller,
        );
      } catch (error) {
        if (
          !regenerate ||
          !(error instanceof IntakeError) ||
          error.code !== "UNAVAILABLE" ||
          controller.signal.aborted ||
          !hasReviewedIntakeRecovery(this.options.provider)
        )
          throw error;
        try {
          // The original job/lease and exact source remain current here. This
          // capability can only finish an existing capture; it cannot send.
          rawDraft = await this.withTimeout(
            recoverReviewedIntakeCapture(this.options.provider, context),
            controller,
          );
        } catch {
          throw error;
        }
      }
      const visual =
        rawDraft &&
        typeof rawDraft === "object" &&
        Object.hasOwn(rawDraft, "visualPages")
          ? await validateVisualDraft(rawDraft, context)
          : null;
      if (visual && !regenerate)
        next.pages = working.pages.map((page, index) =>
          page.text.trim() ? page : (visual.visualPages[index] ?? page),
        );
      const checkedQuestions = regenerate
        ? await validateRecallQuestionsDraft(rawDraft, context)
        : null;
      const questions = checkedQuestions?.recallQuestions ?? null;
      const discarded = regenerate
        ? (trustedRecallDiscardedCount(rawDraft) ??
          checkedQuestions!.discardedQuestionCount ??
          0)
        : 0;
      const limited = regenerate && isLimitedRecallOutput(rawDraft);
      let value =
        regenerate && working.draft
          ? {
              ...working.draft!.value,
              recallQuestions: questions!,
              warnings: discarded
                ? withOptionalRecallWarning(
                    working.draft!.value.warnings,
                    `本次生成有 ${discarded} 道题因核对或数量限制未保留。`,
                  )
                : working.draft!.value.warnings,
            }
          : regenerate
            ? null
            : await this.options.validator.validate(
                visual?.draft ?? rawDraft,
                visual ? { ...context, extractedPages: next.pages } : context,
              );
      if (value && !regenerate)
        for (const warning of working.sourceWarnings ?? [])
          value = {
            ...value,
            warnings: withOptionalRecallWarning(value.warnings, warning),
          };
      if (value && limited)
        value = {
          ...value,
          warnings: withOptionalRecallWarning(
            value.warnings,
            MODEL_LENGTH_WARNING,
          ),
        };
      if (!regenerate && value && candidates.truncated)
        value = {
          ...value,
          warnings: withOptionalRecallWarning(
            value.warnings,
            "课程候选过多或别名过多，未全部提供给识别；请人工核对所选课程。",
          ),
        };
      if (value) {
        next.draft = { revision: crypto.randomUUID(), value };
        next.draftCompletion = {
          draftRevision: next.draft.revision,
          operationId: input.operationId,
          route,
          attempt: working.status.attempt,
        };
        next.status.draft = clone(next.draft);
      } else if (questions) {
        next.status.generatedQuestions = {
          operationId: input.operationId,
          questions,
          ...(discarded && discarded + questions.length <= 8
            ? { discardedQuestionCount: discarded }
            : {}),
          ...(limited || discarded + questions.length > 8
            ? {
                batchNotice: [
                  discarded + questions.length > 8
                    ? `本次生成有 ${discarded} 道题因核对或数量限制未保留。`
                    : undefined,
                  limited ? MODEL_LENGTH_WARNING : undefined,
                ]
                  .filter(Boolean)
                  .join(" "),
              }
            : {}),
        };
      }
      next.workDeadline = null;
      next.status.modelJob = {
        ...working.status.modelJob,
        state: "complete",
        revision: next.status.revision,
      };
      if (regenerate) delete next.questionRecovery;
    } catch (error) {
      if (
        automatic &&
        error instanceof ModelNotSentError &&
        error.failureReason === "model_slots_busy"
      )
        return this.queueForScanCapacity(working, hash);
      // A failed local source/context read precedes provider dispatch. It is
      // known not-sent; genuine provider uncertainty remains fenced below.
      const notSent = !providerStarted || error instanceof ModelNotSentError;
      const safe =
        error instanceof IntakeError
          ? error
          : new IntakeError(
              providerStarted ? "UNSAFE_OUTPUT" : "UNAVAILABLE",
              providerStarted ? 422 : 503,
              !providerStarted,
            );
      let heldSingle = false;
      if (
        automatic &&
        !working.textBatches &&
        !working.visualBatches &&
        !notSent
      ) {
        try {
          const row = await this.options.repository.db
            .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
            .bind(`stage2-budget:${DURABLE_SCAN_BATCH_SLOTS_KEY}`)
            .first<{ payload: string }>();
          if (row)
            heldSingle = durableScanBatchSlotsSchema
              .parse(JSON.parse(row.payload))
              .slots.some(
                (slot) =>
                  slot &&
                  (slot.state === "held" || slot.state === "unknown") &&
                  slot.ownerId === owner &&
                  slot.intakeId === input.intakeId &&
                  slot.operationId === input.operationId,
              );
        } catch {
          // A failed slot read cannot prove that the paid attempt was released.
          heldSingle = true;
        }
      }
      next.status.failure = { code: safe.code, retryable: safe.retryable };
      if (notSent && (regenerate || safe.failureReason)) {
        next.failureDiagnostic = {
          revision: next.status.revision,
          reason: regenerate ? "model_not_sent" : safe.failureReason!,
        };
        next.status.failureDiagnostic = next.failureDiagnostic.reason;
      }
      next.status.draft =
        regenerate || safe.code === "USAGE_LIMIT" || notSent
          ? clone(working.status.draft)
          : null;
      next.draft =
        regenerate || safe.code === "USAGE_LIMIT" || notSent
          ? clone(working.draft)
          : null;
      if (!next.draft) delete next.draftCompletion;
      next.workDeadline = null;
      next.status.modelJob = {
        ...working.status.modelJob,
        state:
          this.options.provider.mode === "approved_live" &&
          safe.code !== "UNSAFE_OUTPUT" &&
          (safe.code === "UNAVAILABLE" || heldSingle) &&
          !notSent
            ? "unknown"
            : "failed",
        revision: next.status.revision,
      };
      if (
        safe.code === "UNSAFE_OUTPUT" &&
        next.status.state === "awaiting_confirmation"
      )
        next.status.state = "failed";
      if (regenerate && next.status.modelJob.state !== "unknown")
        delete next.questionRecovery;
    } finally {
      controller.abort();
      if (this.controllers.get(input.intakeId) === controller)
        this.controllers.delete(input.intakeId);
    }
    const op = this.op(owner, route, input.operationId, hash, next.status);
    const freshAutomatic = automatic
      ? await authorizeAutomaticIntake(
          this.options.repository,
          working,
          this.now(),
        )
      : null;
    const checks = regenerate
      ? [
          ...(workingSource && !next.status.failure
            ? privateOriginalSnapshotChecks(
                workingSource,
                this.options.repository.options,
              )
            : []),
          ...((await this.options.confirmationIdentityChecks?.(principal)) ??
            []),
        ]
      : freshAutomatic
        ? automaticAuthorityContext(
            freshAutomatic,
            this.options.repository,
            working,
          ).checks
        : [];
    if (!(await this.options.repository.change(working, next, op, checks)))
      throw new IntakeError("REVISION_CONFLICT", 409);
    return clone(next.status);
  }
  async confirm(
    principal: TrustedPrincipal,
    raw: Confirmation,
  ): Promise<ConfirmationReceipt> {
    return this.confirmWith(principal, raw);
  }
  // Only new direct uploads can opt into filing the unchanged filename draft.
  // Old intents and manually requeued jobs keep their original review gate.
  async confirmOriginalAutomatic(authority: AutomaticIntakeAuthority,record:IntakeRecord):Promise<boolean>{
    const context=automaticAuthorityContext(authority,this.options.repository,record);
    const intent=automaticIntent(record);
    if(!intent || intent.reviewRequired || intent.authorizationRoute || intent.reviewBeforeArchive || intent.generateExercises!==false || intent.extractText ||
      record.status.state!=="awaiting_confirmation" || record.status.failure || record.status.modelJob || !record.draft || !record.status.draft ||
      canonical(record.draft)!==canonical(record.status.draft))return false;
    const course=await this.options.repository.confirmationCourse(record.ownerId,intent.courseId);
    if(intent.coursePreferenceRevision!==course.preferenceRevision || intent.coursePreferencePayload!==course.preferencePayload ||
      canonical(record.draft.value)!==canonical(originalOnlyDraft(course.course,record.filename)) ||
      record.draft.value.classification.title==="未命名资料")return false;
    await this.confirmWith(context.principal,{
      contractVersion:CONTRACT_VERSION, operationId:intent.archiveOperationId,intakeId:record.status.intakeId,
      expectedRevision:record.status.revision, draftRevision:record.draft.revision,classification:record.draft.value.classification,tasks:[]
    },authority);
    return true;
  }
  async confirmAutomatic(
    authority: AutomaticIntakeAuthority,
    record: IntakeRecord,
  ): Promise<ConfirmationReceipt> {
    const context = automaticAuthorityContext(
      authority,
      this.options.repository,
      record,
    );
    const intent = record.autoProcess!,
      job = record.status.modelJob,
      completion = record.draftCompletion;
    if (
      !record.draft ||
      job?.state !== "complete" ||
      !completion ||
      completion.operationId !== job.operationId ||
      completion.attempt !== job.attempt ||
      completion.draftRevision !== record.draft.revision ||
      completion.route !== routes.draft ||
      record.status.failure
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const operation = await this.options.repository.operation(
      record.ownerId,
      routes.draft,
      completion.operationId,
    );
    const receipt =
      operation?.state === "complete"
        ? validatedStatus(
            operation.receipt,
            record.ownerId,
            record.status.intakeId,
          )
        : null;
    if (
      !receipt ||
      receipt.revision !== record.status.revision ||
      receipt.draft?.revision !== record.draft.revision ||
      canonical(receipt.draft.value) !== canonical(record.draft.value)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const course = await this.options.repository.confirmationCourse(
      record.ownerId,
      intent.courseId,
    );
    if (
      (intent.coursePreferenceRevision === undefined &&
        course.preferenceRevision !== null) ||
      (intent.coursePreferenceRevision !== undefined &&
        (intent.coursePreferenceRevision !== course.preferenceRevision ||
          intent.coursePreferencePayload !== course.preferencePayload))
    )
      throw new AutomaticReviewRequired(["COURSE_DETAILS_CHANGED"]);
    // Preserve the existing automatic gate; review is a successful recognition
    // outcome, not a malformed upload or an instruction to repeat the model.
    const reasons = intakeReviewReasons(record.draft.value, course.course);
    if (intent.reviewBeforeArchive || reasons.length)
      throw new AutomaticReviewRequired(reasons);
    return this.confirmWith(
      context.principal,
      {
        contractVersion: CONTRACT_VERSION,
        operationId: intent.archiveOperationId,
        intakeId: record.status.intakeId,
        expectedRevision: record.status.revision,
        draftRevision: record.draft.revision,
        classification: {
          ...record.draft.value.classification,
          courseId: intent.courseId,
          academicYear: course.course.academicYear,
          term: course.course.term,
        },
        tasks: [],
      },
      authority,
    );
  }
  private async confirmWith(
    principal: TrustedPrincipal,
    raw: Confirmation,
    automatic?: AutomaticIntakeAuthority,
  ): Promise<ConfirmationReceipt> {
    const owner = account(principal, "own:intake:confirm"),
      parsed = confirmationSchema.safeParse(raw);
    if (!parsed.success) throw new IntakeError("INVALID_INPUT");
    const input = parsed.data,
      hash = await requestHash(input),
      replay = await this.replay(
        owner,
        routes.confirm,
        input.operationId,
        hash,
      );
    if (replay?.state === "complete") {
      const value = replay.receipt as ConfirmationReceipt;
      if (
        !value ||
        value.operationId !== input.operationId ||
        value.requestHash !== hash ||
        value.intakeId !== input.intakeId ||
        !value.saved
      )
        throw new IntakeError("UNAVAILABLE", 503, true);
      return clone(value);
    }
    const previous = automatic
      ? await this.options.repository.load(input.intakeId)
      : await this.own(principal, input.intakeId);
    if (!previous) throw new IntakeError("NOT_FOUND", 404);
    if (automatic) {
      validatedStatus(previous.status, owner, input.intakeId);
      this.validateOriginalLink(previous);
    }
    const automaticContext = automatic
      ? automaticAuthorityContext(automatic, this.options.repository, previous)
      : null;
    if (
      automaticContext &&
      (automaticContext.ownerId !== owner ||
        previous.autoProcess?.archiveOperationId !== input.operationId ||
        automaticContext.courseId !== input.classification.courseId ||
        input.tasks.length)
    )
      throw new IntakeError("FORBIDDEN", 403);
    this.unexpired(previous);
    if (
      previous.status.state !== "awaiting_confirmation" ||
      previous.workDeadline ||
      previous.status.revision !== input.expectedRevision ||
      input.draftRevision !==
        (previous.draft?.revision || previous.status.revision) ||
      !previous.status.receipt ||
      !previous.parsedRevision
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    const context = {
      intakeId: input.intakeId,
      extractedPages: previous.pages,
      document: previous.status.document,
      generateExercises: previous.autoProcess?.generateExercises,
      // Confirmation only needs the chosen course and the original proposal
      // whose provenance is being revalidated, not the entire catalog.
      courses: await this.options.repository.courses(
        owner,
        [
          input.classification.courseId,
          previous.draft?.value.classification.courseId,
        ].filter((id): id is string => typeof id === "string"),
      ),
    };
    const selection = await validateSelection(
      { classification: input.classification, tasks: input.tasks },
      context,
      previous.draft?.value,
    );
    const courseId = selection.classification.courseId!;
    const course = await this.options.repository.confirmationCourse(
      owner,
      courseId,
    );
    if (
      canonical(course.course) !==
      canonical(context.courses.find((item) => item.courseId === courseId))
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    await this.options.repository.requirePersonalSchema();
    const versionId = await this.versionId(owner, previous.status.intakeId);
    const stored: StoredVersion = {
      version: {
        materialId: versionId,
        materialVersionId: versionId,
        courseId,
        serverSha256: previous.original.serverSha256,
        canonicalSha256: null,
        byteLength: previous.byteLength,
        mediaType: previous.status.document?.mediaType ?? "application/pdf",
        sourceUnit: previous.status.document?.sourceUnit ?? "page",
        pageCount: previous.pages.length,
        revision: crypto.randomUUID(),
      },
      title: selection.classification.title,
      manifest: {
        materialVersionId: versionId,
        revision: "",
        sanitizerVersion: "blocked-unverified-v1",
        state: "failed",
        pages: previous.pages.map((p) => ({
          page: p.page,
          state: "blocked",
          cleanRef: null,
          reason: "NO_VERIFIED_CLEAN_SOURCE",
        })),
      },
      initial: null,
    };
    stored.manifest.revision = stored.version.revision;
    let plan: TaskWritePlan;
    try {
      const args = [
        principal,
        input.operationId,
        hash,
        selection.tasks,
        courseId,
        versionId,
      ] as const;
      if (automatic) {
        if (!this.options.tasks.prepareAutomatic)
          throw new IntakeError("UNAVAILABLE", 503);
        plan = await this.options.tasks.prepareAutomatic(
          automatic,
          this.options.repository,
          previous,
          input.operationId,
          hash,
          courseId,
          versionId,
        );
      } else plan = await this.options.tasks.prepare(...args);
    } catch (error) {
      // The first receipt read can precede a concurrent winner while native A
      // prepare sees its already-created task IDs. Read the same operation's
      // durable receipt; never retry a write or return another operation.
      const code =
        error && typeof error === "object" && "code" in error
          ? error.code
          : null;
      if (code === "IDEMPOTENCY_CONFLICT" || code === "REVISION_CONFLICT") {
        const completed = await this.replay(
          owner,
          routes.confirm,
          input.operationId,
          hash,
        );
        if (completed?.state === "complete") {
          const receipt = completed.receipt as ConfirmationReceipt;
          if (
            receipt?.saved &&
            receipt.operationId === input.operationId &&
            receipt.requestHash === hash &&
            receipt.intakeId === input.intakeId
          )
            return clone(receipt);
        }
      }
      throw error;
    }
    if (
      plan.ownerId !== owner ||
      plan.operationId !== input.operationId ||
      plan.requestHash !== hash ||
      new Set(plan.taskIds).size !== plan.taskIds.length ||
      plan.taskIds.length !== selection.tasks.length ||
      !plan.taskIds.every(
        (id, index) =>
          taskIdSchema.safeParse(id).success &&
          (uuid.safeParse(id).success ||
            id ===
              `site_${input.operationId.toLowerCase()}_${selection.tasks[index].draftTaskId.toLowerCase()}`),
      )
    )
      throw new IntakeError("UNAVAILABLE", 503);
    this.unexpired(previous);
    const next = this.next(previous, "committed"),
      stamp = this.timestamp();
    next.workDeadline = null;
    if (automatic && next.autoProcess)
      next.autoProcess = {
        ...next.autoProcess,
        state: "archived",
        stage: null,
        errorCode: null,
        lease: null,
      };
    const receipt: StoredReceipt = {
      ...previous.status.receipt,
      materialVersionId: versionId,
      committedAt: stamp,
      revokedAt: null,
    };
    next.status.receipt = { ...receipt };
    delete (next.status.receipt as Partial<StoredReceipt>).revokedAt;
    const confirmation: ConfirmationReceipt = {
      contractVersion: CONTRACT_VERSION,
      saved: true,
      operationId: input.operationId,
      requestHash: hash,
      intakeId: input.intakeId,
      intakeRevision: next.status.revision,
      materialVersionId: versionId,
      uploadReceiptId: receipt.receiptId,
      taskIds: plan.taskIds,
      savedAt: stamp,
    };
    const result = await this.options.repository.confirm({
      previous,
      next,
      version: stored,
      receipt,
      confirmation,
      operation: this.op(
        owner,
        routes.confirm,
        input.operationId,
        hash,
        null,
        "pending",
      ),
      taskPlan: plan,
      course,
      taskChecks: this.options.taskChecks?.(plan) || [],
      identityChecks:
        automaticContext?.checks ??
        (await this.options.confirmationIdentityChecks?.(principal)) ??
        [],
      taskGate: this.options.taskGate,
      taskGateBeforeState: Boolean(automatic),
    });
    // A concurrent same-operation loser has a speculative next task revision.
    // Its batch was rolled back and the repository read the winning receipt.
    // Rechecking the loser's plan would reject an already committed operation.
    if (result.intakeRevision === next.status.revision) {
      if (automatic) {
        if (!this.options.tasks.verifyAutomatic)
          throw new IntakeError("UNAVAILABLE", 503);
        await this.options.tasks.verifyAutomatic(
          plan,
          automatic,
          this.options.repository,
          previous,
        );
      } else await this.options.tasks.verify(plan);
    }
    return clone(result);
  }
  private async versionId(ownerId: string, intakeId: string): Promise<string> {
    const digest = await requestHash({
      namespace: "unnc-personal-material-v1",
      ownerId,
      intakeId,
    });
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  }
  async cancel(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus> {
    return this.control(principal, input, "cancelled", routes.cancel);
  }
  async enqueue(
    principal: TrustedPrincipal,
    raw: z.infer<typeof enqueueIntakeSchema>,
  ): Promise<IntakeStatus> {
    const input = enqueueIntakeSchema.parse(raw),
      owner = account(principal, "own:uploads:write"),
      route = "/intake/enqueue";
    const hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
    );
    if (replay) return replay;
    const previous = await this.own(principal, input.intakeId);
    if (previous.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, route, input, hash);
    const resumableFailedParse =
      ["failed", "parsing", "validating"].includes(previous.status.state) &&
      resumableTextParse(previous);
    const restartFailedParse = restartableFailedAutomatic(previous);
    const replaceEnvelopeParent = await this.provenEnvelopeNotSentParent(
      owner,
      previous,
    );
    const resumeRecognize =
      resumableFailedRecognize(previous) || replaceEnvelopeParent;
    if (
      (previous.autoProcess != null &&
        automaticIntent(previous) &&
        !resumableFailedParse &&
        !restartFailedParse &&
        !resumeRecognize) ||
      previous.draft ||
      previous.status.draft ||
      previous.status.receipt?.materialVersionId ||
      (previous.workDeadline &&
        !resumableFailedParse &&
        !restartFailedParse &&
        !resumeRecognize) ||
      (["running", "unknown", "complete"].includes(
        previous.status.modelJob?.state ?? "",
      ) &&
        previous.status.state !== "failed" &&
        !resumableFailedParse &&
        !restartFailedParse &&
        !resumeRecognize) ||
      ![
        "staged",
        "validating",
        "parsing",
        "awaiting_confirmation",
        "failed",
        "cancelled",
      ].includes(previous.status.state)
    )
      throw new IntakeError("REVISION_CONFLICT", 409);
    this.unexpired(previous);
    if (restartFailedParse) {
      if (
        (await automaticPayloadLeaseHeld(
          this.options.repository.db,
          previous.autoProcess?.lease,
        )) ||
        (await automaticTaskSnapshotHeld(
          this.options.repository.db,
          previous.status.intakeId,
        ))
      )
        throw new IntakeError(
          "REVISION_CONFLICT",
          409,
          false,
          undefined,
          "still-processing",
        );
      const original = await this.options.repository.original(
        previous.original.originalId,
      );
      if (
        !original ||
        original.intakeId !== previous.status.intakeId ||
        original.original.ownerId !== previous.ownerId ||
        original.original.privateStorageKey !==
          previous.original.privateStorageKey ||
        original.original.serverSha256 !== previous.original.serverSha256
      )
        throw new IntakeError("UNAVAILABLE", 503, true, "source_unavailable");
      if (
        !(await this.originalVerified(previous.original, previous.byteLength))
      )
        throw new IntakeError("RECLAIMED", 409);
    }
    const { authority, selectedCourse, consentChecks } =
      await this.backgroundConsent(principal, input.autoProcess);
    const restartLeaseChecks = restartFailedParse
      ? [
          {
            sql: `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM workbench_snapshot WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.until')>?) THEN 1 ELSE 0 END`,
            bindings: [
              `${AUTOMATIC_TASK_LEASE_PREFIX}${previous.status.intakeId}`,
              this.timestamp(),
            ],
          },
        ]
      : [];
    const next = this.next(
      previous,
      ["failed", "cancelled"].includes(previous.status.state)
        ? "validating"
        : previous.status.state,
    );
    next.workDeadline = null;
    next.status.failure = null;
    if (["failed", "cancelled"].includes(previous.status.state)) {
      next.status.attempt++;
      if (previous.status.state === "failed") next.parseAttempts = 0;
      if (resumeRecognize) {
        if (next.status.modelJob)
          next.status.modelJob = {
            ...next.status.modelJob,
            state: "queued",
            revision: next.status.revision,
          };
      } else {
        delete next.status.modelJob;
        if (restartFailedParse) {
          resetRestartableAutomaticParse(next);
        } else if (!next.largePdfPreparation && !resumableTextParse(previous)) {
          next.pages = [];
          delete next.textParse;
        }
      }
      next.parsedRevision = null;
      next.status.receipt = null;
    } else if (next.status.modelJob)
      next.status.modelJob.revision = next.status.revision;
    if (replaceEnvelopeParent) {
      next.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "queued",
        revision: next.status.revision,
        attempt: next.status.attempt,
      };
      delete next.failureDiagnostic;
      delete next.status.failureDiagnostic;
    } else if (resumeRecognize && next.status.modelJob) {
      next.status.modelJob = {
        ...next.status.modelJob,
        state: "queued",
        revision: next.status.revision,
      };
      delete next.failureDiagnostic;
      delete next.status.failureDiagnostic;
    }
    next.autoProcess = {
      version: 1,
      authorizationRevision: crypto.randomUUID(),
      grantRevision: authority.principal.grantRevision,
      ...input.autoProcess,
      courseName: selectedCourse.course.name,
      coursePreferenceRevision: selectedCourse.preferenceRevision,
      coursePreferencePayload: selectedCourse.preferencePayload,
      requestedAt: this.timestamp(),
      uploadOperationId: input.operationId,
      uploadRequestHash: hash,
      authorizationRoute: "/intake/enqueue",
      consentBaseRevision: input.expectedRevision,
      sourceSha256: previous.original.serverSha256,
      parseOperationId: crypto.randomUUID(),
      archiveOperationId: crypto.randomUUID(),
      revokedAt: null,
      reviewRequired: true,
      state: "queued",
      stage: next.status.modelJob?.state === "queued" ? "recognize" : "parse",
      errorCode: null,
      lease: null,
    };
    if (resumeRecognize && next.textBatches && next.pages) {
      const index = next.textBatches.batches.findIndex(
        (batch) => batch.state !== "complete",
      );
      const batch = index < 0 ? undefined : next.textBatches.batches[index];
      if (batch?.state === "pending") {
        const proof = await this.textChildProof(owner, batch.operationId);
        if (proof === "not_sent")
          next.textBatches = await resumeNotSentTextBatch(
            next.textBatches,
            next.pages,
            index,
          );
        else if (proof === "reported_unknown")
          next.textBatches = (
            await advanceTextBatch(next.textBatches, next.pages, index, {
              kind: "unknown",
            })
          ).state;
      }
    }
    if (
      !(await this.options.repository.change(
        previous,
        next,
        this.op(owner, route, input.operationId, hash, next.status),
        [...consentChecks, ...restartLeaseChecks],
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash);
    await clearAutomaticTaskStall(
      this.options.repository.db,
      previous.status.intakeId,
    );
    return clone(next.status);
  }
  async resume(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus> {
    return this.control(principal, input, "validating", routes.resume);
  }
  private async control(
    principal: TrustedPrincipal,
    raw: Operation & { intakeId: string },
    target: "cancelled" | "validating",
    route: string,
  ): Promise<IntakeStatus> {
    const owner = account(principal, "own:uploads:write"),
      input = this.parseOperation(raw),
      hash = await requestHash(input);
    const replay = await this.replayStatus(
      principal,
      owner,
      route,
      input,
      hash,
    );
    if (replay) return replay;
    const previous = await this.own(principal, input.intakeId);
    if (target === "cancelled")
      return this.completeCancel(principal, owner, input, hash, previous);
    if (previous.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, route, input, hash);
    if (target === "validating") {
      if (!["failed", "cancelled"].includes(previous.status.state))
        throw new IntakeError("REVISION_CONFLICT", 409);
      if (
        this.now().getTime() >= Date.parse(previous.status.retentionUntil) ||
        !(await this.originalVerified(previous.original, previous.byteLength))
      )
        throw new IntakeError("RECLAIMED", 409);
    }
    const next = this.next(previous, target);
    next.status.attempt += 1;
    next.status.failure = null;
    next.status.draft = null;
    next.draft = null;
    next.workDeadline =
      target === "validating" && !this.options.requestDrivenIntake
        ? new Date(this.now().getTime() + this.timeoutMs).toISOString()
        : null;
    if (target === "validating") {
      if (next.autoProcess && !next.autoProcess.revokedAt)
        next.autoProcess = {
          ...next.autoProcess,
          state: "queued",
          stage: "parse",
          errorCode: null,
          lease: null,
        };
      if (next.status.document && !next.largePdfPreparation)
        next.status.document.unitCount = null;
      if (next.status.modelJob?.state === "unknown")
        throw new IntakeError("REVISION_CONFLICT", 409);
      if (previous.status.state === "failed") next.parseAttempts = 0;
      delete next.status.modelJob;
      if (!next.largePdfPreparation && !resumableTextParse(previous)) {
        next.pages = [];
        delete next.textParse;
      }
      next.parsedRevision = null;
      next.status.receipt = null;
    }
    if (
      !(await this.options.repository.change(
        previous,
        next,
        this.op(owner, route, input.operationId, hash, next.status),
      ))
    )
      return this.replayConflict(principal, owner, route, input, hash);
    if (target === "validating") {
      await clearAutomaticTaskStall(
        this.options.repository.db,
        previous.status.intakeId,
      );
      await this.dispatch(next);
    }
    return clone(next.status);
  }
  private cancellationRecord(previous: IntakeRecord): IntakeRecord {
    const next = this.next(previous, "cancelled");
    if (next.autoProcess)
      next.autoProcess = {
        ...next.autoProcess,
        revokedAt: this.timestamp(),
        state: "paused",
        errorCode: "CANCELLED",
        lease: null,
      };
    next.status.attempt += 1;
    next.status.failure = null;
    next.status.draft = null;
    next.draft = null;
    if (next.status.modelJob)
      next.status.modelJob = {
        ...next.status.modelJob,
        state:
          next.status.modelJob.state === "unknown" ||
          (this.options.provider.mode === "approved_live" &&
            next.status.modelJob.state === "running")
            ? "unknown"
            : "cancelled",
        revision: next.status.revision,
      };
    next.workDeadline = null;
    return next;
  }
  private async settleCancelled(ownerId: string, intakeId: string): Promise<void> {
    this.controllers.get(intakeId)?.abort();
    await clearAutomaticTaskStall(this.options.repository.db, intakeId);
    // The cancellation and receipt are durable. Reclaim only eligible
    // temporary objects, without keeping the user waiting for R2.
    await runCancellationCleanup(async () => {
      await this.reclaim(false, {
        ownerId,
        intakeId,
        objectLimit: RECLAIM_ON_DEMAND_OBJECT_LIMIT,
      });
    });
  }
  private async completeCancel(
    principal: TrustedPrincipal,
    owner: string,
    input: Operation & { intakeId: string },
    hash: string,
    initial: IntakeRecord,
  ): Promise<IntakeStatus> {
    let previous = initial;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) previous = await this.own(principal, input.intakeId);
      if (previous.status.state === "cancelled") {
        await this.settleCancelled(owner, input.intakeId);
        return clone(this.statusSnapshot(previous));
      }
      if (["reclaim_pending", "reclaimed"].includes(previous.status.state)) {
        const dismissed = await this.dismissReclaimedQueueCard(
          principal,
          owner,
          input,
          hash,
          previous,
        );
        if (dismissed) return dismissed;
        continue;
      }
      if (!INTAKE_TRANSITIONS[previous.status.state].includes("cancelled"))
        return this.replayConflict(
          principal,
          owner,
          routes.cancel,
          input,
          hash,
        );
      // Ignore a stale revision only for an already-failed row or a
      // terminal recognize failure that cannot be confirmed. A new
      // enqueue/resume that reached parsing/validating/staged must match
      // expectedRevision so a cancel confirmed against the old attempt
      // cannot retract the current process. Cancelling the live parse
      // uses the latest GET revision.
      const terminalFailedRecognize =
        previous.status.state === "awaiting_confirmation" &&
        !previous.status.receipt?.materialVersionId &&
        !previous.draft &&
        !previous.status.draft &&
        previous.status.failure?.code === "UNSAFE_OUTPUT";
      if (
        previous.status.revision !== input.expectedRevision &&
        previous.status.state !== "failed" &&
        !terminalFailedRecognize
      )
        return this.replayConflict(
          principal,
          owner,
          routes.cancel,
          input,
          hash,
        );
      const next = this.cancellationRecord(previous);
      if (
        await this.options.repository.change(
          previous,
          next,
          this.op(owner, routes.cancel, input.operationId, hash, next.status),
        )
      ) {
        await this.settleCancelled(owner, input.intakeId);
        return clone(next.status);
      }
    }
    previous = await this.own(principal, input.intakeId);
    if (previous.status.state === "cancelled") {
      await this.settleCancelled(owner, input.intakeId);
      return clone(this.statusSnapshot(previous));
    }
    if (
      ["reclaim_pending", "reclaimed"].includes(previous.status.state) &&
      previous.autoProcess?.revokedAt
    )
      return clone(this.statusSnapshot(previous));
    return this.replayConflict(principal, owner, routes.cancel, input, hash);
  }
  // Retention-ended rows stay reclaim_pending or reclaimed so artifact cleanup
  // can finish. Those states cannot transition to cancelled, which left the
  // queue card stuck on 需要你处理. Revoke the automatic intent only: no model
  // send, no fee change, and no new reclaim pass.
  private async dismissReclaimedQueueCard(
    principal: TrustedPrincipal,
    owner: string,
    input: Operation & { intakeId: string },
    hash: string,
    previous: IntakeRecord,
  ): Promise<IntakeStatus | null> {
    const intent = automaticIntent(previous);
    if (!intent) return null;
    if (intent.revokedAt) return clone(this.statusSnapshot(previous));
    if (previous.status.revision !== input.expectedRevision)
      return this.replayConflict(principal, owner, routes.cancel, input, hash);
    const next = this.next(previous);
    next.autoProcess = {
      ...intent,
      revokedAt: this.timestamp(),
      state: "paused",
      errorCode: "CANCELLED",
      lease: null,
    };
    next.status.draft = null;
    next.draft = null;
    if (
      !(await this.options.repository.change(
        previous,
        next,
        this.op(owner, routes.cancel, input.operationId, hash, next.status),
      ))
    )
      return null;
    return clone(next.status);
  }
  private derivedVisualRef(ref: string): boolean {
    return ref.startsWith("visual/");
  }
  private async releaseUnchargedDerivedManifest(
    intakeId: string,
  ): Promise<void> {
    const previous = await this.options.repository.load(intakeId);
    if (
      !previous?.largePdfPreparation ||
      !["cancelled", "reclaim_pending", "reclaimed"].includes(
        previous.status.state,
      )
    )
      return;
    const next = this.next(previous);
    delete next.largePdfPreparation;
    try {
      await this.options.repository.change(previous, next);
    } catch {
      /* still-charged refs keep the manifest until every artifact is reclaimed */
    }
  }
  // Maintenance is opt-in and invoked only by the integration's approved runner.
  // dryRun defaults true; it never deletes production/user objects implicitly.
  async reclaim(
    dryRun = true,
    scope?: {
      ownerId?: string;
      intakeId?: string;
      neededBytes?: number;
      objectLimit?: number;
    },
  ): Promise<readonly string[]> {
    const affected: string[] = [];
    const seen = new Set<string>();
    const note = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      affected.push(id);
    };
    const now = () => this.timestamp();
    const objectLimit =
      scope?.objectLimit ??
      (scope?.neededBytes != null
        ? RECLAIM_ON_DEMAND_OBJECT_LIMIT
        : RECLAIM_CRON_OBJECT_LIMIT);
    let objects = 0;
    const releasedIntakes = new Set<string>();
    const budgetMet = async () =>
      !!(
        scope?.neededBytes != null &&
        scope.ownerId &&
        (await this.options.repository.largePdfDerivedCapacity(
          scope.ownerId,
          scope.neededBytes,
        ))
      );
    let satisfied = !dryRun && (await budgetMet());
    if (satisfied) {
      this.lastReclaimStats = { rounds: 1, objects: 0 };
      return affected;
    }
    for (let previous of await this.options.repository.due(now(), scope)) {
      if (objects >= objectLimit || satisfied) break;
      if (
        ["validating", "parsing"].includes(previous.status.state) ||
        previous.workDeadline
      ) {
        if (
          scope ||
          !previous.workDeadline ||
          Date.parse(previous.workDeadline) > this.now().getTime()
        )
          continue;
        if (dryRun) {
          note(previous.status.intakeId);
          continue;
        }
        await this.fail(previous, new IntakeError("UNAVAILABLE", 503, true));
        const reread = await this.options.repository.load(
          previous.status.intakeId,
        );
        if (!reread) continue;
        previous = reread;
      }
      if (
        !INTAKE_TRANSITIONS[previous.status.state].includes(
          "reclaim_pending",
        ) &&
        previous.status.state !== "reclaim_pending"
      )
        continue;
      note(previous.status.intakeId);
      if (dryRun) continue;
      const entering = previous.status.state !== "reclaim_pending";
      const pending = entering
        ? this.next(previous, "reclaim_pending")
        : clone(previous);
      if (entering) pending.status.attempt += 1;
      pending.status.draft = null;
      pending.draft = null;
      pending.pages = [];
      pending.parsedRevision = null;
      if (
        entering &&
        !(await this.options.repository.change(previous, pending))
      )
        continue;
      try {
        const formal = await this.options.repository.hasFormalReference(
          pending.original.originalId,
        );
        // Only indexed private temporary keys; no bucket-wide or shared delete.
        // Formal originals and verified clean pages stay; budget reclaim
        // only expires derived visual/ objects.
        for (const artifact of await this.options.repository.temporaryArtifacts(
          pending.status.intakeId,
          {
            limit: objectLimit - objects,
            derivedVisualsOnly: formal,
          },
        )) {
          if (objects >= objectLimit || satisfied) break;
          await this.options.storage.remove(artifact.privateRef);
          await this.options.repository.markArtifactReclaimed(
            artifact.artifactId,
          );
          objects += 1;
          releasedIntakes.add(pending.status.intakeId);
          satisfied = await budgetMet();
        }
        if (objects >= objectLimit || satisfied) break;
        if (formal) continue;
        const leftover = await this.options.repository.temporaryArtifacts(
          pending.status.intakeId,
          { limit: 1 },
        );
        if (leftover.length) continue;
        const reclaimed = this.next(pending, "reclaimed");
        reclaimed.status.receipt = null;
        reclaimed.workDeadline = null;
        await this.options.repository.change(pending, reclaimed);
      } catch {
        /* keep reclaim_pending and the tombstone for explicit retry */
      }
    }
    for (const orphan of objects >= objectLimit || satisfied
      ? []
      : await this.options.repository.orphanArtifacts(
          now(),
          scope,
          dryRun ? 100 : objectLimit - objects,
        )) {
      if (objects >= objectLimit || satisfied) break;
      note(orphan.artifactId);
      if (dryRun) continue;
      try {
        const claimed = await this.options.repository.claimOrphanArtifact(
          orphan.artifactId,
          orphan.privateRef,
          now(),
        );
        if (
          !claimed &&
          !(await this.options.repository.retryCleanupPendingArtifact(
            orphan.artifactId,
            orphan.privateRef,
            now(),
          ))
        )
          continue;
        await this.options.storage.remove(orphan.privateRef);
        await this.options.repository.markArtifactReclaimed(orphan.artifactId);
        objects += 1;
        satisfied = await budgetMet();
        const intakeId = orphan.privateRef.split("/")[2];
        if (this.derivedVisualRef(orphan.privateRef) && intakeId)
          releasedIntakes.add(intakeId);
      } catch {
        /* indexed intent stays retryable as cleanup_pending */
      }
    }
    if (!dryRun)
      for (const intakeId of releasedIntakes)
        await this.releaseUnchargedDerivedManifest(intakeId);
    this.lastReclaimStats = { rounds: 1, objects };
    return affected;
  }
  async recoverExpiredWork(dryRun = true): Promise<readonly string[]> {
    const records = await this.options.repository.expiredWork(this.timestamp());
    if (!dryRun)
      for (const record of records)
        await this.fail(record, new IntakeError("UNAVAILABLE", 503, true));
    // This settles the old operation with an unknown/failure status; never calls
    // a model or automatically resends a possibly billed request.
    return records.map((record) => record.status.intakeId);
  }
}
