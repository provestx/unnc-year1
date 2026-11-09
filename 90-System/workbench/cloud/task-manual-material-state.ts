// Before the additive migration, no manual associations can be unlinked.
// Do not cache this probe: schema availability can change during rollout.
export async function manualUnlinkTableAvailable(
  db: D1Database,
): Promise<boolean> {
  const result = await db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name='task_manual_material_unlinks'",
    )
    .first<{ name: string }>();
  return result?.name === "task_manual_material_unlinks";
}

export async function manualLinkTableAvailable(
  db: D1Database,
): Promise<boolean> {
  const result = await db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name='task_manual_material_links'",
    )
    .first<{ name: string }>();
  return result?.name === "task_manual_material_links";
}

// Alias must be an internal SQL identifier, never request input.
export const manualLinkActive = (alias: "l") =>
  `NOT EXISTS (SELECT 1 FROM task_manual_material_unlinks u WHERE u.owner_id=${alias}.owner_id AND u.task_id=${alias}.task_id AND u.material_version_id=${alias}.material_version_id AND u.state='unlinked')`;
