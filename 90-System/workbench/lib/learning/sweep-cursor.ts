import { z } from "zod";
import { uuid } from "../stage2-contracts";

// Internal fairness hint only. It grants no right to execute a grading job.
export const learningSweepCursorSchema = z
  .object({
    updated_at: z.string().datetime({ offset: true }).max(64),
    session_id: uuid,
  })
  .strict();
export const LEARNING_SWEEP_CURSOR_KEY = "learning-grade-sweep-cursor:v1";
