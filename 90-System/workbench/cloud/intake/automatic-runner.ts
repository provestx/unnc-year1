import { releaseEndedScanSlots, scanCapacityAvailable } from "./durable-batch-slots";
import { IntakeError, logIntakeFailure } from "../../lib/intake/errors";
import { intakeReviewReasons } from "../../lib/intake/review";
import { authorizeAutomaticIntake } from "../access/automatic-intake-authority";
import {
  assertMaintenanceOpen,
  maintenanceOpenChecks,
} from "../access/release-maintenance";
import {
  AutomaticReviewRequired,
  automaticClaim,
  automaticIntent,
  incompleteVisualCollection,
  recoverableSingleScan,
  restartableFailedAutomatic,
  terminalAutomaticParseFailure,
  completedTextBatchesNeedDraft,
} from "./automatic-processing";
import {
  ARCHIVE_MIN_WORK_WINDOW_MS,
  AUTOMATIC_TASK_CONCURRENCY,
  ORIGINAL_ONLY_MIN_WORK_WINDOW_MS,
  PARSE_MIN_WORK_WINDOW_MS,
  SECONDARY_MIN_WORK_WINDOW_MS,
  acquireAutomaticTask,
  automaticDispatchWindowOpen,
  automaticPayloadLeaseHeld,
  automaticRunnerChecks,
  automaticTaskReady,
  AUTOMATIC_TASK_STALL_LIMIT,
  clearAutomaticTaskStall,
  parallelIntakeReady,
  recordAutomaticTaskStall,
  releaseAutomaticTask,
  secondaryHasWorkWindow,
  type AutomaticRunnerLease,
} from "./automatic-runner-lease";
import {
  incompleteTextParse,
  pendingTextParsePublish,
  resumableTextParse,
} from "./text-parse-progress";
import type { IntakeRepository } from "./repository";
import type { IntakeService } from "./service";
import type { IntakeRecord } from "./ports";
import { measureIntake, observeIntakeQueue } from "./timing";

function waitingForPageCollection(record: IntakeRecord): boolean {
  return (
    incompleteVisualCollection(record) &&
    record.autoProcess?.generateExercises !== false
  );
}

function hasNoRecognitionInput(record: IntakeRecord): boolean {
  const document = record.status.document;
  return (
    (document?.mediaType === "application/pdf" ||
      document?.sourceUnit === "slide") &&
    !record.pages.some((page) => page.text.trim()) &&
    !record.images?.length
  );
}

function skipAutomaticModel(record: IntakeRecord): boolean {
  const intent = automaticIntent(record);
  const job = record.status.modelJob;
  return (
    !!intent &&
    !(intent.extractText && record.largePdfPreparation?.pageOcr) &&
    intent.generateExercises === false &&
    job?.state !== "running" &&
    job?.state !== "unknown" &&
    job?.state !== "complete"
  );
}

