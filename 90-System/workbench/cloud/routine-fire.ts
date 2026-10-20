import { DurableObject } from "cloudflare:workers";
import type { CloudEnv } from "./handler";
import { AUTOMATIC_UPLOAD_WAKEUP } from "./intake/automatic-wakeup";
import { LEARNING_GRADE_WAKEUP } from "./learning/background-wakeup";
import { ensureConfiguredProductionRuntime } from "./production-assembly";
import {
  reconcileScheduledStage2,
  reconcileAcceptedLearning,
} from "./stage2-runtime";
// 网站在香港机房（HKG）运行，Anthropic 接口拒绝该地区的请求（403 Request not allowed）。
// 定时任务唤起仍由美国西部的专用实例转发。上传唤醒使用不同实例的持久 alarm。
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
      await ensureConfiguredProductionRuntime(this.env);
      await reconcileAcceptedLearning(this.env);
      return;
    }
    if (!this.isUploadScheduler()) return;
    await ensureConfiguredProductionRuntime(this.env);
    // Same maintenance, account/course/source checks, global D1 runner lease,
    // atomic budget and sent/UNKNOWN guards as the unchanged minute fallback.
    await reconcileScheduledStage2(this.env, "* * * * *", "automatic_upload");
  }
  async fetch(request: Request) {
    if (this.isUploadScheduler() || this.isLearningScheduler())
      return new Response("not found", { status: 404 });
    const url = new URL(request.url);
    if (!/^\/v1\/claude_code\/routines\/[\w-]+\/fire$/.test(url.pathname))
      return new Response("not found", { status: 404 });
    return fetch("https://api.anthropic.com" + url.pathname, {
      method: "POST",
      headers: request.headers,
      body: await request.text(),
    });
  }
}
export type RoutineFireNamespace = DurableObjectNamespace<RoutineFire>;
// 名字固定：位置在首次创建时按 locationHint 确定，之后不变。
export function routineFetch(
  ns: RoutineFireNamespace | undefined,
  url: string,
  init: RequestInit,
) {
  return ns
    ? ns
        .get(ns.idFromName("anthropic-wnam"), { locationHint: "wnam" })
        .fetch(url, init)
    : fetch(url, init);
}
