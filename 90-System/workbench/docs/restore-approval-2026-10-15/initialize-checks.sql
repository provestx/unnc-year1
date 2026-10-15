-- Check 1; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "account_task_content")=? THEN 1 ELSE 0 END;

-- Check 2; bindings: [2]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_form_tokens")=? THEN 1 ELSE 0 END;

-- Check 3; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_password_reset_tokens")=? THEN 1 ELSE 0 END;

-- Check 4; bindings: [261]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_rate_limits")=? THEN 1 ELSE 0 END;

-- Check 5; bindings: [2]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_revoked_legacy")=? THEN 1 ELSE 0 END;

-- Check 6; bindings: [3]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_sessions")=? THEN 1 ELSE 0 END;

-- Check 7; bindings: [7]
SELECT CASE WHEN (SELECT COUNT(*) FROM "auth_users")=? THEN 1 ELSE 0 END;

-- Check 8; bindings: [5]
SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_reviews")=? THEN 1 ELSE 0 END;

-- Check 9; bindings: [6]
SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_sessions")=? THEN 1 ELSE 0 END;

-- Check 10; bindings: [1]
SELECT CASE WHEN (SELECT COUNT(*) FROM "cloud_sync")=? THEN 1 ELSE 0 END;

-- Check 11; bindings: [10]
SELECT CASE WHEN (SELECT COUNT(*) FROM "login_attempts")=? THEN 1 ELSE 0 END;

-- Check 12; bindings: [1]
SELECT CASE WHEN (SELECT COUNT(*) FROM "practice_archives")=? THEN 1 ELSE 0 END;

-- Check 13; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "recall_followups")=? THEN 1 ELSE 0 END;

-- Check 14; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "study_writer_lease")=? THEN 1 ELSE 0 END;

-- Check 15; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "task_cache")=? THEN 1 ELSE 0 END;

-- Check 16; bindings: [6]
SELECT CASE WHEN (SELECT COUNT(*) FROM "task_checks")=? THEN 1 ELSE 0 END;

-- Check 17; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "task_operations")=? THEN 1 ELSE 0 END;

-- Check 18; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "task_sync_state")=? THEN 1 ELSE 0 END;

-- Check 19; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "task_versions")=? THEN 1 ELSE 0 END;

-- Check 20; bindings: [0]
SELECT CASE WHEN (SELECT COUNT(*) FROM "user_files")=? THEN 1 ELSE 0 END;

-- Check 21; bindings: [7]
SELECT CASE WHEN (SELECT COUNT(*) FROM "user_workbench_snapshots")=? THEN 1 ELSE 0 END;

-- Check 22; bindings: [11]
SELECT CASE WHEN (SELECT COUNT(*) FROM "workbench_snapshot")=? THEN 1 ELSE 0 END;

-- Check 23; bindings: ["account_profiles","account_grant_state","account_capability_grants","platform_owner","account_legacy_owner_map","account_admin_audit","account_access_operations","course_catalog","course_aliases","material_versions","material_originals","material_upload_receipts","material_legacy_ids","material_initial_questions","material_intakes","material_intake_artifacts","material_intake_operations","material_task_links","material_model_calls","material_contributors","private_learning_sessions","private_learning_mastery","private_learning_operations","material_question_proofs","private_learning_model_calls","platform_legacy_owner","legacy_owner_sessions","legacy_owner_operations","legacy_owner_audit","account_lifecycle","material_lifecycle","material_lifecycle_operations",32]
SELECT CASE WHEN (SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name IN (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))=? THEN 1 ELSE 0 END;

-- Check 24; bindings: ["b5df231b-8d0f-4161-aa90-484dd67aca89","9f19296613aec7b8f30aeb117e2b1ee59a51f43ec8b241e35a7628aabb0fd538","restore-0d0aab6-20261015","406fda58-5b82-4190-81bc-70321d1dae6c"]
SELECT CASE WHEN (SELECT COUNT(*) FROM release_backup_evidence)=0 AND (
 ((SELECT COUNT(*) FROM release_maintenance)=0 AND (SELECT COUNT(*) FROM release_maintenance_operations)=0)
 OR ((SELECT COUNT(*) FROM release_maintenance)=1 AND (SELECT COUNT(*) FROM release_maintenance_operations)=1 AND EXISTS(
 SELECT 1 FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id
 WHERE m.singleton=1 AND m.state='closed' AND m.revision=? AND m.manifest_hash=? AND m.deployment_revision=?
 AND m.receipt_state='confirmed' AND m.operation_id=? AND o.action='initialize' AND o.expected_revision IS NULL
 AND m.revision=o.new_revision AND m.manifest_hash=o.manifest_hash AND m.deployment_revision=o.deployment_revision
 AND m.request_hash=o.request_hash AND m.receipt=o.receipt
 AND json_valid(o.receipt) AND json_extract(o.receipt,'$.version')=1
 AND json_extract(o.receipt,'$.operationId')=o.operation_id AND json_extract(o.receipt,'$.action')='initialize'
 AND json_extract(o.receipt,'$.expectedRevision') IS NULL AND json_extract(o.receipt,'$.newRevision')=m.revision
 AND json_extract(o.receipt,'$.state')='closed' AND json_extract(o.receipt,'$.manifestHash')=m.manifest_hash
 AND json_extract(o.receipt,'$.deploymentRevision')=m.deployment_revision AND json_extract(o.receipt,'$.requestHash')=m.request_hash
 ))) THEN 1 ELSE 0 END;

-- Check 25; bindings: ["stage2-budget:platform-ai-budget"]
SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) THEN 1 ELSE 0 END;
