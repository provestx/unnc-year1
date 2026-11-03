-- Candidate only. Apply through the coordinated migration workflow.
CREATE TABLE IF NOT EXISTS material_large_upload_operations (
  owner_id TEXT NOT NULL REFERENCES auth_users(id),
  operation_id TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
  revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('starting','uploading','writing','completing','verifying','complete','published','unknown','failed')),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  PRIMARY KEY(owner_id,operation_id),
  CHECK(COALESCE(json_extract(payload,'$.ownerId')=owner_id AND json_extract(payload,'$.operationId')=operation_id AND json_extract(payload,'$.requestHash')=request_hash AND json_extract(payload,'$.revision')=revision AND json_extract(payload,'$.state')=state,0))
);
