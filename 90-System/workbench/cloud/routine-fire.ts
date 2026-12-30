import { DurableObject } from "cloudflare:workers";
import { appCommit } from "virtual:workbench-version";
import { logIntakeFailure } from "../lib/intake/errors";
import type { CloudEnv } from "./handler";
import {
  AUTOMATIC_UPLOAD_TASK_PREFIX,
  AUTOMATIC_UPLOAD_WAKEUP,
} from "./intake/automatic-wakeup";
import { LEARNING_GRADE_WAKEUP } from "./learning/background-wakeup";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
import type { RangeEnvironment } from "./production-range-entry";
import {
  reconcileScheduledStage2,
  reconcileAcceptedLearning,
  stage2Runtime,
} from "./stage2-runtime";
import { ASSEMBLE_COMPLETED_TEXT_BATCHES_SQL } from "./intake/automatic-processing";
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
  async scheduleAutomaticUploads(newWork = false): Promise<void> {
    if (!this.isUploadScheduler()) throw new Error("Upload wakeup unavailable");
    // A previous list of stalled jobs can leave a five-minute sweep timer.
    // New submissions may advance discovery, never a per-file retry deadline.
    const due = await this.ctx.storage.getAlarm();
    const now = Date.now();
    if (due === null || (newWork && due > now + 1000))
      await this.ctx.storage.setAlarm(now + 1);
  }
  async scheduleAutomaticUploadTask(
    ownerId: string,
    intakeId: string,
  ): Promise<void> {
    if (
      !this.env.ROUTINE_FIRE ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        ownerId,
      ) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        intakeId,
      ) ||
      !this.ctx.id.equals(
        this.env.ROUTINE_FIRE.idFromName(
          `${AUTOMATIC_UPLOAD_TASK_PREFIX}${intakeId}`,
        ),
      )
    )
      throw new Error("Upload task wakeup unavailable");
    const existing = await this.ctx.storage.get<{
      ownerId: string;
      intakeId: string;
    }>("task");
    if (existing?.ownerId !== ownerId || existing?.intakeId !== intakeId)
      await this.ctx.storage.put("task", { ownerId, intakeId });
    const existingAlarm = await this.ctx.storage.getAlarm();
    if (existingAlarm === null || existingAlarm < Date.now() - 60_000)
      await this.ctx.storage.setAlarm(Date.now() + 1);
  }
  async alarm(): Promise<void> {
    return this.alarmCore();
  }
  private async alarmCore(): Promise<void> {
    const env = this.env as CloudEnv & RangeEnvironment;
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
    const task = await this.ctx.storage.get<{
      ownerId: string;
      intakeId: string;
    }>("task");
    if (task?.ownerId && task.intakeId) {
      await ensureConfiguredProductionRuntime(env, appCommit, range);
      const runtime = stage2Runtime(env);
      let started = false;
      try {
        if (runtime) {
          const ids = await runtime.automaticCandidate(
            task.ownerId,
            task.intakeId,
          );
          started = Array.isArray(ids) && ids.length > 0;
        }
      } catch (error) {
        logIntakeFailure("intake_dispatch", error, task.intakeId);
      }
      // A failed intake is excluded by automaticCandidates. A partial page
      // count alone cannot requeue it. Explicit recovery wakes it separately.
      const still = await env.DB.prepare(
        `SELECT intake_id AS intakeId FROM material_intakes
        WHERE intake_id=? AND owner_id=?
        AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
        AND retention_until>?
        AND (
          (
            state IN ('staged','validating','parsing','awaiting_confirmation')
            AND json_extract(payload,'$.autoProcess.state') IN ('queued','processing')
          )
          OR (
            state='committed'
            AND json_extract(payload,'$.status.modelJob.intent')='recall_questions'
            AND (
              json_extract(payload,'$.status.modelJob.state')='queued'
              OR (
                json_extract(payload,'$.status.modelJob.state')='running'
                AND json_extract(payload,'$.workDeadline')<=?
              )
            )
          )
          OR ${ASSEMBLE_COMPLETED_TEXT_BATCHES_SQL}
        )
        LIMIT 1`,
      )
        .bind(
          task.intakeId,
          task.ownerId,
          new Date().toISOString(),
          new Date().toISOString(),
        )
        .first<{ intakeId: string }>();
      if (still && (await this.ctx.storage.getAlarm()) === null) {
        // File-level contention can last a full lease. Avoid polling the
        // database every five seconds while preserving an independent wake.
        const key = "task-idle:v1";
        const idle = (await this.ctx.storage.get<number>(key)) ?? 0;
        const delays = [5000, 10000, 20000, 30000, 60000];
        const delay = started ? 1 : delays[Math.min(idle, delays.length - 1)]!;
        await this.ctx.storage.setAlarm(Date.now() + delay);
        if (!started || idle)
          await this.ctx.storage.put(
            key,
            started ? 0 : Math.min(idle + 1, delays.length - 1),
          );
      }
      return;
    }
    if (!this.isUploadScheduler()) return;
    await ensureConfiguredProductionRuntime(env, appCommit, range);
    const liveRuntime = stage2Runtime(env);
    if (liveRuntime) {
      const ids = [...new Set(await liveRuntime.automatic(true))];
      let dispatched = 0;
      let failed = 0;
      for (const intakeId of ids) {
        try {
          const row = await env.DB.prepare(
            "SELECT owner_id AS ownerId FROM material_intakes WHERE intake_id=?",
          )
            .bind(intakeId)
            .first<{ ownerId: string }>();
          if (!row?.ownerId || !env.ROUTINE_FIRE) continue;
          await env.ROUTINE_FIRE.get(
            env.ROUTINE_FIRE.idFromName(
              `${AUTOMATIC_UPLOAD_TASK_PREFIX}${intakeId}`,
            ),
          ).scheduleAutomaticUploadTask(row.ownerId, intakeId);
          dispatched++;
        } catch (error) {
          // A single unavailable task must not block unrelated owners.
          failed++;
          logIntakeFailure("intake_dispatch", error, intakeId);
        }
      }
      const backoffKey = "dispatch-backoff:v1";
      if (!dispatched && !failed) {
        try {
          await this.ctx.storage.delete(backoffKey);
        } catch {
          // Optional backoff state cleanup.
        }
        return;
      }
      const signature = [...ids].sort().join(",");
      let streak = 0;
      try {
        const prior = await this.ctx.storage.get<{
          signature: string;
          streak: number;
        }>(backoffKey);
        streak = prior?.signature === signature ? prior.streak + 1 : 0;
        await this.ctx.storage.put(backoffKey, { signature, streak });
      } catch {
        streak = 0;
      }
      const delays = [5000, 15000, 30000, 60000, 300000];
      // Successful deliveries have per-file alarms. A failed delivery may
      // have none, so keep the capped retry even after discovery settles.
      if (
        (failed > 0 || streak < 12) &&
        (await this.ctx.storage.getAlarm()) === null
      )
        await this.ctx.storage.setAlarm(
          Date.now() + delays[Math.min(streak, delays.length - 1)]!,
        );
      return;
    }
    // Same maintenance, account/course/source checks, global D1 runner lease,
    // atomic budget and sent/UNKNOWN guards as the Durable Object alarm path.
    // Production afternoon crons are not a per-minute substitute.
    let processed = await reconcileScheduledStage2(
      env,
      "* * * * *",
      "automatic_upload",
    );
    // One additional fresh upload runs strictly after the preceding work. It
    // uses the same global runner lease and never retries an UNKNOWN result.
    // This avoids leaving the next staged item idle until the next alarm.
    if (Array.isArray(processed) && processed.length) {
      const next = await reconcileScheduledStage2(
        env,
        "* * * * *",
        "automatic_upload_staged",
      );
      if (Array.isArray(next)) processed = [...processed, ...next];
    }
    // Deferred visual and text batches resume under a fresh lease. Continue
    // queued work without relying solely on an optional separately installed
    // `* * * * *` trigger. Unknown
    // outcomes are excluded: they must never trigger repeated blind sends.
    if (Array.isArray(processed) && processed.length) {
      const placeholders = processed.map(() => "?").join(",");
      const stillReading = await env.DB.prepare(
        `SELECT intake_id AS intakeId FROM material_intakes
        WHERE intake_id IN (${placeholders}) AND state='parsing'
        AND json_extract(payload,'$.autoProcess.revokedAt') IS NULL
        AND json_extract(payload,'$.autoProcess.state') IN ('queued','processing')
        AND json_array_length(json_extract(payload,'$.pages'))>=1
        AND (
          json_extract(payload,'$.textParse.totalPages') IS NOT NULL
          OR json_extract(payload,'$.status.document.unitCount') IS NOT NULL
        )
        AND json_array_length(json_extract(payload,'$.pages')) < COALESCE(json_extract(payload,'$.textParse.totalPages'), json_extract(payload,'$.status.document.unitCount'))
        LIMIT 1`,
      )
        .bind(...processed)
        .first<{ intakeId: string }>();
      if (stillReading && (await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm(Date.now() + 1);
      const pending = await env.DB.prepare(
        `SELECT intake_id AS intakeId,
        json_extract(payload,'$.status.modelJob.state') AS jobState,
        (SELECT COUNT(*) FROM json_each(COALESCE(json_extract(payload,'$.visualBatches.batches'), json_extract(payload,'$.textBatches.batches'))) batch WHERE json_extract(batch.value,'$.state')='complete') AS completedBatches,
        (SELECT json_extract(batch.value,'$.operationId') FROM json_each(payload,'$.visualBatches.batches') batch WHERE json_extract(batch.value,'$.state')='unknown' LIMIT 1) AS unknownOperation
        FROM material_intakes WHERE (json_type(payload,'$.visualBatches')='object' OR json_type(payload,'$.textBatches')='object')
        AND ((json_extract(payload,'$.status.modelJob.state')='queued' AND json_extract(payload,'$.autoProcess.state')='queued') OR
             (json_type(payload,'$.visualBatches')='object' AND json_extract(payload,'$.status.modelJob.state')='unknown' AND json_extract(payload,'$.autoProcess.state')='unknown'))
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
