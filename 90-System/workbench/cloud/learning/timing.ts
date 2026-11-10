import { AsyncLocalStorage } from "node:async_hooks";

const metricNames = [
  "auth",
  "source",
  "db_read",
  "lifecycle_row",
  "lifecycle_questions",
  "lifecycle_names",
  "task_snapshot",
  "deadline_evidence",
  "db_write",
  "model",
  "model_auth",
  "model_prepare",
  "model_budget",
  "provider_headers",
  "provider_body",
  "settlement",
  "capture",
  "ledger",
  "save",
  "readback",
  "quota",
] as const;
type Metric = (typeof metricNames)[number];
type Sample = { ms: number; count: number; failed: number };
type Observation = {
  step: "learning_timing";
  route: string;
  requestId: string;
  status: number;
  outcome: "ok" | "error";
  timingsMs: Record<string, number>;
  counts: Record<string, number>;
  failures: Record<string, number>;
};
type Context = {
  now: () => number;
  samples: Partial<Record<Metric, Sample>>;
  open: boolean;
};
const contexts = new AsyncLocalStorage<Context>();
const known = new Set<string>(metricNames);
const bounded = (value: number) =>
  Math.round(Math.min(86_400_000, Math.max(0, value)) * 1000) / 1000;
function clock(context: Context): number | null {
  try {
    const value = context.now();
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// Await the original operation exactly once. No arguments, result, exception,
// SQL, row, resource identifier or model payload enters the collector.
export async function timeLearning<T>(
  metric: Metric,
  work: () => Promise<T>,
): Promise<T> {
  const context = contexts.getStore();
  if (!context?.open || !known.has(metric)) return work();
  const start = clock(context);
  let failed = true;
  try {
    const value = await work();
    failed = false;
    return value;
  } finally {
    // Observability cannot change success, failure, cancellation or settlement.
    try {
      const end = clock(context);
      if (context.open && start !== null && end !== null) {
        const sample = context.samples[metric] ?? {
          ms: 0,
          count: 0,
          failed: 0,
        };
        sample.ms = bounded(sample.ms + bounded(end - start));
        sample.count = Math.min(10000, sample.count + 1);
        sample.failed = Math.min(10000, sample.failed + Number(failed));
        context.samples[metric] = sample;
      }
    } catch {
      /* Diagnostics are best effort and never grant execution authority. */
    }
  }
}

// Each invocation has a fresh server UUID. This trace is unrelated to the
// persistent operation IDs that authorize safe replays. No client ID is used.
export async function withLearningTiming(
  pathname: string,
  requestId: string,
  work: () => Promise<Response>,
  options: { now?: () => number; log?: (value: Observation) => void } = {},
): Promise<Response> {
  const route =
    pathname === "/api/local/v2/me"
      ? "identity"
      : pathname === "/api/local/v2/model-status"
        ? "model-status"
        : pathname === "/api/local/v2/courses"
          ? "courses"
          : pathname === "/api/local/v2/materials/lifecycle"
            ? "lifecycle"
            : /^\/api\/local\/v2\/learning\/(open|answer|grade|cancel|archive|restore|session|followup-context|history|followups|review-plan|review-preferences|monitor|dashboard|calendar|calendar-provenance|task-deadlines)$/.exec(
                pathname,
              )?.[1];
  if (
    !route ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)
  )
    return work();
  const context: Context = {
    now: options.now ?? (() => performance.now()),
    samples: {},
    open: true,
  };
  return contexts.run(context, async () => {
    const start = clock(context);
    let response: Response | undefined;
    try {
      response = await work();
      return response;
    } finally {
      const end = clock(context);
      context.open = false;
      try {
        const timingsMs: Record<string, number> = {},
          counts: Record<string, number> = {},
          failures: Record<string, number> = {};
        if (start !== null && end !== null)
          timingsMs.total = bounded(end - start);
        for (const metric of metricNames) {
          const sample = context.samples[metric];
          if (!sample) continue;
          timingsMs[metric] = sample.ms;
          counts[metric] = sample.count;
          failures[metric] = sample.failed;
        }
        const status = response?.status ?? 500;
        const entry: Observation = {
          step: "learning_timing",
          route,
          requestId,
          status,
          outcome: status >= 200 && status < 400 ? "ok" : "error",
          timingsMs,
          counts,
          failures,
        };
        // Only fixed names and bounded numbers. Keep strict business/financial
        // JSON envelopes unchanged; native DevTools exposes Server-Timing.
        try {
          if (response) {
            response.headers.set(
              "Server-Timing",
              Object.entries(timingsMs)
                .map(([name, ms]) => `${name};dur=${ms}`)
                .join(", "),
            );
            response.headers.set("X-Workbench-Request-Id", requestId);
          }
        } catch {
          /* Frozen headers do not prevent the independent safe log below. */
        }
        try {
          (options.log ?? ((value) => console.info(JSON.stringify(value))))(
            entry,
          );
        } catch {
          /* A failed diagnostic sink cannot invalidate a committed receipt. */
        }
      } catch {
        /* Frozen headers or diagnostics must not replace the business result. */
      }
    }
  });
}
