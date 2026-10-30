// Bound each paid call while retaining headroom for reasoning and structure.
// A length finish is still a failure, never a complete or silently retried grade.
export function gradeOutputTokens(
  answerCount: number,
  configuredMaximum: number,
): number {
  // Existing queued jobs may contain up to 20 answers from before batching.
  if (
    !Number.isSafeInteger(answerCount) ||
    answerCount < 1 ||
    answerCount > 20 ||
    !Number.isSafeInteger(configuredMaximum) ||
    configuredMaximum < 1 ||
    configuredMaximum > 8192
  )
    throw new Error("Invalid grading output plan");
  return Math.min(configuredMaximum, answerCount === 1 ? 6144 : 8192);
}
