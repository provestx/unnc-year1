export type ReviewEvidenceEvent = {
  id: string;
  day: string;
  anchorDay?: string;
  order: number;
  result:
    | "dont_know"
    | "incorrect"
    | "partial"
    | "correct"
    | "pending"
    | "unknown"
    | "failed";
  condition: "unknown" | "independent" | "hinted";
};
export function projectReview(
  events: readonly ReviewEvidenceEvent[],
): { date: string; reason: string; evidenceId: string; stage: number } | null;
export function selectDailyReviews<
  T extends { id: string; date: string; kind: string; minutes: number },
>(
  items: readonly T[],
  today: string,
  maxItems?: number,
  maxMinutes?: number,
): { selected: T[]; deferred: T[]; estimatedMinutes: number };
