// Runs only from the explicitly dispatched, backup-first GitHub job.
import { requireDispatch } from "./release-backup.mjs";
import {
  createReviewedMigrationDatabase,
  createWranglerMigrationRequest,
} from "./migrate-cloud.mjs";
import { migrateEmailForward } from "./email-forward-migration.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
  process.env.GITHUB_SHA !== sourceRevision ||
  !process.env.UNNC_LEASE_OWNER
)
  throw Error("Exact source and lease required");
const target = {
  resourceId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
  configuration: {
    account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
    d1_databases: [
      {
        binding: "DB",
        database_name: "unncstudy-personal",
        database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      },
    ],
  },
};
const request = createWranglerMigrationRequest({
  target,
  production: true,
  diagnostics: true,
});
const db = await createReviewedMigrationDatabase({
  target,
  request,
  production: true,
  diagnostics: true,
});
const result = await migrateEmailForward(db, {
  sourceRevision,
  leaseOwner: process.env.UNNC_LEASE_OWNER,
});
console.log(JSON.stringify(result));
