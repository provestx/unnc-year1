import { IntakeError, logIntakeFailure } from "../../lib/intake/errors";
import { authorizeAutomaticIntake } from "../access/automatic-intake-authority";
import {
  assertMaintenanceOpen,
  maintenanceOpenChecks,
} from "../access/release-maintenance";
import {
  AutomaticReviewRequired,
  automaticClaim,
  automaticIntent,
  recoverableSingleScan,
} from "./automatic-processing";
import {
  parallelIntakeReady,
  acquireAutomaticRunner,
  automaticRunnerChecks,
  releaseAutomaticRunner,
  secondaryHasWorkWindow,
  type AutomaticRunnerLease,
} from "./automatic-runner-lease";
import type { IntakeRepository } from "./repository";
import type { IntakeService } from "./service";
import type { IntakeRecord } from "./ports";
import { measureIntake, observeIntakeQueue } from "./timing";

// Two distinct opted-in uploads at most. Each still requires its own slot,
// intake claim and durable model-send fences.
export async function runAutomaticUploads(
  repository: IntakeRepository,
  service: IntakeService,
  dryRun = true,
  stagedOnly = false,
  scope?: { ownerId: string; intakeId: string },
): Promise<readonly string[]> {
  const fenceReady = await parallelIntakeReady(repository.db);
  if (scope && !fenceReady) throw new IntakeError("UNAVAILABLE", 503);
  const candidates = (
    await repository.automaticCandidates(
      new Date(),
      stagedOnly || scope ? 1 : 2,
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
  if (dryRun) return [candidates[0].status.intakeId];
  await assertMaintenanceOpen(repository.db);
  const primary = await acquireAutomaticRunner(repository.db);
  if (!primary) return [];
  let secondary: AutomaticRunnerLease | null = null;
  try {
    if (candidates.length > 1)
      secondary = await acquireAutomaticRunner(
        repository.db,
        new Date(),
        1,
        primary,
      );
    const selected = secondary ? [...candidates] : candidates.slice(0, 1);
    const first = runOneAutomaticUpload(
      repository,
      service,
      selected[0],
      primary,
      true,
      stagedOnly,
      fenceReady,
    );
    let firstFinished = false;
    const firstDone = first.then(
      () => {
        firstFinished = true;
      },
      () => {
        firstFinished = true;
      },
    );
    // A second upload may arrive after this cohort acquired its primary.
    // A separate wakeup cannot take that lease, so the owner briefly looks
    // for new work while its first task is active and keeps both leases until
    // both tasks finish. No extra slot is used before the reviewed fence.
    if (!secondary && fenceReady && !stagedOnly && !scope) {
      try {
        while (!firstFinished) {
          if (!secondaryHasWorkWindow(primary)) break;
          await Promise.race([
            firstDone,
            new Promise<void>((resolve) => setTimeout(resolve, 2000)),
          ]);
          if (firstFinished) break;
          if (!secondaryHasWorkWindow(primary)) break;
          const next = (
            await repository.automaticCandidates(new Date(), 2, true)
          ).find(
            (candidate) =>
              candidate.status.intakeId !== selected[0].status.intakeId,
          );
          if (!next || firstFinished) continue;
          if (!secondaryHasWorkWindow(primary)) break;
          secondary = await acquireAutomaticRunner(
            repository.db,
            new Date(),
            1,
            primary,
          );
          if (secondary) {
            selected.push(next);
            break;
          }
        }
      } catch (error) {
        // Polling failure must not release the primary while its task runs.
        logIntakeFailure("intake_dispatch", error);
      }
    }
    const results = await Promise.allSettled([
      first,
      ...(secondary && selected[1]
        ? [
            runOneAutomaticUpload(
              repository,
              service,
              selected[1],
              secondary,
              false,
              stagedOnly,
              fenceReady,
            ),
          ]
        : []),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    // Keep the primary lease across both tasks and deferred archive; the
    // legacy executor cannot acquire it while its companion is active.
    for (const candidate of selected) {
      const latest = await repository.load(candidate.status.intakeId);
      if (
        latest?.status.state === "awaiting_confirmation" &&
        latest.status.modelJob?.state === "complete" &&
        latest.autoProcess?.state === "queued" &&
        !latest.autoProcess.lease
      )
        await runOneAutomaticUpload(
          repository,
          service,
          latest,
          primary,
          true,
          false,
          fenceReady,
        );
    }
    return results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : [],
    );
  } finally {
    try {
      if (secondary) await releaseAutomaticRunner(repository.db, secondary);
    } finally {
      await releaseAutomaticRunner(repository.db, primary);
    }
  }
}

async function runOneAutomaticUpload(
  repository: IntakeRepository,
  service: IntakeService,
  candidate: IntakeRecord,
  runner: AutomaticRunnerLease,
  primary: boolean,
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
  try {
    for (let phase = 0; phase < 3; phase++) {
      // Independent reads only; compareAutomatic still rechecks both guards
      // atomically with the unchanged record before any state transition.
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
      if (record.status.state === "failed" || job?.state === "failed") {
        const claimed = automaticClaim(
          record,
          new Date(),
          fenceReady,
          runner.until,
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
        break;
      }
      const parse = ["staged", "validating", "parsing"].includes(
        record.status.state,
      );
      if (
        parse &&
        record.workDeadline &&
        Date.parse(record.workDeadline) > Date.now()
      )
        break;
      const stage = parse
        ? "parse"
        : job?.state === "queued" || resumableBatch || resumableSingle
          ? "recognize"
          : job?.state === "complete"
            ? "archive"
            : null;
      // A secondary inherits the primary's expiry. Recognition needs extra
      // preparation time before the separate, unchanged send-time guard.
      if (
        !secondaryHasWorkWindow(
          runner,
          Date.now() + (stage === "recognize" ? 90000 : 0),
        )
      )
        break;
      // Only the primary slot updates the shared confirmation snapshot.
      if (stage === "archive" && !primary) break;
      if (stage !== "parse" && record.visualPreparation?.state === "collecting")
        break;
      const claimed = automaticClaim(
        record,
        new Date(),
        fenceReady,
        runner.until,
      );
      if (!claimed) break;
      claimed.autoProcess!.lease!.runnerToken = runner.token;
      claimed.autoProcess!.stage = stage;
      if (!(await repository.compareAutomatic(record, claimed, checks))) break;
      ownedToken = claimed.autoProcess!.lease!.token;
      if (stage === "parse" && record.status.state === "staged")
        observeIntakeQueue(intent.requestedAt);
      if (!stage) {
        const scanWithoutInput =
          claimed.status.document?.mediaType === "application/pdf" &&
          !claimed.pages.some((page) => page.text.trim()) &&
          !claimed.images?.length;
        await finish(
          claimed,
          "needs_review",
          scanWithoutInput ? null : "MODEL_DISABLED",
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
      if (!secondaryHasWorkWindow(runner)) {
        await finish(currentRecord, "queued");
        break;
      }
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
          currentRecord.status.modelJob?.state === "queued"
        )
          await measureIntake("recognize_total", true, () =>
            service.continueAutomaticTextBatches(authority, currentRecord),
          );
        else
          await measureIntake("recognize_total", true, () =>
            service.recognizeAutomatic(authority, currentRecord),
          );
      } else
        await measureIntake("archive_total", true, () =>
          service.confirmAutomatic(authority, currentRecord),
        );

      const latest = await repository.load(id);
      if (
        !latest ||
        latest.status.state === "committed" ||
        latest.autoProcess?.revokedAt
      )
        break;
      const current = latest.status.modelJob;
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
      await finish(latest, "queued");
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
