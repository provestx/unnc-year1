import { appendVisualGuide, guidedSource, replyGuide } from "./model-reply-guide";
import { RECALL_OUTPUT_LIMIT } from "./model-thinking";
import { validateTranscription, validateScanDraft } from "./intake/scan-draft";
import { z } from "zod";
import { understandingContextSchema } from "../lib/learning/understanding";
import {
  uuid,
  sha256,
  intakeDocumentSchema,
  sourceUnitSchema,
  type DraftProviderPort,
  type TrustedPrincipal,
} from "../lib/stage2-contracts";
import { account, requestHash } from "../lib/intake/primitives";
import { IntakeError, ModelNotSentError } from "../lib/intake/errors";
import {
  parallelIntakeReady,
  parallelIntakeRolloutReady,
} from "./intake/automatic-runner-lease";
import { budgetStoreDatabase } from "./intake/budget";
import {
  withDurableScanBatchSlot,
  type DurableScanOperationIdentity,
} from "./intake/durable-batch-slots";
import { planSourceBatches } from "../lib/intake/batch-planning";
import {
  validateDraftInput,
  draftValidator,
  validateRecallQuestionsDraft,
  restoreValidatedRecallReceipt,
  markLimitedRecallOutput,
  MODEL_LENGTH_WARNING,
  type DraftInput,
} from "../lib/intake/validation";
import { withOptionalRecallWarning } from "../lib/intake/optional-recall";
import {
  selectionSchema,
  initialSetSchema,
  gradeSchema,
  guidedSubmissionSchema,
  LearningError,
  type ValidatedGrade,
} from "../lib/learning/domain";
import { guidedPrompt } from "./learning/guided-prompt";
import { guidedModelSchema } from "../lib/learning/guided-answers";
import { strictGradeValidator } from "../lib/learning/validation";
import { bindGradeSources } from "./learning/source-binding";
import { gradeOutputTokens } from "./learning/grading-plan";
import { learningModelHash, LearningModelFailure } from "./learning/model";
import {
  assertLearningSourceText,
  learningSourceFingerprint,
} from "./learning/source";
import type {
  LearningModelPort,
  LearningModelRequest,
  LearningGradeValidatorPort,
  LearningEgressPort,
} from "./learning/ports";
import {
  assertModelProofAuthority,
  modelProofProvider,
  modelProofAuthorityBinding,
  prepareModelRequest,
  previewTextModelBody,
  quoteModelRequest,
  issueModelExecutionPermit,
  type ModelProofAuthority,
  type ModelRequestInput,
  type PreparedModelRequest,
  type VerifiedOcrSource,
} from "./model-request-proof";
import {
  createModelExecutor,
  createSyntheticModelExecutor,
  assertModelExecutor,
  modelExecutorBinding,
  resolveVerifiedOcrSource,
  consumeReportedModelFailure,
  consumeSettledIntakeFailure,
  recoverCompletedIntakeCapture,
  recoverSettledIntakeScanSlot,
  type ModelExecutionOptions,
  type ModelExecutor,
} from "./model-execution";

export type IntakeModelContext = {
  committedQuestionGeneration?: true;
  visualBatch?: true;
  recoveryOnly?: true;
  captureLookup?: true;
  generateExercises?: boolean;
  automaticAuthorizationHash?: string;
  questionRunnerHash?: string;
  actor: TrustedPrincipal;
  operationId: string;
  attemptId: string;
  originalSha256: string;
  upstreamOcr?: VerifiedOcrSource;
  image?: { bytes: Uint8Array; mediaType: "image/png" | "image/jpeg" };
  images?: readonly {
    bytes: Uint8Array;
    mediaType: "image/png" | "image/jpeg";
  }[];
  imagesSha256?: string;
  derivedStill?: true;
};
export type ModelDomainBridgeOptions = {
  authority: ModelProofAuthority;
  execution: Omit<
    ModelExecutionOptions,
    "validateOutput" | "revalidate" | "isScanBatch" | "isImageUpload" | "cachePurpose"
  >;
  revalidatePrepared: ModelExecutionOptions["revalidate"];
  // Must resolve an authentic persisted server job/owner, not input.username.
  resolveIntake(
    input: DraftInput,
    capturedOnly?: boolean,
    signal?: AbortSignal,
  ): Promise<IntakeModelContext>;
  authorizeIntake(
    context: IntakeModelContext,
    input: DraftInput,
  ): Promise<void>;
  learningEgress: LearningEgressPort;
  learningValidator: LearningGradeValidatorPort;
  templates: {
    intake: string;
    intakeNoExercises?: string;
    intakeRecall?: string;
    intakeLegacy?: string;
    intakeVisual?: string;
    scanPlain?: string;
    scanText?: string;
    scanTextLegacy?: string;
    intakeNoExercisesVisual?: string;
    intakeRecallLegacy?: string;
    learning: string;
    learningLegacy?: string;
    understanding?: string;
  };
  // Synthetic fixtures can seed a pre-upgrade execution record.
  syntheticLegacyLearning?: boolean;
  outputTokens: { intake: number; learning: number };
  maxDomainBytes: number;
  permitTtlMs: number;
};
export type ModelDomainPorts = Readonly<{
  draftProvider: DraftProviderPort;
  learningModel: LearningModelPort;
  executor: ModelExecutor;
}>;
type DomainContext =
  | {
      kind: "intake";
      transcription?: boolean;
      input: DraftInput;
      resolved: IntakeModelContext;
      actorHash: string;
    }
  | {
      kind: "learning";
      input: LearningModelRequest;
      authorize: (signal?: AbortSignal) => Promise<void>;
      signal?: AbortSignal;
      actorHash: string;
    };
const ports = new WeakMap<
  object,
  {
    realm: "synthetic" | "reviewed";
    executor: ModelExecutor;
    draftProvider: DraftProviderPort;
    learningModel: LearningModelPort;
    authority: ModelProofAuthority;
    contexts: WeakMap<PreparedModelRequest, DomainContext>;
    config: Readonly<{
      templates: ModelDomainBridgeOptions["templates"];
      outputTokens: ModelDomainBridgeOptions["outputTokens"];
      maxDomainBytes: number;
      permitTtlMs: number;
    }>;
  }
>();
const reviewedCaptureRecoveries = new WeakMap<
  DraftProviderPort,
  (input: DraftInput) => Promise<unknown>
>();
const reviewedSettledScanRecoveries = new WeakMap<
  DraftProviderPort,
  (
    identity: DurableScanOperationIdentity,
    actor: TrustedPrincipal,
  ) => ReturnType<typeof recoverSettledIntakeScanSlot>
