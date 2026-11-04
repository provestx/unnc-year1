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
} from "./automatic-processing";
import {
  acquireAutomaticRunner,
  automaticRunnerChecks,
  releaseAutomaticRunner,
} from "./automatic-runner-lease";
import type { IntakeRepository } from "./repository";
import type { IntakeService } from "./service";
import type { IntakeRecord } from "./ports";
import { measureIntake, observeIntakeQueue } from "./timing";

// One opted-in upload per scheduled invocation. Legacy outboxes and every
// sent/uncertain model job stay outside this executor, even after a lost worker.
export async function runAutomaticUploads(
  repository: IntakeRepository,
  service: IntakeService,
  dryRun = true,
  stagedOnly = false,
): Promise<readonly string[]> {
  const [candidate] = await repository.automaticCandidates(new Date(), 1);
  if (!candidate) return [];
  // A bounded follow-up may start only a fresh, explicitly queued upload.
  // UNKNOWN or partially processed records never become new sends here.
  if (
    stagedOnly &&
    (candidate.status.state !== "staged" ||
      candidate.autoProcess?.state !== "queued" ||
      candidate.status.modelJob != null)
  )
    return [];
  const id = candidate.status.intakeId;
  if (dryRun) return [id];
  await assertMaintenanceOpen(repository.db);
  const runner = await acquireAutomaticRunner(repository.db);
  if (!runner) return [];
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
        !resumableBatch
      )
        break;
      if (record.status.state === "failed" || job?.state === "failed") {
        const claimed = automaticClaim(record, new Date());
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
        : job?.state === "queued" || resumableBatch
          ? "recognize"
          : job?.state === "complete"
            ? "archive"
            : null;
      if (stage !== "parse" && record.visualPreparation?.state === "collecting")
        break;
      const claimed = automaticClaim(record, new Date());
      if (!claimed) break;
      claimed.autoProcess!.lease!.runnerToken = runner.token;
      claimed.autoProcess!.stage = stage;
      if (!(await repository.compareAutomatic(record, claimed, checks))) break;
      ownedToken = claimed.autoProcess!.lease!.token;
      if (stage === "parse" && record.status.state === "staged")
        observeIntakeQueue(intent.requestedAt);
      if (!stage) {
        await finish(claimed, "needs_review", "MODEL_DISABLED");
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
      if (stage === "parse")
        await measureIntake("parse_total", true, () =>
          service.parseAutomatic(authority, currentRecord),
        );
      else if (stage === "recognize") {
        if (resumableBatch)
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
  } finally {
    await releaseAutomaticRunner(repository.db, runner);
  }
}
