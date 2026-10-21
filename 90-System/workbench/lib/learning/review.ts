import { z } from "zod";
// Recommendations are optional: malformed scheduling output must not discard
// otherwise valid answer feedback. Dates are anchored to server grading time.
export const reviewOptionsSchema = z
  .array(
    z
      .object({
        afterDays: z.number().int().min(1).max(30),
        localTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        durationMinutes: z.number().int().min(1).max(60),
        reason: z.string().trim().min(1).max(300),
      })
      .strict(),
  )
  .min(2)
  .max(3)
  .refine(
    (options) =>
      new Set(options.map((o) => `${o.afterDays}:${o.localTime}`)).size ===
        options.length &&
      options.every(
        (o) => !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/u.test(o.reason),
      ),
  );
export const reviewPlanSchema = z
  .object({
    options: reviewOptionsSchema,
    generatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type ReviewPlan = z.infer<typeof reviewPlanSchema>;
export function reviewTime(plan: ReviewPlan, index: number): string | null {
  const option = plan.options[index];
  if (!option || !plan.generatedAt) return null;
  const local = new Date(Date.parse(plan.generatedAt) + 8 * 3600000);
  local.setUTCDate(local.getUTCDate() + option.afterDays);
  return `${local.toISOString().slice(0, 10)}T${option.localTime}:00+08:00`;
}
