import type { RoutineFireNamespace } from "../routine-fire";
import { logIntakeFailure } from "../../lib/intake/errors";
import { QUESTION_RECOVERY_HEADER } from "../../lib/materials/wire-format";

// A separate instance in the already deployed namespace. The Anthropic proxy
// instance is never used for upload work, and no owner/job payload crosses RPC.
export const AUTOMATIC_UPLOAD_WAKEUP = "automatic-upload-wakeup-v1";
export const AUTOMATIC_UPLOAD_TASK_PREFIX = "automatic-upload-task:";
// Upload bytes are already durable before this RPC. Holding the HTTP
// response for the shared scheduler must not exceed the client upload
// window. Persistence is ctx.waitUntil plus this Durable Object alarm;
// the two afternoon production crons are not a minute fallback.
export const AUTOMATIC_UPLOAD_WAKE_HTTP_MS = 5_000;

export function isAutomaticQueueRefresh(request: Request): boolean {
  return (
    request.method === "GET" &&
    /\/api\/local\/v2\/intake\/queue\/?$/.test(new URL(request.url).pathname)
  );
}

export async function notifyAutomaticUploadWakeup(
  request: Request,
  response: Response,
  namespace?: RoutineFireNamespace,
): Promise<void> {
  if (!namespace || !response.ok) return;
  const path = new URL(request.url).pathname;
  const queueRefresh = isAutomaticQueueRefresh(request);
  if (request.method !== "POST" && !queueRefresh) return;
  const upload =
    /^\/api\/local\/v2\/intake\/(upload|large-publish|resume|enqueue|visual-batch|visual-resume|visual-reclassify)$/.test(
      path,
    );
  if (!upload && !queueRefresh) {
    if (
      path !== "/api/local/v2/materials/regenerate-questions" ||
      request.headers.has(QUESTION_RECOVERY_HEADER)
    )
      return;
    // Only a durably queued new question operation may wake the shared runner.
    // Recovery requests remain capture-only, and uncertain work is not resent.
    try {
      const status: unknown = await response.clone().json();
      if (
        !status ||
        typeof status !== "object" ||
        !("modelJob" in status) ||
        !("state" in status) ||
        status.state !== "committed"
      )
        return;
      const job = status.modelJob;
      if (
        !job ||
        typeof job !== "object" ||
        !("state" in job) ||
        !("intent" in job) ||
        job.state !== "queued" ||
        job.intent !== "recall_questions"
      )
        return;
    } catch {
      // Durable Object alarm persistence still covers the durable record.
      return;
    }
  }
  try {
    // Await durable alarm persistence, never the long-running model. A failed
    // or lost notification does not invalidate the committed upload receipt.
    await namespace
      .get(namespace.idFromName(AUTOMATIC_UPLOAD_WAKEUP))
      .scheduleAutomaticUploads(!queueRefresh);
  } catch (error) {
    logIntakeFailure("intake_dispatch", error);
    // Production afternoon crons are not a per-minute fallback.
  }
}
