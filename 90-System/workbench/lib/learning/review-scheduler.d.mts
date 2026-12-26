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
export type ReviewQueueItem = {
  id: string;
  date: string;
  originalDate?: string;
  kind?: string;
  reason?: string;
  source?: string;
  materialVersionId?: string;
  minutes?: number;
};
export function projectReview(
  events: readonly ReviewEvidenceEvent[],
): {
  date: string;
  reason: string;
  evidenceId: string;
  stage: number;
  intervalDays: number;
} | null;
export function reviewKindFromReason(reason: string | undefined | null): string;
export function orderReviewQueue<T extends ReviewQueueItem>(
  items: readonly T[],
  today: string,
): T[];
export function selectDailyReviews<T extends ReviewQueueItem>(
  items: readonly T[],
  today: string,
  maxItems?: number,
  maxMinutes?: number,
): { selected: T[]; deferred: T[]; estimatedMinutes: number };
