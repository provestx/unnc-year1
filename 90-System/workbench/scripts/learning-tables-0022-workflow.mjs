import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLearningTables } from "./learning-tables-0022.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
  process.env.GITHUB_SHA !== sourceRevision ||
  !process.env.UNNC_LEASE_OWNER
)
  throw Error("Exact source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
console.log(
  JSON.stringify(
    await migrateLearningTables(db, {
      sourceRevision,
      leaseOwner: process.env.UNNC_LEASE_OWNER,
    }),
  ),
);
