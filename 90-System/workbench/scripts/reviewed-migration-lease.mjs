// The independently reviewed source owns the workflow's temporary writer row.
// Retries of that source reuse the owner, matching the serialized publish job.
export function reviewedMigrationLeaseOwner(sourceRevision) {
  if (
    typeof sourceRevision !== "string" ||
    !/^[a-f0-9]{40}$/.test(sourceRevision)
  )
    throw new Error("Reviewed migration lease source unavailable");
  return "publish-" + sourceRevision;
}

export function reviewedMigrationLeaseCheck(sourceRevision) {
  return {
    sql: "SELECT CASE WHEN (SELECT COUNT(*) FROM study_writer_lease WHERE id IS NOT 'study' OR owner IS NOT ?)=0 THEN 1 ELSE 0 END",
    bindings: [reviewedMigrationLeaseOwner(sourceRevision)],
  };
}
