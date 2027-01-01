-- Preserve the existing write rejection without building a per-account GLOB.
DROP TRIGGER account_erased_no_execution;
CREATE TRIGGER account_erased_no_execution BEFORE INSERT ON workbench_snapshot
WHEN substr(NEW.id,1,length('stage2-budget:execution.'))='stage2-budget:execution.'
 AND EXISTS (
   SELECT 1 FROM account_erasure e
   WHERE substr(NEW.id,1,length('stage2-budget:execution.'||e.user_id||'.'))
         ='stage2-budget:execution.'||e.user_id||'.'
 )
BEGIN SELECT RAISE(ABORT,'account-erased'); END;
