import { z } from "zod";
import { uuid } from "../lib/stage2-contracts";

// Server-produced only; it is carried in the existing task snapshot and its
// immutable receipt, so task edits cannot create a competing schedule state.
export const reviewTaskLinkSchema = z
  .object({
    version: z.literal(1),
    materialVersionId: uuid,
    setId: uuid,
    setRevision: z.string().min(1).max(120),
    questionId: z.string().min(1).max(120),
    sessionId: uuid,
    answerId: uuid,
    // Optional grouping only. The anchor is an actual answer in this round.
    shortReviewId: uuid.optional(),
  })
  .strict();
export type ReviewTaskLink = z.infer<typeof reviewTaskLinkSchema>;
export type ReviewTaskCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export function sameReviewQuestion(a: ReviewTaskLink, b: ReviewTaskLink) {
  return (
    a.materialVersionId === b.materialVersionId &&
    a.setId === b.setId &&
    a.setRevision === b.setRevision &&
    a.questionId === b.questionId
  );
}
export function sameReviewCycle(a: ReviewTaskLink, b: ReviewTaskLink) {
  return (
    sameReviewQuestion(a, b) &&
    a.sessionId === b.sessionId &&
    a.answerId === b.answerId
  );
}

export type ReviewTaskCompletion = {
  expectedPayload: string | null;
  nextPayload: string | null;
  receiptPayload: string | null;
  legacyReceiptPayload?: string;
};
