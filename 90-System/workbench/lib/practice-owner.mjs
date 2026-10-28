// A material descriptor may arrive after a session-only link has already
// opened its editor. That discovery is metadata, not a new mutation owner.
export function practiceOwnerIdentity(previous, next) {
  if (previous?.ownerIdentity) {
    if (next.sessionId && next.sessionId === previous.sessionId)
      return previous.ownerIdentity;
    if (
      previous.materialId === next.materialId &&
      previous.requestId === next.requestId &&
      (!next.sessionId || !previous.sessionId)
    )
      return previous.ownerIdentity;
  }
  return next.sessionId
    ? `session:${next.sessionId}`
    : `material:${next.materialId ?? ""}:request:${next.requestId}`;
}
