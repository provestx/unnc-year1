import type {ArchiveCapability} from '../lib/workbench-types';
// A successful schema read proves readiness/migration status. Transport failures
// remain unknown; they must never be presented as an incomplete migration.
export async function archiveCapability(db:D1Database):Promise<ArchiveCapability>{
 const checkedAt=new Date().toISOString();
 try{
  const result=await db.prepare('PRAGMA table_info(practice_archives)').all<{name:string;type:string;notnull:number;pk:number}>();
  if(result.success!==true||!Array.isArray(result.results))return {version:1,state:'unknown',checkedAt};
  const columns=result.results;
  if(!columns.length)return {version:1,state:'migration-required',reason:'missing-table',checkedAt};
  if(columns.some(c=>typeof c.name!=='string'||typeof c.type!=='string'||!Number.isInteger(c.pk)||!Number.isInteger(c.notnull)))return {version:1,state:'unknown',checkedAt};
  const compatible=['session_id','archived_at','restored_at','version','op_id'].every(name=>{const c=columns.find(c=>c.name===name);return c?.type.toUpperCase()==='TEXT'&&(name==='session_id'?c.pk===1:name==='restored_at'||c.notnull===1);});
  return compatible?{version:1,state:'ready',checkedAt}:{version:1,state:'migration-required',reason:'incompatible-schema',checkedAt};
 }catch{return {version:1,state:'unknown',checkedAt};}
}
// History visibility only. Formal evidence/reviews and learning statistics stay intact.
export async function archivePractice(db:D1Database,input:{id?:string;opId?:string;updatedAt?:string;archiveVersion?:string;archived?:boolean}){
 if(typeof input.id!=='string'||!/^[a-f0-9-]{36}$/.test(input.id)||typeof input.opId!=='string'||!/^[a-f0-9-]{36}$/.test(input.opId)||typeof input.archived!=='boolean')throw new Error('归档请求无效');
 const session=await db.prepare("SELECT s.updated_at,r.status review_status FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.owner IN ('admin','personal')").bind(input.id).first<{updated_at:string;review_status:string|null}>();if(!session)throw new Error('记录不存在');
 const old=await db.prepare('SELECT * FROM practice_archives WHERE session_id=?').bind(input.id).first<{op_id:string;version:string;restored_at:string|null}>();
 if(old?.op_id===input.opId){if((old.restored_at===null)!==input.archived)throw new Error('同一操作不能改变内容');return {version:old.version,archived:input.archived};}
 if(session.updated_at!==input.updatedAt||(old?.version||'')!==(input.archiveVersion||''))throw new Error('记录已在其他页面改变，请重新打开');
 if(session.review_status==='grading')throw new Error('批改期间不能归档，请等待结束');
 const version=new Date(Math.max(Date.now(),(Date.parse(old?.version||'')||0)+1)).toISOString();
 const result=await db.prepare("INSERT INTO practice_archives(session_id,archived_at,restored_at,version,op_id) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.updated_at=? AND s.owner IN ('admin','personal') AND COALESCE(r.status,'')!='grading') ON CONFLICT(session_id) DO UPDATE SET archived_at=CASE WHEN excluded.restored_at IS NULL THEN excluded.archived_at ELSE practice_archives.archived_at END,restored_at=excluded.restored_at,version=excluded.version,op_id=excluded.op_id WHERE practice_archives.version=?").bind(input.id,version,input.archived?null:version,version,input.opId,input.id,input.updatedAt,old?.version||'').run();
 if(!result.meta.changes)throw new Error('归档状态已改变，请刷新');return {version,archived:input.archived};
}
export async function isArchived(db:D1Database,id:string){try{return !!await db.prepare('SELECT session_id FROM practice_archives WHERE session_id=? AND restored_at IS NULL').bind(id).first();}catch(e){if(String(e).includes('no such table'))return false;throw e;}}

export async function archiveGuard(db:D1Database,column:string){try{await db.prepare('SELECT session_id FROM practice_archives LIMIT 1').first();return ` AND NOT EXISTS(SELECT 1 FROM practice_archives a WHERE a.session_id=${column} AND a.restored_at IS NULL)`;}catch(e){if(String(e).includes('no such table'))return '';throw e;}}
