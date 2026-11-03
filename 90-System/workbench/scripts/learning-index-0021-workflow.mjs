import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLearningIndexes } from "./learning-index-0021.mjs";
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
    await migrateLearningIndexes(db, {
      sourceRevision,
      leaseOwner: process.env.UNNC_LEASE_OWNER,
    }),
  ),
);
