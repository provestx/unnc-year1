import { z } from "zod";
// Read-only compatibility for pre-retirement stored sessions and reports.
export const storedRecallModeSchema = z.preprocess(
  (value) => (value === "mastery" ? "recall" : value),
  z.enum(["recall", "drill"]),
);
