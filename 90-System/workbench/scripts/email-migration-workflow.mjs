// Runs only from the explicitly dispatched, backup-first GitHub job.
import { migrateScopedSharedEmail } from "./scoped-shared-email-forward-migration.mjs";
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateEmailForward } from "./email-forward-migration.mjs";
import { migrateTutorialCompletionForward } from "./tutorial-completion-forward-migration.mjs";
import { migrateInvitationForward } from "./invitation-forward-migration.mjs";
import { migrateRegistrationEmailForward } from "./registration-email-forward-migration.mjs";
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
const step = process.env.EMAIL_MIGRATION_STEP || "0016";
if (!["0016", "0017", "0018", "0019", "0020"].includes(step))
  throw Error("Unknown email migration step");
const migrate =
  step === "0020"
    ? migrateScopedSharedEmail
    : step === "0019"
      ? migrateRegistrationEmailForward
      : step === "0018"
        ? migrateTutorialCompletionForward
        : step === "0017"
          ? migrateInvitationForward
          : migrateEmailForward;
const result = await migrate(db, {
  sourceRevision,
  leaseOwner: process.env.UNNC_LEASE_OWNER,
});
console.log(JSON.stringify(result));
