import type { RoutineFireNamespace } from "../routine-fire";
export const LEARNING_GRADE_WAKEUP = "learning-grade-wakeup-v1";
export async function notifyLearningGradeWakeup(
  request: Request,
  response: Response,
  namespace?: RoutineFireNamespace,
): Promise<void> {
  if (
    !namespace ||
    !response.ok ||
    request.method !== "POST" ||
    new URL(request.url).pathname !== "/api/local/v2/learning/grade" ||
    request.headers.get("X-Learning-Execution") !== "background"
  )
    return;
  try {
    // Persist the alarm, not the actor or any session credentials. The already
    // committed D1 grade operation is the outbox; minute Cron is the fallback.
    await namespace
      .get(namespace.idFromName(LEARNING_GRADE_WAKEUP))
      .scheduleLearningGrades();
  } catch {
    console.warn(
      JSON.stringify({ step: "learning_wakeup", code: "UNAVAILABLE" }),
    );
  }
}