export async function runAutomaticUploads(
  repository: IntakeRepository,
  service: IntakeService,
  dryRun = true,
  stagedOnly = false,
  scope?: { ownerId: string; intakeId: string },
): Promise<readonly string[]> {
  const fenceReady = await parallelIntakeReady(repository.db);
  const candidates = (
    await repository.automaticCandidates(
      new Date(),
      stagedOnly || scope ? 1 : AUTOMATIC_TASK_CONCURRENCY,
      fenceReady,
      scope,
    )
  ).filter(
    (candidate) =>
      !stagedOnly ||
      (candidate.status.state === "staged" &&
        candidate.autoProcess?.state === "queued" &&
        candidate.status.modelJob == null),
  );
  if (!candidates.length) return [];
  const runnable: IntakeRecord[] = [];
  for (const candidate of candidates) {
    if (candidate.status.state === "failed") continue;
    if (
      candidate.autoProcess?.state === "failed" &&
      !completedTextBatchesNeedDraft(candidate)
    )
      continue;
    if (restartableFailedAutomatic(candidate)) continue;
    if (terminalAutomaticParseFailure(candidate)) continue;
    if (!(await automaticTaskReady(repository.db, candidate.status.intakeId)))
      continue;
    runnable.push(candidate);
  }
  if (!runnable.length) return [];
  if (dryRun) return runnable.map((candidate) => candidate.status.intakeId);
  await assertMaintenanceOpen(repository.db);
  // Own each lease inside its task. A failed claim must not strand an
  // earlier lease, and slow siblings must not hold completed tasks' slots.
  const results = await Promise.allSettled(
    runnable.map(async (candidate) => {
      const id = candidate.status.intakeId;
      const lease = await acquireAutomaticTask(repository.db, id);
      if (!lease) return [];
      try {
        const processed = await runOneAutomaticUpload(
          repository,
          service,
          candidate,
          lease,
          stagedOnly,
          fenceReady,
        );
        const latest = await repository.load(id);
        if (
          latest?.status.state === "awaiting_confirmation" &&
          latest.status.modelJob?.state === "complete" &&
          latest.autoProcess?.state === "queued" &&
          !latest.autoProcess.lease &&
          latest.autoProcess.generateExercises
        )
          await runOneAutomaticUpload(
            repository,
            service,
            latest,
            lease,
            false,
            fenceReady,
          );
        return processed;
      } finally {
        try {
          await releaseAutomaticTask(repository.db, id, lease);
          if (fenceReady) await releaseEndedScanSlots(repository.db,id);
        } catch (error) {
          logIntakeFailure("intake_dispatch", error, id);
        }
      }
    }),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
}

async function runOneAutomaticUpload(
  repository: IntakeRepository,
  service: IntakeService,
  candidate: IntakeRecord,
  runner: AutomaticRunnerLease,
  stagedOnly = false,
  fenceReady = false,
): Promise<readonly string[]> {
  const id = candidate.status.intakeId;
  const guards = async () => {
    const [maintenance, lease] = await Promise.all([
      maintenanceOpenChecks(repository.db),
      automaticRunnerChecks(repository.db, runner.token),
    ]);
    return [...maintenance, ...lease];
  };
  let ownedToken: string | null = null;
  async function finish(
    record: IntakeRecord,
    state: NonNullable<IntakeRecord["autoProcess"]>["state"],
    errorCode: string | null = null,
    reviewReasons?: import("../../lib/stage2-contracts").IntakeReviewReason[],
  ) {
    if (
      record.autoProcess?.lease?.runnerToken !== runner!.token ||
      record.autoProcess.lease.token !== ownedToken
    )
      return;
    const next = structuredClone(record);
    next.touchedAt = new Date().toISOString();
    next.autoProcess = {
      ...record.autoProcess,
      state,
      errorCode,
      ...(reviewReasons ? { reviewReasons } : {}),
      lease: null,
    };
    if (await repository.compareAutomatic(record, next, await guards()))
      ownedToken = null;
  }
  const holdsLease = (record: IntakeRecord) =>
    !!ownedToken &&
    record.autoProcess?.lease?.runnerToken === runner.token &&
    record.autoProcess.lease.token === ownedToken &&
    Date.parse(record.autoProcess.lease.until) > Date.now();
  try {
    for (let phase = 0; phase < 24; phase++) {
      const [checks, record] = await Promise.all([
        measureIntake("guard_read", true, guards),
        measureIntake("record_read", true, () => repository.load(id)),
      ]);
      if (!record) break;
      if (
        phase === 0 &&
        stagedOnly &&
        (record.status.state !== "staged" ||
          record.autoProcess?.state !== "queued" ||
          record.status.modelJob != null)
      )
        break;
      const intent = automaticIntent(record),
        job = record.status.modelJob;
      const resumableSingle = recoverableSingleScan(
        record,
        new Date(),
        fenceReady,
      );
      const resumableBatch =
        !terminalAutomaticParseFailure(record) &&
        !!(record.textBatches || record.visualBatches) &&
        (record.textBatches ?? record.visualBatches)!.parentOperationId ===
          job?.operationId &&
        (job?.state === "unknown" ||
          (job?.state === "running" &&
            !!record.workDeadline &&
            Date.parse(record.workDeadline) <= Date.now()));
      if (
        !intent ||
        intent.revokedAt ||
        record.status.state === "committed" ||
        record.status.state === "cancelled"
      )
        break;
      if (
        (job?.state === "running" || job?.state === "unknown") &&
        !resumableBatch &&
        !resumableSingle
      )
        break;
      const payloadLeaseLive = await automaticPayloadLeaseHeld(
        repository.db,
        record.autoProcess?.lease,
      );
      if (terminalAutomaticParseFailure(record)) {
        if (holdsLease(record)) {
          await finish(
            record,
            "failed",
            record.status.failure?.code ?? "UNAVAILABLE",
          );
        } else {
          const claimed = automaticClaim(
            record,
            new Date(),
            fenceReady,
            runner.until,
            payloadLeaseLive,
          );
          if (claimed) {
            claimed.autoProcess!.lease!.runnerToken = runner.token;
            if (await repository.compareAutomatic(record, claimed, checks)) {
              ownedToken = claimed.autoProcess!.lease!.token;
              await finish(
                claimed,
                "failed",
                record.status.failure?.code ?? "UNAVAILABLE",
              );
            }
          }
        }
        break;
      }
      const parse =
        ["staged", "validating", "parsing"].includes(record.status.state) ||
        (resumableTextParse(record) &&
          ![
            "awaiting_confirmation",
            "committed",
            "cancelled",
            "failed",
          ].includes(record.status.state));
      if (
        skipAutomaticModel(record) &&
        (!parse ||
          ((record.largePdfPreparation ||
            record.visualPreparation?.state === "collecting") &&
            !incompleteTextParse(record)))
      ) {
        let claimed: IntakeRecord | null;
        if (holdsLease(record)) {
          claimed = structuredClone(record);
          if (claimed.autoProcess) claimed.autoProcess.stage = "archive";
          if (
            claimed.autoProcess?.stage !== record.autoProcess?.stage &&
            !(await repository.compareAutomatic(record, claimed, checks))
          )
            break;
        } else {
          claimed = automaticClaim(
            record,
            new Date(),
            fenceReady,
            runner.until,
            payloadLeaseLive,
          );
          if (!claimed) break;
          claimed.autoProcess!.lease!.runnerToken = runner.token;
          claimed.autoProcess!.stage = "archive";
          if (!(await repository.compareAutomatic(record, claimed, checks)))
            break;
          ownedToken = claimed.autoProcess!.lease!.token;
        }
        if (
          !secondaryHasWorkWindow(
            runner,
            Date.now(),
            ORIGINAL_ONLY_MIN_WORK_WINDOW_MS,
          )
        ) {
          await finish(claimed, "queued");
          break;
        }
        const authority = await authorizeAutomaticIntake(repository, claimed);
        await measureIntake("parse_total", true, () =>
          service.prepareOriginalWithoutModel(authority, claimed),
        );
        const latest = await repository.load(id);
        if (
          latest?.status.state === "awaiting_confirmation" &&
          latest.draft &&
          !latest.status.modelJob
        ) {
          if(!intent.reviewRequired && holdsLease(latest)){
            if(!secondaryHasWorkWindow(runner,Date.now(),ORIGINAL_ONLY_MIN_WORK_WINDOW_MS)){
              await finish(latest,"queued");break;
            }
            if(await service.confirmOriginalAutomatic(await authorizeAutomaticIntake(repository,latest),latest)){
              await clearAutomaticTaskStall(repository.db,id);
              break;
            }
          }
          await finish(
            latest,
            "needs_review",
            null,
            intakeReviewReasons(latest.draft.value, {
              courseId: intent.courseId,
            }),
          );
          await clearAutomaticTaskStall(repository.db, id);
        } else await finish(latest ?? claimed, "queued");
        break;
      }
      if (
        parse &&
        record.workDeadline &&
        Date.parse(record.workDeadline) > Date.now() &&
        payloadLeaseLive &&
        !holdsLease(record)
      )
        break;
      const stage = parse
        ? "parse"
        : job?.state === "queued" ||
            resumableBatch ||
            resumableSingle ||
            completedTextBatchesNeedDraft(record)
          ? "recognize"
          : job?.state === "complete"
            ? "archive"
            : null;
      const minWindow =
        stage === "archive"
          ? ARCHIVE_MIN_WORK_WINDOW_MS
          : stage === "parse"
            ? PARSE_MIN_WORK_WINDOW_MS
            : SECONDARY_MIN_WORK_WINDOW_MS;
      if (!secondaryHasWorkWindow(runner, Date.now(), minWindow)) {
        if (
          holdsLease(record) &&
          stage !== "parse" &&
          waitingForPageCollection(record)
        )
          await finish(record, "queued");
        break;
      }
      if (stage !== "parse" && waitingForPageCollection(record)) {
        if (holdsLease(record)) await finish(record, "queued");
        break;
      }
      if (fenceReady && stage==="recognize" && !resumableSingle && !resumableBatch &&
          !completedTextBatchesNeedDraft(record) && !(await scanCapacityAvailable(repository.db))) {
        if (holdsLease(record)) await finish(record,"queued");
        return [];
      }
      let claimed: IntakeRecord | null;
      if (holdsLease(record)) {
        claimed = structuredClone(record);
        if (claimed.autoProcess) claimed.autoProcess.stage = stage;
        if (
          claimed.autoProcess?.stage !== record.autoProcess?.stage &&
          !(await repository.compareAutomatic(record, claimed, checks))
        )
          break;
      } else {
        claimed = automaticClaim(
          record,
          new Date(),
          fenceReady,
          runner.until,
          payloadLeaseLive,
        );
        if (!claimed) break;
        claimed.autoProcess!.lease!.runnerToken = runner.token;
        claimed.autoProcess!.stage = stage;
        if (!(await repository.compareAutomatic(record, claimed, checks)))
          break;
        ownedToken = claimed.autoProcess!.lease!.token;
      }
      if (stage === "parse" && record.status.state === "staged")
        observeIntakeQueue(intent.requestedAt);
      else if (
        stage === "parse" &&
        record.status.state === "parsing" &&
        !holdsLease(record)
      )
        observeIntakeQueue(record.touchedAt, "parse_resume_gap");
      if (!stage) {
        await finish(
          claimed,
          "needs_review",
          hasNoRecognitionInput(claimed) ? null : "MODEL_DISABLED",
        );
        break;
      }
      let currentRecord = claimed;
      let authority = await authorizeAutomaticIntake(repository, currentRecord);
      if (stage === "parse" || stage === "recognize") {
        const rebound = await service.rebindLargePdfOriginal(
          authority,
          currentRecord,
        );
        if (rebound !== currentRecord) {
          currentRecord = rebound;
          authority = await authorizeAutomaticIntake(repository, currentRecord);
        }
      }
      if (!secondaryHasWorkWindow(runner, Date.now(), minWindow)) {
        await finish(currentRecord, "queued");
        break;
      }
      const pagesBefore = currentRecord.pages.length;
      const visualsBefore =
        currentRecord.largePdfPreparation?.pageOcr?.through ??
        currentRecord.largePdfPreparation?.images.length ?? 0;
      if (stage === "parse")
        await measureIntake("parse_total", true, () =>
          service.parseAutomatic(authority, currentRecord),
        );
      else if (stage === "recognize") {
        if (resumableSingle)
          await measureIntake("recognize_total", true, () =>
            service.recoverAutomaticSingleFailure(authority, currentRecord),
          );
        else if (resumableBatch)
          await measureIntake("recognize_total", true, () =>
            service.recoverAutomaticBatches(authority, currentRecord),
          );
        else if (
          currentRecord.visualBatches &&
          currentRecord.status.modelJob?.state === "queued"
        )
          await measureIntake("recognize_total", true, () =>
            service.continueAutomaticVisualBatches(authority, currentRecord),
          );
        else if (
          currentRecord.textBatches &&
          (currentRecord.status.modelJob?.state === "queued" ||
            completedTextBatchesNeedDraft(currentRecord))
        )
          await measureIntake("recognize_total", true, () =>
            service.continueAutomaticTextBatches(authority, currentRecord),
          );
        else
          await measureIntake("recognize_total", true, () =>
            service.recognizeAutomatic(authority, currentRecord),
          );
      } else if (!intent.generateExercises) {
        if (currentRecord.draft)
          await finish(
            currentRecord,
            "needs_review",
            null,
            intakeReviewReasons(currentRecord.draft.value, {
              courseId: intent.courseId,
            }),
          );
        break;
      } else {
        let last: unknown;
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            const latestRecord =
              attempt === 0
                ? currentRecord
                : ((await repository.load(id)) ?? currentRecord);
            const latestAuthority =
              attempt === 0
                ? authority
                : await authorizeAutomaticIntake(repository, latestRecord);
            await measureIntake("archive_total", true, () =>
              service.confirmAutomatic(latestAuthority, latestRecord),
            );
            last = null;
            break;
          } catch (error) {
            last = error;
            if (
              !(error instanceof IntakeError) ||
              error.code !== "UNAVAILABLE" ||
              !error.retryable
            )
              throw error;
            await new Promise((resolve) =>
              setTimeout(resolve, 20 * (attempt + 1)),
            );
          }
        }
        if (last) throw last;
      }

      const latest = await repository.load(id);
      if (
        !latest ||
        latest.status.state === "committed" ||
        latest.autoProcess?.revokedAt
      )
        break;
      const current = latest.status.modelJob;
      if (terminalAutomaticParseFailure(latest)) {
        await finish(
          latest,
          "failed",
          latest.status.failure?.code ?? "UNAVAILABLE",
        );
        break;
      }
      if (current?.state === "running" || current?.state === "unknown") {
        await finish(
          latest,
          "unknown",
          latest.status.failure?.code ?? "UNAVAILABLE",
        );
        break;
      }
      if (latest.status.state === "failed" || current?.state === "failed") {
        await finish(
          latest,
          "failed",
          latest.status.failure?.code ?? "UNAVAILABLE",
        );
        break;
      }
      if (
        stage === "parse" &&
        ["staged", "validating", "parsing", "failed"].includes(
          latest.status.state,
        ) &&
        latest.pages.length <= pagesBefore &&
        (latest.largePdfPreparation?.pageOcr?.through ?? latest.largePdfPreparation?.images.length ?? 0) <= visualsBefore
      ) {
        if (
          pendingTextParsePublish(latest) &&
          latest.largePdfPreparation?.state !== "collecting"
        ) {
          await clearAutomaticTaskStall(repository.db, id);
          await finish(latest, "queued");
          break;
        }
        const stalls = await recordAutomaticTaskStall(repository.db, id);
        if (stalls >= AUTOMATIC_TASK_STALL_LIMIT) {
          const failedAuthority = await authorizeAutomaticIntake(
            repository,
            latest,
          );
          const stallReason =
            latest.failureDiagnostic?.reason === "parser_engine"
              ? "parser_engine"
              : "parser_timeout";
          await service.failAutomaticWork(
            failedAuthority,
            latest,
            new IntakeError("UNAVAILABLE", 503, true, stallReason),
          );
          const failed = (await repository.load(id)) ?? latest;
          await finish(failed, "failed", "PARSER_TIMEOUT");
          await clearAutomaticTaskStall(repository.db, id);
          break;
        }
        await finish(latest, "queued");
        break;
      } else await clearAutomaticTaskStall(repository.db, id);
      if (
        latest.status.state === "awaiting_confirmation" &&
        !latest.status.modelJob
      ) {
        if (waitingForPageCollection(latest)) {
          await finish(latest, "queued");
          break;
        }
        if (
          latest.autoProcess?.generateExercises === false &&
          holdsLease(latest)
        )
          continue;
        await finish(
          latest,
          "needs_review",
          latest.draft || hasNoRecognitionInput(latest)
            ? null
            : "MODEL_DISABLED",
          latest.draft
            ? intakeReviewReasons(latest.draft.value, {
                courseId: intent.courseId,
              })
            : undefined,
        );
        await clearAutomaticTaskStall(repository.db, id);
        break;
      }
      const canContinue =
        ["staged", "validating", "parsing"].includes(latest.status.state) ||
        (latest.status.state !== "awaiting_confirmation" &&
          resumableTextParse(latest)) ||
        latest.status.modelJob?.state === "queued" ||
        (latest.status.modelJob?.state === "complete" &&
          latest.autoProcess?.generateExercises);
      const batchQueued =
        !!(latest.textBatches || latest.visualBatches) &&
        latest.status.modelJob?.state === "queued";
      // A short dispatch window parks the payload lease. Do not claim again
      // in this turn, and do not poll the same closed window.
      if (latest.status.modelJob?.state === "queued" && !holdsLease(latest)) break;
      if (
        canContinue &&
        holdsLease(latest) &&
        batchQueued &&
        !(await automaticDispatchWindowOpen(
          repository.db,
          latest.autoProcess?.lease,
          Date.now(),
          "prepare",
        ))
      ) {
        await finish(latest, "queued");
        break;
      }
      if (canContinue && holdsLease(latest)) continue;
      await finish(latest, "queued");
      if (!canContinue) break;
    }
    return [id];
  } catch (error) {
    const latest = await repository.load(id);
    if (error instanceof AutomaticReviewRequired) {
      if (
        latest?.status.modelJob?.state === "complete" &&
        latest.status.state === "awaiting_confirmation" &&
        latest.draft &&
        !latest.autoProcess?.revokedAt
      ) {
        try {
          await finish(latest, "needs_review", null, error.reasons);
        } catch {
          /* An expired/stolen lease still cannot write. */
        }
      }
      return [id];
    }
    logIntakeFailure("intake_background", error, id);
    if (
      latest &&
      latest.status.state !== "committed" &&
      !latest.autoProcess?.revokedAt
    ) {
      const job = latest.status.modelJob;
      const code = error instanceof IntakeError ? error.code : "UNAVAILABLE";
      const state =
        job?.state === "running" || job?.state === "unknown"
          ? "unknown"
          : ["FORBIDDEN", "MAINTENANCE_CLOSED", "UPLOAD_REQUIRED"].includes(
                code,
              )
            ? "paused"
            : latest.draft
              ? "needs_review"
              : "failed";
      try {
        await finish(latest, state, code);
      } catch {
        /* Expired/stolen runner cannot write. */
      }
    }
    return [id];
  }
}
