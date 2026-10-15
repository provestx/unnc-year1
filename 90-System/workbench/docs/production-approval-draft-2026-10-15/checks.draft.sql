-- DRAFT ONLY: no approval; historical baseline assumptions; no SQL executed.
-- Check 1; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "account_task_content")=? THEN 1 ELSE 0 END

-- Check 2; candidate bindings [2]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_form_tokens")=? THEN 1 ELSE 0 END

-- Check 3; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_password_reset_tokens")=? THEN 1 ELSE 0 END

-- Check 4; candidate bindings [261]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_rate_limits")=? THEN 1 ELSE 0 END

-- Check 5; candidate bindings [2]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_revoked_legacy")=? THEN 1 ELSE 0 END

-- Check 6; candidate bindings [3]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_sessions")=? THEN 1 ELSE 0 END

-- Check 7; candidate bindings [7]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_users")=? THEN 1 ELSE 0 END

-- Check 8; candidate bindings [5]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_reviews")=? THEN 1 ELSE 0 END

-- Check 9; candidate bindings [6]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_sessions")=? THEN 1 ELSE 0 END

-- Check 10; candidate bindings [1]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_sync")=? THEN 1 ELSE 0 END

-- Check 11; candidate bindings [10]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "login_attempts")=? THEN 1 ELSE 0 END

-- Check 12; candidate bindings [1]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "practice_archives")=? THEN 1 ELSE 0 END

-- Check 13; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "recall_followups")=? THEN 1 ELSE 0 END

-- Check 14; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "study_writer_lease")=? THEN 1 ELSE 0 END

-- Check 15; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "task_cache")=? THEN 1 ELSE 0 END

-- Check 16; candidate bindings [6]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "task_checks")=? THEN 1 ELSE 0 END

-- Check 17; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "task_operations")=? THEN 1 ELSE 0 END

-- Check 18; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "task_sync_state")=? THEN 1 ELSE 0 END

-- Check 19; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "task_versions")=? THEN 1 ELSE 0 END

-- Check 20; candidate bindings [0]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "user_files")=? THEN 1 ELSE 0 END

-- Check 21; candidate bindings [7]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "user_workbench_snapshots")=? THEN 1 ELSE 0 END

-- Check 22; candidate bindings [11]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM "workbench_snapshot")=? THEN 1 ELSE 0 END

-- Check 23; candidate bindings ["account_profiles","account_grant_state","account_capability_grants","platform_owner","account_legacy_owner_map","account_admin_audit","account_access_operations","course_catalog","course_aliases","material_versions","material_originals","material_upload_receipts","material_legacy_ids","material_initial_questions","material_intakes","material_intake_artifacts","material_intake_operations","material_task_links","material_model_calls","material_contributors","private_learning_sessions","private_learning_mastery","private_learning_operations","material_question_proofs","private_learning_model_calls","platform_legacy_owner","legacy_owner_sessions","legacy_owner_operations","legacy_owner_audit","account_lifecycle","material_lifecycle","material_lifecycle_operations",32]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))=? THEN 1 ELSE 0 END

-- Check 24; candidate bindings ["4cc057eb-47f8-428d-a868-e61e0b7c5375","d4f59f7b41250cc27cc1d8279c8f3ce63b66db8a7867e5ba4fa62fde411336e9","production-8b8f6ed-4cc057eb","38cd03d1-7831-4070-ba01-42d877f14ee3"]
-- SELECT CASE WHEN (SELECT COUNT(*) FROM release_backup_evidence)=0 AND (
--  ((SELECT COUNT(*) FROM release_maintenance)=0 AND (SELECT COUNT(*) FROM release_maintenance_operations)=0)
--  OR ((SELECT COUNT(*) FROM release_maintenance)=1 AND (SELECT COUNT(*) FROM release_maintenance_operations)=1 AND EXISTS(
--  SELECT 1 FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id
--  WHERE m.singleton=1 AND m.state='closed' AND m.revision=? AND m.manifest_hash=? AND m.deployment_revision=?
--  AND m.receipt_state='confirmed' AND m.operation_id=? AND o.action='initialize' AND o.expected_revision IS NULL
--  AND m.revision=o.new_revision AND m.manifest_hash=o.manifest_hash AND m.deployment_revision=o.deployment_revision
--  AND m.request_hash=o.request_hash AND m.receipt=o.receipt
--  AND json_valid(o.receipt) AND json_extract(o.receipt,'$.version')=1
--  AND json_extract(o.receipt,'$.operationId')=o.operation_id AND json_extract(o.receipt,'$.action')='initialize'
--  AND json_extract(o.receipt,'$.expectedRevision') IS NULL AND json_extract(o.receipt,'$.newRevision')=m.revision
--  AND json_extract(o.receipt,'$.state')='closed' AND json_extract(o.receipt,'$.manifestHash')=m.manifest_hash
--  AND json_extract(o.receipt,'$.deploymentRevision')=m.deployment_revision AND json_extract(o.receipt,'$.requestHash')=m.request_hash
--  ))) THEN 1 ELSE 0 END

-- Check 25; candidate bindings ["stage2-budget:platform-ai-budget"]
-- SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) THEN 1 ELSE 0 END