>();
const reviewedTextPlanners = new WeakMap<
  DraftProviderPort,
  (
    input: DraftInput,
    actor: TrustedPrincipal,
    originalSha256: string,
  ) => Promise<ReturnType<typeof planSourceBatches>>
>();
const courses = z
  .array(
    z
      .object({
        courseId: uuid,
        academicYear: z.string().regex(/^\d{4}-\d{4}$/),
        term: z.enum(["semester_1", "semester_2", "summer", "other"]),
        name: z.string().min(1).max(200),
        code: z.string().max(50),
        aliases: z
          .array(
            z
              .object({
                source: z.enum(["legacy", "display"]),
                value: z.string().max(200),
              })
              .strict(),
          )
          .max(100),
      })
      .strict(),
  )
  .max(200);
const intakeSchema = z
  .object({
    intakeId: uuid,
    extractedPages: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(2000),
            text: z.string(),
            unit: sourceUnitSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(2000),
    document: intakeDocumentSchema.optional(),
    generateExercises: z.boolean().optional(),
    generationIntent: z.literal("recall_questions").optional(),
    textBatch: z
      .object({
        parentOperationId: uuid,
        index: z.number().int().min(0).max(4999),
      })
      .strict()
      .optional(),
    visualBatch: z
      .object({
        parentOperationId: uuid,
        index: z.number().int().min(0).max(999),
        ocrPagesPerBatch: z.literal(4).optional(),
      })
      .strict()
      .optional(),
    archivedOcrRevisionId: uuid.optional(),
    courses,
    operationId: uuid,
  })
  .strict();
const sourceSchema = z
  .object({
    selection: selectionSchema,
    questions: initialSetSchema.innerType().shape.questions,
    fingerprint: sha256,
    qualificationRevision: uuid.optional(),
  })
  .strict();
