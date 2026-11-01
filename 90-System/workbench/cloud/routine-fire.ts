import { DurableObject } from "cloudflare:workers";
import { appCommit } from "virtual:workbench-version";
import type { CloudEnv } from "./handler";
import { AUTOMATIC_UPLOAD_WAKEUP } from "./intake/automatic-wakeup";
import { LEARNING_GRADE_WAKEUP } from "./learning/background-wakeup";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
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
    if (this.isLearningScheduler()) {
      await ensureConfiguredProductionRuntime(this.env, appCommit);
      await reconcileAcceptedLearning(this.env);
      return;
    }
    if (!this.isUploadScheduler()) return;
    await ensureConfiguredProductionRuntime(this.env, appCommit);
    // Same maintenance, account/course/source checks, global D1 runner lease,
    // atomic budget and sent/UNKNOWN guards as the unchanged minute fallback.
    await reconcileScheduledStage2(this.env, "* * * * *", "automatic_upload");
  }
  async fetch() {
    return new Response("not found", { status: 404 });
  }
}
export type RoutineFireNamespace = DurableObjectNamespace<RoutineFire>;
