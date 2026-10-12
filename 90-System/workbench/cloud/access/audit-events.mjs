// Append-only metadata, shared by the audited readers and atomic account gates.
// No token, hash, body, file path or storage reference is accepted here.
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const revision = /^[A-Za-z0-9:._-]{1,120}$/;
const fields = [
  "eventId",
  "requestId",
  "action",
  "phase",
  "actorId",
  "grantRevision",
  "targetOwner",
  "targetKind",
  "targetId",
  "targetRevision",
  "page",
  "purpose",
  "reason",
  "createdAt",
];
const actions = new Set([
  "body_read",
  "administrator_assignment",
  "password_reset",
]);
const phases = new Set(["approved", "denied", "succeeded", "failed"]);
const bodyKinds = new Set([
  "task_body",
  "practice_body",
  "material_original",
  "material_clean_page",
]);
const purposes = new Set(["support", "moderation", "integrity_review"]);
const invalid = () => {
  throw new Error("INVALID_AUDIT_METADATA");
};
const nullable = (value, test) => value === null || test(value);
const isUuid = (value) => typeof value === "string" && uuid.test(value);
const isRevision = (value) => typeof value === "string" && revision.test(value);

export function validateAuditEvent(event) {
  if (
    !event ||
    typeof event !== "object" ||
    Array.isArray(event) ||
    Object.keys(event).length !== fields.length ||
    Object.keys(event).some((key) => !fields.includes(key)) ||
    !isUuid(event.eventId) ||
    !isUuid(event.requestId) ||
    !actions.has(event.action) ||
    !phases.has(event.phase) ||
    !nullable(event.actorId, isUuid) ||
    !nullable(event.grantRevision, isRevision) ||
    !nullable(
      event.targetOwner,
      (value) => value === "legacy:admin" || isUuid(value),
    ) ||
    !nullable(
      event.targetKind,
      (value) => value === "account" || bodyKinds.has(value),
    ) ||
    !nullable(event.targetRevision, isRevision) ||
    !nullable(
      event.page,
      (value) => Number.isInteger(value) && value >= 1 && value <= 2000,
    ) ||
    !nullable(event.purpose, (value) => purposes.has(value)) ||
    !nullable(
      event.reason,
      (value) =>
        typeof value === "string" && /^[A-Z][A-Z0-9_]{0,80}$/.test(value),
    ) ||
    typeof event.createdAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(event.createdAt) ||
    !Number.isFinite(Date.parse(event.createdAt))
  )
    invalid();
  // The historical reset API also accepts a DB-verified account slug. This
  // internal compatibility exception never changes the new HTTP UUID schemas.
  const validTargetId =
    event.action === "password_reset" && event.targetKind === "account"
      ? (value) =>
          typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)
      : isUuid;
  if (!nullable(event.targetId, validTargetId)) invalid();
  if (event.action === "body_read") {
    if (
      !nullable(event.targetKind, (value) => bodyKinds.has(value)) ||
      !nullable(event.purpose, (value) => purposes.has(value))
    )
      invalid();
  } else if (
    event.targetKind !== "account" ||
    event.page !== null ||
    event.purpose !== null
  )
    invalid();
  return Object.fromEntries(fields.map((field) => [field, event[field]]));
}

export const auditColumns = [
  "event_id",
  "request_id",
  "action",
  "phase",
  "actor_id",
  "grant_revision",
  "target_owner",
  "target_kind",
  "target_id",
  "target_revision",
  "page",
  "purpose",
  "reason",
  "created_at",
];
export function auditInsert(input) {
  const event = validateAuditEvent(input);
  return {
    sql: `INSERT INTO account_admin_audit(${auditColumns.join(",")}) VALUES(${fields.map(() => "?").join(",")})`,
    bindings: fields.map((field) => event[field]),
  };
}
export function auditRowMatches(input, row) {
  const event = validateAuditEvent(input);
  return (
    !!row &&
    auditColumns.every((column, index) => row[column] === event[fields[index]])
  );
}
