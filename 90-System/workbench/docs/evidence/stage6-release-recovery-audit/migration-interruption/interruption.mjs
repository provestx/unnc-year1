import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {stage2SchemaPlan} from '/workspace/release-recovery-audit/90-System/workbench/scripts/stage2-schema-plan.mjs';
import {stage3SchemaPlan} from '/workspace/release-recovery-audit/90-System/workbench/scripts/stage3-schema-plan.mjs';
const app='/workspace/release-recovery-audit/90-System/workbench';
const db=new DatabaseSync(':memory:');
try {
 db.exec('PRAGMA foreign_keys=ON');
 for(const path of ['schema.sql','migrations/0002-isolated-account-preview.sql','migrations/0003-owner-task-content.sql','migrations/0004-student-email.sql','migrations/0005-password-reset.sql']) db.exec(fs.readFileSync(app+'/cloud/'+path,'utf8'));
 for(const step of stage2SchemaPlan())db.exec(step.sql);
 for(const name of ['0009-private-learning.sql','0010-owner-material-lifecycle.sql'])db.exec(stage3SchemaPlan(name).sql);
 const last=stage3SchemaPlan('0011-release-maintenance.sql');
 for(const query of last.statements.slice(0,3))db.exec(query);
 const partial=db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'release_*' AND type='table' ORDER BY name").all().map(r=>r.name);
 assert.equal(partial.length,3);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='trigger' AND name GLOB 'release_*'").get().n,0);
 assert.equal(db.prepare('SELECT count(*) n FROM release_maintenance').get().n,0);
 let replayError;
 try {for(const step of stage2SchemaPlan())db.exec(step.sql);db.exec(stage3SchemaPlan('0009-private-learning.sql').sql);}catch(error){replayError=error.message;}
 assert.match(replayError,/already exists/);
 process.stdout.write(JSON.stringify({scenario:'interruption after 0011 tables before guards',syntheticSQLiteOnly:true,productionReadOrWrite:false,partialTables:partial,maintenanceSingletonCount:0,installedReleaseTriggers:0,replayError,observation:'whole proposal replay cannot resume; closed bootstrap and exact migration ledger remain prerequisites'})+'\n');
}finally{db.close();}
