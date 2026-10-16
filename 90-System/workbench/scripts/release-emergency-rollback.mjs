// Deliberate one-click 1.0 service recovery. Normal releases never select 1.0.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import {
  cloudflare,
  workerName,
  requireDispatch,
  releaseConfig,
} from "./release-backup.mjs";
import {
  selectVersion,
  readActiveVersion,
} from "./release-retained-upload.mjs";
import { EMERGENCY_KEY, publicVersion } from "./release-1-1.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";

export async function emergencyRollback({
  query = d1,
  read = cloudflare,
  assertLease,
  select = selectVersion,
  active = readActiveVersion,
  readPublic = publicVersion,
  directory,
}) {
  const saved = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    EMERGENCY_KEY,
  ]);
  const point = JSON.parse(saved.results?.[0]?.payload ?? "null");
  if (
    point?.version !== "1.0" ||
    !/^[a-f0-9-]{36}$/.test(point.versionId ?? "") ||
    !/^[a-f0-9]{40}$/.test(point.commit ?? "")
  )
    throw new Error("No verified 1.0 recovery point exists");
  const version = await read(
    `/workers/scripts/${workerName}/versions/${encodeURIComponent(point.versionId)}`,
  );
  if (!version?.annotations?.["workers/message"]?.endsWith(` ${point.commit}`))
    throw new Error("Saved 1.0 version provenance did not read back");
  await assertLease();
  const config = releaseConfig(path.join(directory, "selection"));
  try {
    await select(point.versionId, config);
  } catch {
    /* Selection can succeed before its response is lost. */
  }
  if ((await active()).id !== point.versionId)
    throw new Error("Emergency traffic selection did not read back");
  await readPublic({ expectedCommit: point.commit, attempts: 12 });
  await setReleaseMaintenance(query, false);
  return { status: "emergency-1.0-restored", commit: point.commit };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    const directory = process.env.RELEASE_BACKUP_DIR;
    const backup = JSON.parse(
      fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
    );
    if (
      backup.sha !== process.env.GITHUB_SHA ||
      !backup.recovery?.bookmark ||
      !fs.statSync(path.join(directory, "database.sql")).size
    )
      throw new Error("Recovery backup is incomplete");
    const result = await emergencyRollback({
      directory,
      assertLease: async () => {
        await lease("assert", process.env.UNNC_LEASE_OWNER);
      },
    });
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `紧急恢复完成：1.0，commit ${result.commit}。数据库与私人资产均保留；恢复前完整备份见本 run 的 7 天 artifact。\n回滚后的课程列表可能显示通用 Private course 占位，不含私人课程真实名称或代码。\n`,
    );
    console.log(JSON.stringify(result));
  } catch {
    console.error(
      "Emergency 1.0 recovery was not confirmed; inspect current traffic and public version before further action",
    );
    process.exitCode = 1;
  }
}
