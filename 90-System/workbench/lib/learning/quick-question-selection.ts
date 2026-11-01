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
