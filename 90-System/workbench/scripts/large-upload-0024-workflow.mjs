// Initial additive schema only. This workflow does not enable uploads or claim
// to back up any existing R2 originals or in-flight multipart objects.
import { requireDispatch } from "./release-backup.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
requireDispatch();
const sourceRevision = process.env.EXPECTED_RELEASE_SHA;
if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? "") || process.env.GITHUB_SHA !== sourceRevision || !process.env.UNNC_LEASE_OWNER)
  throw Error("Exact source and lease required");
const db = await personalDatabase(undefined, { diagnostics: true });
console.log(JSON.stringify(await migrateLargeUploads(db, { sourceRevision, leaseOwner: process.env.UNNC_LEASE_OWNER, requireNew: true })));
