// The independently approved migration operation owns its temporary writer row.
// Retries of that exact operation retain the owner; another approval cannot.
export function reviewedMigrationLeaseOwner(approvalId) {
  if (
    typeof approvalId !== "string" ||
    !/^[A-Za-z0-9:._-]{1,99}$/.test(approvalId)
  )
    throw new Error("Reviewed migration lease approval unavailable");
  return "production-migration:" + approvalId;
}

export function reviewedMigrationLeaseCheck(approvalId) {
  return {
    sql: "SELECT CASE WHEN (SELECT COUNT(*) FROM study_writer_lease WHERE id IS NOT 'study' OR owner IS NOT ?)=0 THEN 1 ELSE 0 END",
    bindings: [reviewedMigrationLeaseOwner(approvalId)],
  };
}
