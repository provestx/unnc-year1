// One read-only contract for cloud/local history and archive guards. A failed
// probe is unknown, never evidence that a migration has not run.
export async function inspectArchiveSchema(db) {
  const checkedAt = new Date().toISOString();
  try {
    const columns = await db.all("PRAGMA table_info(practice_archives)", []);
    if (!Array.isArray(columns))
      return { version: 1, state: "unknown", checkedAt };
    if (!columns.length)
      return {
        version: 1,
        state: "migration-required",
        reason: "missing-table",
        checkedAt,
      };
    if (
      columns.some(
        (c) =>
          typeof c.name !== "string" ||
          typeof c.type !== "string" ||
          !Number.isInteger(c.pk) ||
          !Number.isInteger(c.notnull),
      )
    )
      return { version: 1, state: "unknown", checkedAt };
    const compatible = [
      "session_id",
      "archived_at",
      "restored_at",
      "version",
      "op_id",
    ].every((name) => {
      const c = columns.find((c) => c.name === name);
      return (
        c?.type.toUpperCase() === "TEXT" &&
        (name === "session_id"
          ? c.pk === 1
          : name === "restored_at" || c.notnull === 1)
      );
    });
    return compatible
      ? { version: 1, state: "ready", checkedAt }
      : {
          version: 1,
          state: "migration-required",
          reason: "incompatible-schema",
          checkedAt,
        };
  } catch {
    return { version: 1, state: "unknown", checkedAt };
  }
}

export function archiveReadWarning(capability) {
  if (capability.state === "ready") return [];
  return [
    {
      area: "archives",
      message:
        capability.state === "migration-required"
          ? "回收站尚未完成升级；此列表按原始练习记录读取，归档或恢复暂不可用。"
          : "暂时无法确认回收站状态；此列表可能包含归档记录，请稍后重试。",
    },
  ];
}
