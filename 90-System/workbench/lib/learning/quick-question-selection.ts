// Diagnostic rounds cover the remaining bank before offering repeats.
// Manual selection always has access to the entire original question set.
export function diagnosticQuestions(
  questionIds: readonly string[],
  covered: ReadonlySet<string> | null,
) {
  // Unknown progress must not silently preselect previously covered items.
  if (covered === null) return [];
  const remaining = questionIds.filter((id) => !covered.has(id));
  return remaining.length ? remaining : questionIds;
}

/** Select evenly across the current ordered question set. */
export function quickQuestionSelection(
  questionIds: readonly string[],
  count: number,
  round = 0,
): string[] {
  const ids = [...new Set(questionIds)];
  const size = Math.min(
    ids.length,
    Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
  );
  if (!size) return [];
  const offset = Number.isSafeInteger(round)
    ? ((round % ids.length) + ids.length) % ids.length
    : 0;
  return Array.from(
    { length: size },
    (_, index) =>
      ids[(Math.floor((index * ids.length) / size) + offset) % ids.length]!,
  );
}
