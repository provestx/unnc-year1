-- Forward only. Keep completed text (including a blank scan) distinct
-- from a claim that can be taken over when its lease expires.
CREATE TABLE IF NOT EXISTS exam_ocr_pages (
 owner_id TEXT NOT NULL REFERENCES auth_users(id),
 version_id TEXT NOT NULL REFERENCES material_versions(version_id),
 source_key TEXT NOT NULL,
 page INTEGER NOT NULL CHECK(typeof(page)='integer' AND page BETWEEN 1 AND 2000),
 lease TEXT,
 expires INTEGER,
 content TEXT,
 PRIMARY KEY(owner_id,version_id,source_key,page),
 CHECK(
   (content IS NOT NULL AND lease IS NULL AND expires IS NULL)
   OR (content IS NULL AND lease IS NOT NULL AND expires IS NOT NULL)
 )
);
