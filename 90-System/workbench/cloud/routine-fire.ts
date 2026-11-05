import { DurableObject } from "cloudflare:workers";
import { appCommit } from "virtual:workbench-version";
import type { CloudEnv } from "./handler";
import { AUTOMATIC_UPLOAD_WAKEUP } from "./intake/automatic-wakeup";
import { LEARNING_GRADE_WAKEUP } from "./learning/background-wakeup";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
import type { RangeEnvironment } from "./production-range-entry";
import {
  reconcileScheduledStage2,
  reconcileAcceptedLearning,
} from "./stage2-runtime";
// Retain the deployed namespace for upload and grading alarms. Historical
// routine proxy instances no longer forward HTTP requests.
export class RoutineFire extends DurableObject<CloudEnv> {
  private isLearningScheduler() {
    return Boolean(
      this.env.ROUTINE_FIRE &&
      this.ctx.id.equals(
        this.env.ROUTINE_FIRE.idFromName(LEARNING_GRADE_WAKEUP),
      ),
    );
  }
  async scheduleLearningGrades(): Promise<void> {
    if (!this.isLearningScheduler())
      throw new Error("Learning wakeup unavailable");
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 1);
  }
  private isUploadScheduler() {
    return Boolean(
      this.env.ROUTINE_FIRE &&
      this.ctx.id.equals(
        this.env.ROUTINE_FIRE.idFromName(AUTOMATIC_UPLOAD_WAKEUP),
      ),
    );
  }
  async scheduleAutomaticUploads(): Promise<void> {
    if (!this.isUploadScheduler()) throw new Error("Upload wakeup unavailable");
    // Coalesce notifications without postponing an already persisted alarm.
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 1);
  }
  async alarm(): Promise<void> {
    const env = this.env as CloudEnv & RangeEnvironment;
    if (env.LARGE_RANGE_UPLOADS_ENABLED !== "true") return this.alarmCore();
    const entry = await import("./production-range-entry");
    const execution = await entry.installedProductionBackupExecution(
      env,
      "alarm",
    );
    const { runBackupGuardedExecution } =
      await import("./production-backup-execution");
    return runBackupGuardedExecution(execution, async () =>
      this.alarmCore(execution.environment as CloudEnv),
    );
  }
  private async alarmCore(environment: CloudEnv = this.env): Promise<void> {
    const env = environment as CloudEnv & RangeEnvironment;
    const range =
      env.LARGE_RANGE_UPLOADS_ENABLED === "true"
        ? await (
            await import("./production-range-entry")
          ).installedProductionRangeInfrastructure(env)
        : undefined;
    if (this.isLearningScheduler()) {
      await ensureConfiguredProductionRuntime(env, appCommit, range);
      await reconcileAcceptedLearning(env);
      return;
    }
    if (!this.isUploadScheduler()) return;
    await ensureConfiguredProductionRuntime(env, appCommit, range);
    // Same maintenance, account/course/source checks, global D1 runner lease,
    // atomic budget and sent/UNKNOWN guards as the unchanged minute fallback.
    let processed = await reconcileScheduledStage2(
      env,
      "* * * * *",
      "automatic_upload",
    );
    // One additional fresh upload runs strictly after the preceding work. It
    // uses the same global runner lease and never retries an UNKNOWN result.
    // This avoids leaving the next staged item idle until the minute cron.
    if (Array.isArray(processed) && processed.length) {
      const next = await reconcileScheduledStage2(
        env,
        "* * * * *",
        "automatic_upload_staged",
      );
      if (Array.isArray(next)) processed = [...processed, ...next];
    }
    // Each visual batch releases its lease before the next one. Continue
    // queued work without relying solely on an optional minute cron. Unknown
    // outcomes are excluded: they must never trigger repeated blind sends.
    if (Array.isArray(processed) && processed.length) {
      const pending = await env.DB.prepare(
        `SELECT intake_id AS intakeId,
        json_extract(payload,'$.status.modelJob.state') AS jobState,
        (SELECT COUNT(*) FROM json_each(payload,'$.visualBatches.batches') batch WHERE json_extract(batch.value,'$.state')='complete') AS completedBatches,
        (SELECT json_extract(batch.value,'$.operationId') FROM json_each(payload,'$.visualBatches.batches') batch WHERE json_extract(batch.value,'$.state')='unknown' LIMIT 1) AS unknownOperation
        FROM material_intakes WHERE json_type(payload,'$.visualBatches')='object'
        AND ((json_extract(payload,'$.status.modelJob.state')='queued' AND json_extract(payload,'$.autoProcess.state')='queued') OR
             (json_extract(payload,'$.status.modelJob.state')='unknown' AND json_extract(payload,'$.autoProcess.state')='unknown'))
        AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL AND retention_until>?
        ORDER BY CASE WHEN json_extract(payload,'$.status.modelJob.state')='queued' THEN 0 ELSE 1 END, intake_id LIMIT 1`,
      )
        .bind(new Date().toISOString())
        .first<{
          intakeId: string;
          jobState: string;
          completedBatches: number;
          unknownOperation: string | null;
        }>();
      let wake = pending?.jobState === "queued";
      let delayMs = 5000;
      if (
        wake &&
        pending &&
        processed.includes(pending.intakeId) &&
        Number.isSafeInteger(pending.completedBatches) &&
        pending.completedBatches > 0
      ) {
        // A single bounded marker avoids per-upload accumulation. On a
        // different upload allow at most one immediate wake per five seconds;
        // same-upload progress may continue immediately.
        try {
          const key = "visual-progress:v2";
          const prior = await this.ctx.storage.get<{
            intakeId: string;
            completedBatches: number;
            lastImmediateAt: number;
          }>(key);
          const now = Date.now();
          const same = prior?.intakeId === pending.intakeId;
          if (
            !prior ||
            (same && prior.completedBatches < pending.completedBatches) ||
            (!same &&
              Number.isFinite(prior.lastImmediateAt) &&
              now - prior.lastImmediateAt >= 5000)
          )
            delayMs = 1;
          await this.ctx.storage.put(key, {
            intakeId: pending.intakeId,
            completedBatches: pending.completedBatches,
            lastImmediateAt:
              delayMs === 1 ? now : (prior?.lastImmediateAt ?? now),
          });
        } catch {
          // Optimization state is optional; never turn a storage error into a
          // tight wake loop or prevent the ordinary delayed continuation.
          delayMs = 5000;
        }
      }
      if (pending?.jobState === "unknown" && pending.unknownOperation) {
        // One capture-only follow-up per uncertain child; repeated absence of
        // a capture must not create a busy retry loop or a new model request.
        const key = `visual-unknown:${pending.intakeId}`;
        if ((await this.ctx.storage.get(key)) !== pending.unknownOperation) {
          await this.ctx.storage.put(key, pending.unknownOperation);
          wake = true;
        }
      }
      if (wake && (await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm(Date.now() + delayMs);
    }
  }
  async fetch() {
    return new Response("not found", { status: 404 });
  }
}
export type RoutineFireNamespace = DurableObjectNamespace<RoutineFire>;
