// Runs only from the explicitly dispatched, backup-first GitHub job.
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateEmailForward } from "./email-forward-migration.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
  process.env.GITHUB_SHA !== sourceRevision ||
  !process.env.UNNC_LEASE_OWNER
)
  throw Error("Exact source and lease required");
// Reuse the existing fixed-target, single-delivery JSON batch transport. This
// keeps the complete fenced batch in the HTTP body, avoiding argv size limits.
const db = await personalDatabase(undefined, { diagnostics: true });
const result = await migrateEmailForward(db, {
  sourceRevision,
  leaseOwner: process.env.UNNC_LEASE_OWNER,
});
console.log(JSON.stringify(result));
