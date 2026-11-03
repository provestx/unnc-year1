// Candidate entry for the existing release workflow after protected backup and
// independent review are wired in. This file alone is not a workflow trigger.
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? "") || process.env.GITHUB_SHA !== sourceRevision || !process.env.UNNC_LEASE_OWNER)
  throw Error("Exact source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
console.log(JSON.stringify(await migrateLargeUploads(db, { sourceRevision, leaseOwner: process.env.UNNC_LEASE_OWNER })));
