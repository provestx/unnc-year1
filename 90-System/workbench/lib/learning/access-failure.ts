import {
  LearningClientError,
  LearningIdentityMismatchError,
} from "./client";

// Hide the original only when the session or owner grant is gone. A 403
// SOURCE_UNAVAILABLE envelope is an unreadable original, not a login change.
export function isPrivateMaterialAccessFailure(error: unknown): boolean {
  if (error instanceof LearningIdentityMismatchError) return true;
  if (!(error instanceof LearningClientError)) return false;
  if (error.code === "SOURCE_UNAVAILABLE") return false;
  return (
    error.code === "AUTH_REQUIRED" ||
    error.code === "FORBIDDEN" ||
    error.status === 401
  );
}
