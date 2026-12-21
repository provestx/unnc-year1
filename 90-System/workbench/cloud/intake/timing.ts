// Fixed labels and bounded durations only: never log source, identifiers,
// filenames, errors, or model output. Timing is observational, never authority.
type Stage =
  | "queue_wait"
  | "queue_page"
  | "queue_catalog"
  | "queue_lifecycle"
  | "parse_resume_gap"
  | "parse_checkpoint"
  | "parser_retry"
  | "visual_window"
  | "parse_total"
  | "original_read"
  | "original_hash"
  | "parser"
  | "parse_save"
  | "recognize_total"
  | "archive_total"
  | "guard_read"
  | "record_read"
  | "visual_object_writes";
export const queueResponseTiming = new WeakMap<object, string>();
type Timing = {
  step: "intake_timing";
  stage: Stage;
  durationMs: number;
  outcome: "returned" | "error";
};

function emit(stage: Stage, durationMs: number, outcome: Timing["outcome"]) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  try {
    const entry: Timing = {
      step: "intake_timing",
      stage,
      durationMs: Math.round(Math.min(durationMs, 86_400_000)),
      outcome,
    };
    console.info(JSON.stringify(entry));
  } catch {
    // Diagnostics must not affect processing, accounting or recovery.
  }
}

// A resume gap includes scheduling, backoff and any time since the last
// durable update. It is not the duration of a single storage request.
export function observeIntakeQueue(
  requestedAt: string,
  stage: "queue_wait" | "parse_resume_gap" = "queue_wait",
) {
  const requested = Date.parse(requestedAt);
  if (Number.isFinite(requested))
    emit(stage, Date.now() - requested, "returned");
}

export async function measureIntake<T>(
  stage: Stage,
  enabled: boolean,
  work: () => Promise<T>,
): Promise<T> {
  if (!enabled) return work();
  let start: number;
  try {
    start = performance.now();
  } catch {
    return work();
  }
  let outcome: Timing["outcome"] = "error";
  try {
    const value = await work();
    outcome = "returned";
    return value;
  } finally {
    try {
      emit(stage, performance.now() - start, outcome);
    } catch {
      /* best effort */
    }
  }
}
