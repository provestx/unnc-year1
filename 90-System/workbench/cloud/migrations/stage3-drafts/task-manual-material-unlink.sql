-- Candidate only: deploy backup and reader compatibility before applying.
-- The original association and its immutable receipts remain intact.
CREATE TABLE IF NOT EXISTS task_manual_material_unlinks (
 owner_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 material_version_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('linked','unlinked')),
 updated_at TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 PRIMARY KEY(owner_id,task_id,material_version_id),
 FOREIGN KEY(owner_id,task_id,material_version_id)
   REFERENCES task_manual_material_links(owner_id,task_id,material_version_id)
);
