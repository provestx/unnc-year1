-- User-selected associations, distinct from source extraction evidence.
CREATE TABLE IF NOT EXISTS task_manual_material_links (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 task_id TEXT NOT NULL,
 material_version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 created_at TEXT NOT NULL,
 PRIMARY KEY(owner_id,task_id,material_version_id)
);
