import type { RoutineFireNamespace } from "../routine-fire";
import { logIntakeFailure } from "../../lib/intake/errors";

// A separate instance in the already deployed namespace. The Anthropic proxy
// instance is never used for upload work, and no owner/job payload crosses RPC.
export const AUTOMATIC_UPLOAD_WAKEUP = "automatic-upload-wakeup-v1";

export async function notifyAutomaticUploadWakeup(
  request: Request,
  response: Response,
  namespace?: RoutineFireNamespace,
): Promise<void> {
  if (
    !namespace ||
    !response.ok ||
    request.method !== "POST" ||
    !/^\/api\/local\/v2\/intake\/(upload|resume|enqueue|visual-batch|visual-resume)$/.test(
      new URL(request.url).pathname,
    )
  )
    return;
  try {
    // Await durable alarm persistence, never the long-running model. A failed
    // or lost notification does not invalidate the committed upload receipt.
    await namespace
      .get(namespace.idFromName(AUTOMATIC_UPLOAD_WAKEUP))
      .scheduleAutomaticUploads();
  } catch (error) {
    logIntakeFailure("intake_dispatch", error);
    // Existing minute Cron scans the same durable D1 intents as a fallback.
  }
}
