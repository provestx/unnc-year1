-- Forward migration proposal only. OCR revisions never replace archived intake rows.
CREATE TABLE material_ocr_revisions (
 revision_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 receipt_id TEXT NOT NULL,
 intake_id TEXT NOT NULL,
 original_id TEXT NOT NULL,
 original_sha256 TEXT NOT NULL CHECK(length(original_sha256)=64 AND original_sha256 NOT GLOB '*[^a-f0-9]*'),
 operation_id TEXT NOT NULL,
 source_hash TEXT NOT NULL CHECK(length(source_hash)=64 AND source_hash NOT GLOB '*[^a-f0-9]*'),
 state TEXT NOT NULL CHECK(state IN ('preparing','queued','running','unknown','failed','complete')),
 row_revision TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 FOREIGN KEY(receipt_id,owner_id,version_id) REFERENCES material_upload_receipts(receipt_id,owner_id,version_id),
 FOREIGN KEY(original_id,owner_id,intake_id) REFERENCES material_originals(original_id,owner_id,intake_id),
 UNIQUE(owner_id,operation_id),
 CHECK(COALESCE(json_extract(payload,'$.revisionId')=revision_id AND json_extract(payload,'$.ownerId')=owner_id
   AND json_extract(payload,'$.versionId')=version_id AND json_extract(payload,'$.receiptId')=receipt_id
   AND json_extract(payload,'$.intakeId')=intake_id AND json_extract(payload,'$.originalId')=original_id
   AND json_extract(payload,'$.originalSha256')=original_sha256 AND json_extract(payload,'$.operationId')=operation_id
   AND json_extract(payload,'$.sourceHash')=source_hash AND json_extract(payload,'$.state')=state
   AND json_extract(payload,'$.rowRevision')=row_revision,0))
);
CREATE INDEX material_ocr_revisions_source ON material_ocr_revisions(owner_id,version_id,original_sha256,state);
-- Failed and completed plans also retain their operation identity. Starting a
-- fresh plan could replay already billed children; retry belongs to the plan.
CREATE UNIQUE INDEX material_ocr_revisions_source_once ON material_ocr_revisions(owner_id,version_id);
