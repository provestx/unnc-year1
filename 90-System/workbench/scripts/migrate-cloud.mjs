// Approved additive migration only. Never exports private records or reads secrets.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {d1} from '../../cloud-backup/cloud-api.mjs';
import {lease} from '../../cloud-backup/lease.mjs';

const migrationFile=new URL('../cloud/migrations/0001-task-sync-and-practice-archives.sql',import.meta.url);
const approvedHash='89e04694ef674363e3df0549660af64e2da071968a33730c0a80b8a9ab8e619a';
const expected=['task_cache','task_versions','task_operations','task_sync_state','practice_archives','study_writer_lease'];
const indexes=['task_operations_queue','task_operations_entity','task_operations_active'];
export async function migrateTaskSchema({query=d1,assertLease=()=>lease('assert',process.env.UNNC_LEASE_OWNER),sql=fs.readFileSync(migrationFile,'utf8')}={}){
 if(createHash('sha256').update(sql).digest('hex')!==approvedHash)throw new Error('迁移内容与已评审版本不一致，停止');
 await assertLease();
 const before=(await query("SELECT name,type FROM sqlite_master WHERE type IN ('table','index')")).results;
 const protectedTables=['cloud_sessions','cloud_reviews','practice_archives','task_cache','task_versions','task_operations','task_sync_state'].filter(t=>before.some(r=>r.type==='table'&&r.name===t));
 const counts=async()=>Object.fromEntries(await Promise.all(protectedTables.map(async t=>[t,(await query(`SELECT count(*) n FROM ${t}`)).results[0].n])));
 const oldCounts=await counts();
 for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean)){await assertLease();await query(statement);}
 const after=(await query("SELECT name,type FROM sqlite_master WHERE type IN ('table','index')")).results;
 if(expected.some(t=>!after.some(r=>r.type==='table'&&r.name===t))||indexes.some(t=>!after.some(r=>r.type==='index'&&r.name===t)))throw new Error('迁移回读缺少表或索引，停止部署');
 const columns=(await query('PRAGMA table_info(practice_archives)')).results;
 if(!['session_id','archived_at','restored_at','version','op_id'].every(name=>{const c=columns.find(c=>c.name===name);return c?.type==='TEXT'&&(name==='session_id'?c.pk===1:name==='restored_at'||c.notnull===1);}))throw new Error('既有回收站表结构不兼容，停止部署，不擅自修改');
 const newCounts=await counts();
 if(protectedTables.some(t=>newCounts[t]<oldCounts[t]))throw new Error('原有记录数量减少，停止部署并核对');
 return {migration:'0001',sha256:approvedHash,createdTables:expected.filter(t=>!before.some(r=>r.type==='table'&&r.name===t)),createdIndexes:indexes.filter(t=>!before.some(r=>r.type==='index'&&r.name===t)),countsBefore:oldCounts,countsAfter:newCounts};
}
