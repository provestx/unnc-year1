import type { BodyTarget, DataOwner } from "../../lib/stage2-contracts";
export type AuditEvent = {
  eventId: string;
  requestId: string;
  action: "body_read" | "administrator_assignment" | "password_reset";
  phase: "approved" | "denied" | "succeeded" | "failed";
  actorId: string | null;
  grantRevision: string | null;
  targetOwner: DataOwner | null;
  targetKind: BodyTarget["kind"] | "account" | null;
  targetId: string | null;
  targetRevision: string | null;
  page: number | null;
  purpose: "support" | "moderation" | "integrity_review" | null;
  reason: string | null;
  createdAt: string;
};
export function validateAuditEvent(event: AuditEvent): AuditEvent;
export const auditColumns: readonly string[];
export function auditInsert(event: AuditEvent): {
  sql: string;
  bindings: readonly (string | number | null)[];
};
export function auditRowMatches(event: AuditEvent, row: unknown): boolean;