const learningSchema = z
  .object({
    sessionId: uuid,
    operationId: uuid,
    attemptId: uuid,
    requestHash: sha256,
    source: sourceSchema,
    guided: guidedModelSchema.optional(),
    understanding: understandingContextSchema.optional(),
    answers: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId: z.string().min(1).max(120),
            text: z.string().min(1).max(8000),
            kind: z.literal("text").optional(),
            condition: z.enum(["unknown", "independent", "hinted"]).optional(),
            savedAt: z.string().datetime({ offset: true }),
            grade: gradeSchema.shape.items.element.nullable(),
            guidedSubmission: guidedSubmissionSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new IntakeError("INVALID_INPUT");
  return parsed.data;
}
function intakeGuide(input: Pick<DraftInput, "generationIntent" | "generateExercises">) {
  return input.generationIntent === "recall_questions" ? "questions" :
    input.generateExercises === false ? "materialOnly" : "material";
}

// Serialize only schema-parsed records. Array order is semantic (pages,
// question IDs and answers), so do not recursively sort or deduplicate data.
// Keep volatile identities at the tail, also in the batch byte estimator.
function intakePrompt(input: z.infer<typeof intakeSchema>, actorHash: string) {
  const {
    courses,
    extractedPages,
    generationIntent,
    generateExercises,
    ...identity
  } = input;
  return {
    domain: "unnc-intake-model-v1",
    generationIntent,
    generateExercises,
    courses,
    extractedPages,
    ...identity,
    actorHash,
  };
}

function dataRecord(raw: object, keys: readonly string[]): void {
  if (
    !raw ||
    Object.getPrototypeOf(raw) !== Object.prototype ||
    Object.keys(raw).some((key) => !keys.includes(key)) ||
    Object.values(Object.getOwnPropertyDescriptors(raw)).some(
      (p) => p.get || p.set,
    )
  )
    throw new IntakeError("INVALID_INPUT");
}
function bridge(
  rawOptions: ModelDomainBridgeOptions,
  realm: "synthetic" | "reviewed",
): ModelDomainPorts {
  const options: ModelDomainBridgeOptions = Object.freeze({
    ...rawOptions,
    templates: Object.freeze({ ...rawOptions.templates }),
    outputTokens: Object.freeze({ ...rawOptions.outputTokens }),
    execution: Object.freeze({ ...rawOptions.execution }),
    learningEgress: Object.freeze({
      authorize: rawOptions.learningEgress.authorize.bind(
        rawOptions.learningEgress,
      ),
    }),
    learningValidator: Object.freeze({
      validate: rawOptions.learningValidator.validate.bind(
        rawOptions.learningValidator,
      ),
    }),
  });
  assertModelProofAuthority(options.authority, realm);
  if (options.syntheticLegacyLearning && realm !== "synthetic")
    throw new IntakeError("MODEL_DISABLED", 503);
  if (
    !Number.isSafeInteger(options.maxDomainBytes) ||
    options.maxDomainBytes < 1 ||
    options.maxDomainBytes > 256000 ||
    !Number.isSafeInteger(options.permitTtlMs) ||
    options.permitTtlMs < 1 ||
    options.permitTtlMs > 150000 ||
    ![options.outputTokens.intake, options.outputTokens.learning].every(
      (n) => Number.isSafeInteger(n) && n >= 1 && n <= 8192,
    )
  )
    throw new IntakeError("MODEL_DISABLED", 503);
  const now = options.execution.now ?? Date.now;
  const contexts = new WeakMap<PreparedModelRequest, DomainContext>();
  const bounded = (value: unknown): string => {
    const text = JSON.stringify(value);
    if (new TextEncoder().encode(text).length > options.maxDomainBytes)
      throw new IntakeError("INVALID_INPUT", 422, false, "request_bytes");
    return text;
  };
  const contextFor = (request: PreparedModelRequest): DomainContext => {
    const context = contexts.get(request);
    if (!context) throw new IntakeError("MODEL_DISABLED", 503);
    return context;
  };
  const executor = (
    realm === "reviewed" ? createModelExecutor : createSyntheticModelExecutor
  )({
    ...options.execution,
    async revalidate(prepared, actor, signal) {
      const context = contextFor(prepared);
      const active = () => {
        if (
          signal?.aborted ||
          (context.kind === "learning" && context.signal?.aborted)
        )
          throw new IntakeError("UNAVAILABLE", 503, true);
      };
      active();
      if ((await requestHash(actor)) !== context.actorHash)
        throw new IntakeError("FORBIDDEN", 403);
      await options.revalidatePrepared(prepared, actor, signal);
      active();
      if (context.kind === "intake") {
        if (context.input.signal?.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        const { signal, ...wire } = context.input;
        await options.authorizeIntake(
          { ...context.resolved },
          { ...structuredClone(wire), signal },
        );
      } else {
        if (context.signal?.aborted)
          throw new LearningError("GRADE_UNCERTAIN", 503);
        await context.authorize(signal);
        active();
        const { actor, ...wire } = context.input;
        await options.learningEgress.authorize(
          {
            ...structuredClone(wire),
            actor,
          },
          signal,
        );
        active();
      }
    },
    cachePurpose(prepared) {
      const context = contextFor(prepared);
      if (context.kind === "learning") {
        const { understanding, guided } = context.input;
        if (understanding)
          return understanding.checkPrompt
            ? "understanding_check"
            : "understanding";
        return guided ? "guided" : "recall";
      }
      if (context.transcription) return "scan";
      if (context.input.archivedOcrRevisionId) return "archived_ocr";
      if (context.input.generationIntent === "recall_questions")
        return "recall_questions";
      return context.resolved.image || context.resolved.images
        ? "intake_visual"
        : "intake_text";
    },
    isImageUpload(prepared) {
      const context = contextFor(prepared);
      return (
        context.kind === "intake" &&
        !!(context.resolved.image || context.resolved.derivedStill) &&
        context.input.document?.sourceUnit === "image" &&
        !context.input.archivedOcrRevisionId &&
        !context.input.generationIntent &&
        !context.input.visualBatch
      );
    },
    isScanBatch(prepared) {
      const context = contextFor(prepared);
      return (
        context.kind === "intake" &&
        context.resolved.visualBatch === true &&
        !!context.input.visualBatch &&
        !context.input.archivedOcrRevisionId &&
        context.input.document?.mediaType === "application/pdf" &&
        context.input.extractedPages.every((page) => !page.text.trim())
      );
    },
    async validateOutput(output, prepared) {
      const context = contextFor(prepared);
      if (context.kind === "intake")
        return context.transcription
          ? validateTranscription(output, context.input)
          : context.input.generationIntent === "recall_questions"
          ? validateRecallQuestionsDraft(output, context.input)
          : context.resolved.image || context.resolved.images
            ? validateScanDraft(output, context.input)
            : draftValidator.validate(output, context.input);
      const strict = await strictGradeValidator.validate(
        bindGradeSources(output, context.input),
        context.input,
      );
      const semantic = await options.learningValidator.validate(
        strict,
        context.input,
      );
      return strictGradeValidator.validate(semantic, context.input);
    },
  });
  assertModelExecutor(executor, realm, true);
  const send = async (
    prepared: PreparedModelRequest,
    signal?: AbortSignal,
    recoveryOnly = false,
  ) => {
    assertModelExecutor(executor, realm);
    const quote = quoteModelRequest(
      prepared,
      now(),
      options.execution.externalAccounting,
    );
    if (quote.realm !== realm) throw new IntakeError("MODEL_DISABLED", 503);
    const permit = issueModelExecutionPermit(
      quote,
      new Date(now() + options.permitTtlMs).toISOString(),
      now(),
    );
    return executor.execute(prepared, quote, permit, {
      signal,
      capturedOnly: recoveryOnly,
      recoveryOnly,
    });
  };
  const draftProvider = Object.freeze({
    provider: modelProofProvider(options.authority),
    mode:
      realm === "reviewed"
        ? ("approved_live" as const)
        : ("synthetic" as const),
    async classify(raw: DraftInput, capturedOnly = false) {
      // Capture-only recovery can refer to a previously sent request even
      // when source authorization or preparation fails before the store read.
      let executionEntered = capturedOnly;
      let executorInvoked = false;
      let recallOperation = false;
      try {
        // Do not infer a prior operation was unsent from malformed or
        // unpreparable input. Inspect only an own data property, never a getter.
        if (
          raw &&
          typeof raw === "object" &&
          Object.getOwnPropertyDescriptor(raw, "generationIntent")?.value ===
            "recall_questions"
        ) {
          recallOperation = true;
          executionEntered = true;
        }
        dataRecord(raw, [
          "intakeId",
          "extractedPages",
          "document",
          "generateExercises",
          "generationIntent",
          "textBatch",
          "visualBatch",
          "archivedOcrRevisionId",
          "courses",
          "signal",
          "operationId",
        ]);
        const { signal, ...wire } = raw;
        const input = parse(intakeSchema, wire);
        // A recalled operation may already have reached the provider in an
        // earlier worker. Until the executor proves otherwise, no local
        // preparation error can establish that the operation was not sent.
        const alignedRecall =
          input.generationIntent === "recall_questions" &&
          modelProofProvider(options.authority) === "openai";
        if (alignedRecall) executionEntered = true;
        validateDraftInput(input);
        if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
        const resolved = Object.freeze({
          ...(await options.resolveIntake(
            structuredClone(input),
            capturedOnly,
            signal,
          )),
        });
        account(resolved.actor, "own:uploads:write");
        if (
          !uuid.safeParse(resolved.attemptId).success ||
          resolved.operationId !== input.operationId ||
          !sha256.safeParse(resolved.originalSha256).success ||
          (resolved.automaticAuthorizationHash !== undefined &&
            !sha256.safeParse(resolved.automaticAuthorizationHash).success) ||
          (resolved.questionRunnerHash !== undefined &&
            !sha256.safeParse(resolved.questionRunnerHash).success) ||
          (resolved.generateExercises ?? true) !==
            (input.generateExercises ?? true) ||
          (resolved.committedQuestionGeneration === true) !==
            (input.generationIntent === "recall_questions")
        )
          throw new IntakeError("FORBIDDEN", 403);
        const actorHash = await requestHash(resolved.actor);
        const upstream =
          resolved.upstreamOcr &&
          resolveVerifiedOcrSource(resolved.upstreamOcr);
        const committedQuestions =
          resolved.committedQuestionGeneration === true;
        if ((resolved.visualBatch === true) !== Boolean(input.visualBatch))
          throw new IntakeError("FORBIDDEN", 403);
        if (
          committedQuestions &&
          (resolved.image || resolved.images || resolved.upstreamOcr)
        )
          throw new IntakeError("INVALID_INPUT");
        if (
          !committedQuestions &&
          input.document?.visualPageCount !== undefined &&
          !resolved.images
        )
          throw new IntakeError("INVALID_INPUT");
        if (
          input.document?.sourceUnit === "image" &&
          !committedQuestions &&
          !resolved.image &&
          !(resolved.derivedStill && resolved.images?.length === 1) &&
          (!upstream ||
            upstream.realm !== realm ||
            input.extractedPages.length !== 1 ||
            input.extractedPages[0].text !== upstream.text ||
            resolved.originalSha256 !== upstream.originalSha256)
        )
          throw new IntakeError("INVALID_INPUT");
        if (input.document?.sourceUnit !== "image" && resolved.upstreamOcr)
          throw new IntakeError("INVALID_INPUT");
        if (
          resolved.derivedStill &&
          (!resolved.images || resolved.image || resolved.upstreamOcr)
        )
          throw new IntakeError("INVALID_INPUT");
        if (
          resolved.images &&
          (resolved.image ||
            resolved.upstreamOcr ||
            (resolved.derivedStill
              ? input.document?.sourceUnit !== "image" ||
                !["image/png", "image/jpeg"].includes(
                  input.document.mediaType,
                ) ||
                resolved.images.length !== 1 ||
                input.document.visualPageCount !== undefined
              : input.document?.mediaType !== "application/pdf" ||
                (input.visualBatch
                  ? resolved.images.length !== input.extractedPages.length ||
                    resolved.images.length < 1 ||
                    resolved.images.length > (input.visualBatch.ocrPagesPerBatch ?? 2) ||
                    (!!input.visualBatch.ocrPagesPerBatch &&
                      (!options.templates.scanText ||
                        input.extractedPages.some((page) => page.text.trim())))
                  : input.document.visualPageCount !== resolved.images.length ||
                    input.document.visualPageCount !==
                      Math.min(input.document.unitCount ?? 0, 8))))
        )
          throw new IntakeError("INVALID_INPUT");
        if (
          resolved.image &&
          (input.document?.sourceUnit !== "image" ||
            input.document.mediaType !== resolved.image.mediaType ||
            upstream)
        )
          throw new IntakeError("INVALID_INPUT");
        // Domain metadata must be serialized too; the OCR token proves the actual
        // extracted page, while its immutable capture hash is bound in this body.
        const ocr = upstream
          ? { upstreamOcrCaptureSha256: upstream.captureHash }
          : {};
        const sourceText = bounded({
          ...intakePrompt(input, actorHash),
          ...ocr,
        });
        const baseTemplateId =
          input.generationIntent === "recall_questions"
            ? options.templates.intakeRecall
            : input.generateExercises === false
              ? options.templates.intakeNoExercises
              : options.templates.intake;
        const imageRequest = Boolean(resolved.image || resolved.images);
        const visualTemplateId = imageRequest
          ? input.generationIntent === "recall_questions"
            ? undefined
            : input.generateExercises === false
              ? options.templates.intakeNoExercisesVisual
              : options.templates.intakeVisual
          : undefined;
        const templateId = visualTemplateId || baseTemplateId;
        if (!templateId) throw new IntakeError("MODEL_DISABLED", 503);
        const evidenceKinds =
          input.generateExercises === false
            ? "classification/task evidence"
            : "classification/task evidence and recall question source";
        // Only server-resolved consent selects this branch; executor revalidation
        // verifies the same authorization hash before send and result disclosure.
        const reviewInstruction = resolved.automaticAuthorizationHash
          ? "The system retains an AI-recognized, not-human-verified source marker. Use draft.warnings only for actual OCR or classification ambiguity; do not add a generic review warning merely because the upload is automatic or an image. Preserve every real uncertainty: do not suppress warnings or inflate classification confidence."
          : "Recognition requires user review.";
        const requestInput: ModelRequestInput = {
          actor: resolved.actor,
          purpose: "intake_draft",
          operationId: resolved.operationId,
          attemptId: resolved.attemptId,
          resource: { kind: "intake", id: input.intakeId },
          templateId,
          maxOutputTokens:
            input.generationIntent === "recall_questions"
              ? Math.min(options.outputTokens.intake, RECALL_OUTPUT_LIMIT)
              : options.outputTokens.intake,
          source:
            resolved.image || resolved.images
              ? {
                  ...(resolved.image
                    ? { kind: "image" as const, ...resolved.image }
                    : { kind: "images" as const, images: resolved.images! }),
                  text:
                    sourceText +
                    (resolved.images && !resolved.derivedStill
                      ? `\nRead the attached pages in order. Return {"visualPages":[{"page":<original page number>,"unit":"page","text":"recognized text"},...],"draft":<draft JSON>}. visualPages must be a JSON array, one object for each original page number ${input.extractedPages
                          .slice(0, resolved.images.length)
                          .map((page) => page.page)
                          .join(
                            ", ",
                          )}; do not omit it or return a string, map, or null. Blank pages may have empty text. For each page with nonempty extractedPages text, use that supplied text for evidence; use visualPages text only where the supplied page text is empty. Quote the appropriate page text literally. Every ${evidenceKinds} must include unit "page". ${reviewInstruction}`
                      : `\nRead the attached image. Return {"visualPages":[{"page":1,"unit":"image","text":"recognized text"}],"draft":<draft JSON>}. visualPages must be a JSON array with that one object, not a string, map, or null. Draft evidence must quote visualPages text literally. Every ${evidenceKinds} must include unit "image", never omit unit or use "page". ${reviewInstruction}`),
                  originalSha256: resolved.originalSha256,
                }
              : {
                  kind: "text",
                  text: sourceText,
                  originalSha256: resolved.originalSha256,
                },
        };
        let previous: string | null;
        const deadline = AbortSignal.timeout(
          options.execution.intakeTimeoutMs ??
            options.execution.timeoutMs ??
            15000,
        );
        const readSignal = signal
          ? AbortSignal.any([signal, deadline])
          : deadline;
        let stopRead: (() => void) | undefined;
        try {
          const stopped = new Promise<never>((_resolve, reject) => {
            stopRead = () => reject(new IntakeError("UNAVAILABLE", 503, true));
            readSignal.addEventListener("abort", stopRead, { once: true });
            if (readSignal.aborted) stopRead();
          });
          previous = await Promise.race([
            options.execution.store.read(
              `execution.${account(resolved.actor)}.${resolved.operationId}`,
            ),
            stopped,
          ]);
        } catch (error) {
          executionEntered = true;
          throw error;
        } finally {
          if (stopRead) readSignal.removeEventListener("abort", stopRead);
        }
        let priorHash: unknown;
        let completedCapture:
          { state?: string; requestHash?: unknown } | undefined;
        if (previous !== null) {
          executionEntered = true;
          if (previous.length <= 600000) {
            try {
              completedCapture = JSON.parse(previous) as {
                state?: string;
                requestHash?: unknown;
              };
              priorHash = completedCapture.requestHash;
            } catch {
              /* fail closed */
            }
          }
        }
        if (capturedOnly && completedCapture?.state === "complete") {
          const recovered = await recoverCompletedIntakeCapture(
            executor,
            resolved.actor,
            {
              ownerId: account(resolved.actor),
              intakeId: input.intakeId,
              operationId: resolved.operationId,
              originalSha256: resolved.originalSha256,
            },
          );
          executorInvoked = true;
          if (input.generationIntent === "recall_questions")
            return restoreValidatedRecallReceipt(recovered.output, input);
          if (resolved.image || resolved.images)
            return validateScanDraft(recovered.output, input);
          return draftValidator.validate(recovered.output, input);
        }
        // Only rebuild earlier bytes when a durable record exists. Never
        // dispatch a fallback request to test which format the provider saw.
        const previousText =
          previous === null
            ? null
            : bounded({
                domain: "unnc-intake-model-v1",
                actorHash,
                ...input,
                ...ocr,
              });
        const legacyTemplate =
          input.generationIntent === "recall_questions"
            ? options.templates.intakeRecallLegacy
            : input.generateExercises === false
              ? undefined
              : options.templates.intakeLegacy;
        // A new image request without its visual template must not send the
        // bare-draft system prompt beside the visual user wrapper. A stored
        // operation may still match the template hash it already sent.
        if (imageRequest && !visualTemplateId && previous === null)
          throw new IntakeError("MODEL_DISABLED", 503);
        // New scans use only the current transcription contract. For an
        // existing operation the stored request hash alone selects its body.
        const scanTemplate =
          resolved.images &&
          !input.archivedOcrRevisionId &&
          input.document?.mediaType === "application/pdf" &&
          (resolved.visualBatch || resolved.images.length === input.extractedPages.length) &&
          input.extractedPages.every((page) => !page.text.trim())
            ? options.templates.scanText
            : undefined;
        const scanHash = scanTemplate
          ? await requestHash(sourceText)
          : undefined;
        const previousScanHash =
          scanTemplate && previousText !== null
            ? await requestHash(previousText)
            : undefined;
        const scanSource =
          scanTemplate && requestInput.source.kind === "images"
            ? {
                ...requestInput.source,
                text: bounded({
                  domain: "unnc-scan-transcription-v1",
                  inputHash: scanHash,
                  pages: input.extractedPages.map((page) => page.page),
                }),
              }
            : undefined;
        const plainTemplate = scanSource && options.templates.scanPlain;
        const plainSource =
          plainTemplate && scanSource
            ? {
                ...scanSource,
                text: bounded({
                  domain: "unnc-scan-transcription-v3",
                  markers: input.extractedPages.map(
                    ({ page }) => `[PAGE ${page}]`,
                  ),
                  inputHash: scanHash,
                }),
              }
            : undefined;
        const templateIds = [plainTemplate ?? scanTemplate ?? templateId];
        if (previous !== null) {
          if (scanTemplate) {
            if (plainTemplate) templateIds.push(scanTemplate);
            if (options.templates.scanTextLegacy)
              templateIds.push(options.templates.scanTextLegacy);
            templateIds.push(templateId);
          }
          if (
            baseTemplateId &&
            baseTemplateId !== templateId &&
            !templateIds.includes(baseTemplateId)
          )
            templateIds.push(baseTemplateId);
          if (legacyTemplate && !templateIds.includes(legacyTemplate))
            templateIds.push(legacyTemplate);
        }
        let prepared: PreparedModelRequest | undefined;
        let transcription = false;
        // Only a pre-existing operation can match its old 4096-token request.
        // No fallback send: requestHash must match the durable attempt exactly.
        const limits = [requestInput.maxOutputTokens];
        if (
          previous !== null &&
          input.generationIntent === "recall_questions" &&
          requestInput.maxOutputTokens > 4096
        )
          limits.push(4096);
        for (const candidateTemplate of templateIds) {
          transcription =
            !!scanSource &&
            (candidateTemplate === plainTemplate ||
              candidateTemplate === scanTemplate ||
              candidateTemplate === options.templates.scanTextLegacy);
          const plain = candidateTemplate === plainTemplate && plainSource;
          const source =
            plain || (transcription ? scanSource! : requestInput.source);
          const guide = replyGuide(
            plain ? "plain" : transcription ? "scan" :
            resolved.image || resolved.derivedStill ? "image" :
            resolved.images ? "pages" : intakeGuide(input),
          );
          const original = source.text!;
          const guided = imageRequest && !transcription
            ? appendVisualGuide(original, guide)
            : guidedSource(original, guide, options.maxDomainBytes);
          const sources = [{ ...source, text: guided }];
          // Preparation can exceed the wire limit after JSON escaping. Try
          // the existing source locally before any reservation or transport.
          if (guided !== original) sources.push({ ...source, text: original });
          if (previousText !== null) {
            const text = transcription
              ? bounded({
                  domain: plain
                    ? "unnc-scan-transcription-v3"
                    : "unnc-scan-transcription-v1",
                  inputHash: previousScanHash,
                  ...(plain
                    ? {
                        markers: input.extractedPages.map(
                          ({ page }) => `[PAGE ${page}]`,
                        ),
                      }
                    : { pages: input.extractedPages.map(({ page }) => page) }),
                })
              : previousText + (source.text ?? "").slice(sourceText.length);
            sources.push({ ...source, text });
          }
          const candidates = sources.flatMap((source) =>
            limits.flatMap((maxOutputTokens) =>
              (alignedRecall && previous !== null
                ? [false, true]
                : [false]
              ).map((legacyReasoning) => ({
                source,
                maxOutputTokens,
                legacyReasoning,
              })),
            ),
          );
          for (const {
            source,
            maxOutputTokens,
            legacyReasoning,
          } of candidates) {
            let candidate: PreparedModelRequest;
            try {
              candidate = await prepareModelRequest(
                options.authority,
                {
                  ...requestInput,
                  maxOutputTokens,
                  source,
                  templateId: candidateTemplate,
                  ...(legacyReasoning
                    ? { legacyRecallReasoning: true as const }
                    : {}),
                },
                now(),
              );
            } catch (error) {
              if (
                error instanceof IntakeError &&
                error.failureReason === "request_bytes"
              )
                continue;
              throw error;
            }
            if (previous === null || candidate.requestHash === priorHash) {
              prepared = candidate;
              break;
            }
          }
          if (prepared) break;
        }
        if (!prepared)
          throw new IntakeError(
            previous === null ? "UNAVAILABLE" : "IDEMPOTENCY_CONFLICT",
            previous === null ? 503 : 409,
            previous === null,
          );
        contexts.set(prepared, {
          kind: "intake",
          transcription,
          input: { ...input, signal },
          resolved,
          actorHash,
        });
        executionEntered = true;
        executorInvoked = true;
        const storeDb = budgetStoreDatabase(options.execution.store);
        const useDurableSlot =
          resolved.automaticAuthorizationHash &&
          input.generationIntent !== "recall_questions" &&
          (storeDb
            ? await parallelIntakeReady(storeDb)
            : parallelIntakeRolloutReady());
        const receipt = useDurableSlot
          ? await withDurableScanBatchSlot(
              options.execution.store,
              {
                ownerId: account(resolved.actor),
                intakeId: input.intakeId,
                operationId: resolved.operationId,
                attemptId: resolved.attemptId,
              },
              capturedOnly,
              () => send(prepared, signal, capturedOnly),
              (error) => consumeSettledIntakeFailure(error, executor, prepared),
              !input.textBatch && !input.visualBatch,
            )
          : await send(prepared, signal, capturedOnly);
        const captured = JSON.parse(receipt.capture.rawResponse) as {
          choices?: { finish_reason?: unknown }[];
        };
        const limited = captured.choices?.[0]?.finish_reason === "length";
        if (input.generationIntent === "recall_questions") {
          const output = await restoreValidatedRecallReceipt(
            receipt.output,
            input,
          );
          if (limited) markLimitedRecallOutput(output);
          return output;
        }
        if (resolved.image || resolved.images) {
          const output = await validateScanDraft(receipt.output, input);
          if (limited)
            output.draft.warnings = withOptionalRecallWarning(
              output.draft.warnings,
              MODEL_LENGTH_WARNING,
            );
          return output;
        }
        const output = await draftValidator.validate(receipt.output, input);
        if (limited)
          output.warnings = withOptionalRecallWarning(
            output.warnings,
            MODEL_LENGTH_WARNING,
          );
        return output;
      } catch (error) {
        // A resumed operation may already have sent. A pre-executor failure
        // cannot issue an unsent proof for it; retain executor proofs as-is.
        if (
          recallOperation &&
          executionEntered &&
          error instanceof IntakeError &&
          error.code === "IDEMPOTENCY_CONFLICT"
        )
          throw new IntakeError("UNAVAILABLE", 503, true);
        if (
          executionEntered &&
          !executorInvoked &&
          error instanceof ModelNotSentError
        )
          throw new IntakeError("UNAVAILABLE", 503, true);
        if (executionEntered) throw error;
        if (error instanceof IntakeError)
          throw new ModelNotSentError(
            error.code,
            error.status,
            error.code !== "INVALID_INPUT",
            error.failureReason,
          );
        throw new ModelNotSentError();
      }
    },
    recoverCaptured(raw: DraftInput) {
      return this.classify(raw, true);
    },
  });
  const learningModel: LearningModelPort = Object.freeze({
    enabled: true,
    async grade(
      raw: LearningModelRequest,
      signal?: AbortSignal,
      authorizeExecution?: (signal?: AbortSignal) => Promise<void>,
      control?: { recoveryOnly: boolean },
    ): Promise<ValidatedGrade> {
      // Only failures before entering the executor are proven unsent. Once
      // send() is entered, retain its typed outcomes and conservative UNKNOWN.
      let executionEntered = false;
      try {
        dataRecord(raw, [
          "actor",
          "sessionId",
          "operationId",
          "attemptId",
          "requestHash",
          "source",
          "answers",
          "guided",
          "understanding",
        ]);
        account(raw.actor, "own:learning:grade");
        if (!authorizeExecution || signal?.aborted)
          throw new LearningError("UNAVAILABLE", 503);
        const { actor, ...wire } = raw;
        const validated = parse(learningSchema, wire);
        // Scheduling metadata is not needed for grading. Validate it at the
        // boundary, then keep it out of the model payload and prompt.
        const parsed = {
          ...validated,
          answers: validated.answers.map(
            ({ condition: _condition, ...answer }) => {
              void _condition;
              return answer;
            },
          ),
        };
        // Authorization must compare the exact saved answer, including condition.
        // Only the provider-facing serialized copy above removes that field.
        const input: LearningModelRequest = { ...validated, actor };
        await assertLearningSourceText(
          input.source.questions,
          realm === "reviewed",
        );
        if (
          (await learningModelHash(input)) !== input.requestHash ||
          (await learningSourceFingerprint(
            input.source.selection,
            input.source.questions,
            input.source.qualificationRevision ?? null,
          )) !== input.source.fingerprint ||
          new Set(input.answers.map((a) => a.answerId)).size !==
            input.answers.length ||
          input.answers.some(
            (a) =>
              !input.source.questions.some(
                (q) => q.questionId === a.questionId,
              ),
          )
        )
          throw new LearningError("INVALID_INPUT", 400);
        const actorHash = await requestHash(actor);
        const legacyText = () =>
          bounded({
            domain: "unnc-learning-model-v1",
            actorHash,
            ...parsed,
          });
        const { source: stableSource, ...dynamicFields } = parsed;
        const sourceFirstText = () =>
          bounded({
            domain: "unnc-learning-model-v1",
            source: stableSource,
            actorHash,
            ...dynamicFields,
          });
        // Delivery IDs stay in the server-side request binding. The provider
        // only needs the current answer and question IDs to map feedback.
        // Keep source evidence and tutoring context before student responses.
        const { questions, ...sourceMetadata } = stableSource;
        const { guided, understanding, answers } = parsed;
        // The initial help request (including any prior thread) is already
        // the exact answer text. For an understanding check, retain BOTH the
        // original question and the current answer, even if they look similar.
        const repeatedHelp =
          understanding &&
          !understanding.checkPrompt &&
          answers.length === 1 &&
          answers[0].text === understanding.question;
        const prompt = bounded({
          domain: "unnc-learning-model-v1",
          source: { questions, ...sourceMetadata },
          actorHash,
          guided: guidedPrompt(guided, Boolean(answers[0]?.guidedSubmission)),
          understanding: understanding && {
            excerpt: understanding.excerpt,
            question: repeatedHelp ? undefined : understanding.question,
            checkPrompt: understanding.checkPrompt,
          },
          answers: answers.map(
            ({ questionId, text, kind, answerId, savedAt, grade }) => ({
              questionId,
              text,
              kind,
              answerId,
              savedAt,
              grade,
            }),
          ),
        });
        const requestInput = {
          actor,
          purpose: "private_learning_grade" as const,
          domainBinding: {
            requestHash: input.requestHash,
            sourceFingerprint: input.source.fingerprint,
          },
          operationId: input.operationId,
          attemptId: input.attemptId,
          resource: { kind: "learning_session" as const, id: input.sessionId },
          templateId: options.templates.learning,
          maxOutputTokens: gradeOutputTokens(
            input.answers.length,
            options.outputTokens.learning,
          ),
          source: {
            kind: "text" as const,
            text: prompt,
            originalSha256: input.source.fingerprint,
          },
        };
        // A prior operation can only be resumed using its original full request.
        // Never infer an unsent request when this read fails or its hash is unknown.
        let previous: string | null;
        const deadline = AbortSignal.timeout(
          options.execution.learningPreflightTimeoutMs ??
            options.execution.timeoutMs ??
            15000,
        );
        const readSignal = signal
          ? AbortSignal.any([signal, deadline])
          : deadline;
        let stopRead: (() => void) | undefined;
        try {
          const stopped = new Promise<never>((_resolve, reject) => {
            stopRead = () => reject(new IntakeError("UNAVAILABLE", 503, true));
            readSignal.addEventListener("abort", stopRead, { once: true });
            if (readSignal.aborted) stopRead();
          });
          previous = await Promise.race([
            options.execution.store.read(
              `execution.${account(actor)}.${input.operationId}`,
            ),
            stopped,
          ]);
        } catch (error) {
          executionEntered = true;
          throw error;
        } finally {
          if (stopRead) readSignal.removeEventListener("abort", stopRead);
        }
        let priorHash: unknown;
        if (previous !== null) {
          executionEntered = true;
          if (previous.length <= 600000) {
            try {
              priorHash = JSON.parse(previous).requestHash;
            } catch {
              /* fail closed */
            }
          }
        }
        const structuredEligible =
          modelProofProvider(options.authority) === "openai" &&
          !input.guided &&
          !input.understanding;
        // Serialize legacy bodies lazily. They can exceed the byte cap even
        // when the current body fits and matches a completed receipt.
        const currentText = () => guidedSource(
          prompt,
          replyGuide(understanding ? (understanding.checkPrompt ? "check" : "explain") :
            guided ? "guided" : "grade"),
          options.maxDomainBytes,
        );
        const texts =
          previous === null
            ? options.syntheticLegacyLearning ? [legacyText] : [currentText, () => prompt]
            : [currentText, () => prompt, sourceFirstText, legacyText];
        // Select a historical body only by hash. A stored tutoring job
        // may predate the dedicated system prompt: recover by its exact hash.
        const tutoring = input.understanding && options.templates.understanding;
        const templates =
          previous === null
            ? [tutoring ?? options.templates.learning]
            : [
                ...(tutoring ? [tutoring] : []),
                options.templates.learning,
                ...(options.templates.learningLegacy
                  ? [options.templates.learningLegacy]
                  : []),
              ];
        let prepared: PreparedModelRequest | undefined;
        for (const serialize of texts) {
          const candidateText = serialize();
          for (const templateId of templates) {
            for (const structured of structuredEligible &&
            !options.syntheticLegacyLearning
              ? [true, false]
              : [false]) {
              let candidate: PreparedModelRequest;
              try {
                candidate = await prepareModelRequest(
                  options.authority,
                  {
                    ...requestInput,
                    templateId,
                    source: { ...requestInput.source, text: candidateText },
                    ...(structured
                      ? {
                          structuredRecallPairs: input.answers.map(
                            ({ answerId, questionId }) => ({
                              answerId,
                              questionId,
                            }),
                          ),
                        }
                      : {}),
                  },
                  now(),
                );
              } catch (error) {
                if (
                  error instanceof IntakeError &&
                  error.failureReason === "request_bytes"
                )
                  continue;
                throw error;
              }
              if (previous === null || candidate.requestHash === priorHash) {
                prepared = candidate;
                break;
              }
            }
            if (prepared) break;
          }
          if (prepared) break;
        }
        if (!prepared)
          throw new IntakeError(
            previous === null ? "UNAVAILABLE" : "IDEMPOTENCY_CONFLICT",
            previous === null ? 503 : 409,
            previous === null,
          );
        contexts.set(prepared, {
          kind: "learning",
          input,
          authorize: authorizeExecution,
          signal,
          actorHash,
        });
        executionEntered = true;
        const receipt = await send(
          prepared,
          signal,
          control?.recoveryOnly,
        ).catch((error) => {
          if (error instanceof ModelNotSentError)
            throw new LearningModelFailure("not_sent");
          const reported = consumeReportedModelFailure(
            error,
            executor,
            prepared,
          );
          if (reported)
            throw new LearningModelFailure(
              "reported",
              reported.code,
              reported.status,
            );
          throw error;
        });
        return strictGradeValidator.validate(receipt.output, input);
      } catch (error) {
        if (executionEntered) throw error;
        if (error instanceof LearningError)
          throw new LearningModelFailure("not_sent", error.code, error.status);
        if (error instanceof IntakeError) {
          const code =
            (
              [
                "INVALID_INPUT",
                "FORBIDDEN",
                "MODEL_DISABLED",
                "UNAVAILABLE",
                "SOURCE_UNAVAILABLE",
              ] as const
            ).find((code) => code === error.code) ?? "UNAVAILABLE";
          throw new LearningModelFailure("not_sent", code, error.status);
        }
        throw new LearningModelFailure("not_sent");
      }
    },
    async recover(
      raw: LearningModelRequest,
      signal: AbortSignal,
      authorizeExecution: (signal?: AbortSignal) => Promise<void>,
    ) {
      return learningModel.grade(raw, signal, authorizeExecution, {
        recoveryOnly: true,
      });
    },
  });
  const pair = Object.freeze({ draftProvider, learningModel, executor });
  ports.set(pair, {
    realm,
    executor,
    draftProvider,
    learningModel,
    authority: options.authority,
    contexts,
    config: Object.freeze({
      templates: Object.freeze({ ...options.templates }),
      outputTokens: Object.freeze({ ...options.outputTokens }),
      maxDomainBytes: options.maxDomainBytes,
      permitTtlMs: options.permitTtlMs,
    }),
  });
  return pair;
}
export const createModelDomainBridges = (options: ModelDomainBridgeOptions) =>
  bridge(options, "reviewed");
export const createSyntheticModelDomainBridges = (
  options: ModelDomainBridgeOptions,
) => bridge(options, "synthetic");
export function assertModelDomainPorts(
  pair: ModelDomainPorts,
  realm: "reviewed" | "synthetic",
): void {
  const registered = ports.get(pair);
  if (
    !registered ||
    registered.realm !== realm ||
    registered.executor !== pair.executor ||
    registered.draftProvider !== pair.draftProvider ||
    registered.learningModel !== pair.learningModel
  )
    throw new IntakeError("MODEL_DISABLED", 503);
  assertModelExecutor(pair.executor, realm, true);
}
export function bindReviewedIntakeRecovery(
  wrapper: DraftProviderPort,
  pair: ModelDomainPorts,
  checkMaintenance: () => Promise<void>,
) {
  assertModelDomainPorts(pair, "reviewed");
  if (wrapper.mode !== "approved_live" || !pair.draftProvider.recoverCaptured)
    throw new IntakeError("MODEL_DISABLED", 503);
  reviewedCaptureRecoveries.set(wrapper, async (input) => {
    await checkMaintenance();
    const output = await pair.draftProvider.recoverCaptured!(input);
    await checkMaintenance();
    return output;
  });
  reviewedSettledScanRecoveries.set(wrapper, async (identity, actor) => {
    await checkMaintenance();
    const code = await recoverSettledIntakeScanSlot(
      pair.executor,
      actor,
      identity,
    );
    await checkMaintenance();
    return code;
  });
  reviewedTextPlanners.set(wrapper, async (input, actor, originalSha256) => {
    await checkMaintenance();
    return planIntakeTextBatches(pair, input, actor, originalSha256);
  });
}
export async function planIntakeTextBatches(
  pair: ModelDomainPorts,
  input: DraftInput,
  actor: TrustedPrincipal,
  originalSha256: string,
  now = Date.now(),
) {
  const registered = ports.get(pair);
  if (!registered) throw new IntakeError("MODEL_DISABLED", 503);
  assertModelDomainPorts(pair, registered.realm);
  account(actor, "own:uploads:write");
  if (
    !input.operationId ||
    !sha256.safeParse(originalSha256).success ||
    input.document?.visualPageCount !== undefined ||
    input.document?.sourceUnit === "image"
  )
    throw new IntakeError("INVALID_INPUT", 422);
  const actorHash = await requestHash(actor);
  const templateId =
    input.generationIntent === "recall_questions"
      ? registered.config.templates.intakeRecall
      : input.generateExercises === false
        ? registered.config.templates.intakeNoExercises
        : registered.config.templates.intake;
  if (!templateId) throw new IntakeError("MODEL_DISABLED", 503);
  const maxOutputTokens =
    input.generationIntent === "recall_questions"
      ? Math.min(registered.config.outputTokens.intake, RECALL_OUTPUT_LIMIT)
      : registered.config.outputTokens.intake;
  const parentOperationId = input.operationId;
  const { signal: _signal, ...wire } = input;
  return planSourceBatches(
    input.extractedPages,
    {
      maxCharacters: 160_000,
      maxEncodedBytes: Math.min(256_000, registered.config.maxDomainBytes),
      maxBatches: 5000,
    },
    (slices) => {
      const candidate = intakeSchema.parse({
        ...wire,
        extractedPages: slices.map(({ page, unit, text }) => ({
          page,
          ...(unit ? { unit } : {}),
          text,
        })),
        textBatch: { parentOperationId, index: 4999 },
        operationId: "00000000-0000-4000-8000-000000000000",
      });
      const sourceText = JSON.stringify(intakePrompt(candidate, actorHash));
      return previewTextModelBody(
        registered.authority,
        {
          templateId,
          purpose: "intake_draft",
          maxOutputTokens,
          text: guidedSource(sourceText, replyGuide(intakeGuide(candidate)), registered.config.maxDomainBytes),
          originalSha256,
        },
        now,
      );
    },
  );
}
export function planReviewedIntakeTextBatches(
  provider: DraftProviderPort,
  input: DraftInput,
  actor: TrustedPrincipal,
  originalSha256: string,
) {
  const plan = reviewedTextPlanners.get(provider);
  if (!plan) throw new IntakeError("MODEL_DISABLED", 503);
  return plan(input, actor, originalSha256);
}
export function hasReviewedIntakeRecovery(
  provider: DraftProviderPort,
): boolean {
  return (
    reviewedCaptureRecoveries.has(provider) ||
    (provider.mode === "synthetic" &&
      typeof provider.recoverCaptured === "function")
  );
}
export function recoverReviewedIntakeCapture(
  provider: DraftProviderPort,
  input: DraftInput,
): Promise<unknown> {
  const recover =
    reviewedCaptureRecoveries.get(provider) ??
    (provider.mode === "synthetic" ? provider.recoverCaptured : undefined);
  if (!recover) throw new IntakeError("MODEL_DISABLED", 503);
  return recover(input);
}
export function recoverReviewedSettledScan(
  provider: DraftProviderPort,
  identity: DurableScanOperationIdentity,
  actor: TrustedPrincipal,
): ReturnType<typeof recoverSettledIntakeScanSlot> {
  const recover = reviewedSettledScanRecoveries.get(provider);
  if (!recover) throw new IntakeError("MODEL_DISABLED", 503);
  return recover(identity, actor);
}
export async function modelDomainPortsBinding(pair: ModelDomainPorts) {
  const registered = ports.get(pair);
  if (!registered) throw new IntakeError("MODEL_DISABLED", 503);
  assertModelDomainPorts(pair, registered.realm);
  const authority = await modelProofAuthorityBinding(registered.authority);
  const executor = modelExecutorBinding(registered.executor);
  const { instanceId, ...configuration } = executor;
  const facts = {
    version: "unnc-model-domain-ports-v1",
    realm: registered.realm,
    authority,
    executor: Object.freeze(configuration),
    config: registered.config,
  };
  return Object.freeze({
    digest: await requestHash(facts),
    executorInstanceId: instanceId,
    facts: Object.freeze(facts),
  });
}
export function modelDomainRequestContext(
  pair: ModelDomainPorts,
  prepared: PreparedModelRequest,
) {
  const registered = ports.get(pair);
  if (!registered) throw new IntakeError("MODEL_DISABLED", 503);
  assertModelDomainPorts(pair, registered.realm);
  const context = registered.contexts.get(prepared);
  if (!context) throw new IntakeError("MODEL_DISABLED", 503);
  if (context.kind === "intake") {
    const { signal, ...wire } = context.input;
    return {
      kind: "intake" as const,
      input: { ...structuredClone(wire), signal },
      resolved: { ...context.resolved },
      actorHash: context.actorHash,
    };
  }
  const { actor, ...wire } = context.input;
  return {
    kind: "learning" as const,
    input: { ...structuredClone(wire), actor },
    actorHash: context.actorHash,
  };
}
