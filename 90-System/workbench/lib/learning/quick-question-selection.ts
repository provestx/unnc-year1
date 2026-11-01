/** Select evenly across the current ordered question set. */
export function quickQuestionSelection(
  questionIds: readonly string[],
  count: number,
): string[] {
  const ids = [...new Set(questionIds)];
  const size = Math.min(
    ids.length,
    Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
  );
  if (!size) return [];
  return Array.from(
    { length: size },
    (_, index) => ids[Math.floor((index * ids.length) / size)]!,
  );
}
