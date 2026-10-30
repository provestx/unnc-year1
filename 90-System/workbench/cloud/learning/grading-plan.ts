// Keep a single user-requested grading call within the configured output limit.
// A length finish is still a failure, never a complete or silently retried grade.
export function gradeOutputTokens(
  answerCount: number,
  configuredMaximum: number,
): number {
  // A full round may contain up to 20 answers.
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
