import {TASK_SOURCE,fields,notionId,fromPage,patchValues,mergeFields,properties,equal,taskView} from '../lib/tasks.mjs';
import type {Data,Task} from '../lib/workbench-types';
export type TaskEnv={DB:D1Database;NOTION_TOKEN?:string;NOTION_TASK_SYNC_ENABLED?:string};
type Op={op_id:string;entity_id:string;kind:string;base_version:string;base:string;patch:string;status:string;attempts:number;created_at:string;conflict:string|null;error:string|null;result_page_id:string|null;request_hash:string};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const now=()=>new Date().toISOString();
export const taskConnected=(env:TaskEnv)=>!!env.NOTION_TOKEN&&env.NOTION_TASK_SYNC_ENABLED==='true';
async function hash(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(v=>v.toString(16).padStart(2,'0')).join('');}
async function stamp(task:Task){const contentHash=await hash(Object.fromEntries(fields.map(k=>[k,task[k as keyof Task]])));const editedAt=task.editedAt||task.version||'';task.editedAt=editedAt;task.version=editedAt+'#'+contentHash;return contentHash;}
async function cache(env:TaskEnv,task:Task,owner:string){
 await lease(env,owner);
 const contentHash=await stamp(task);await env.DB.prepare('INSERT INTO task_versions(page_id,version,payload) VALUES(?,?,?) ON CONFLICT(page_id,version) DO NOTHING').bind(task.pageId,task.version,JSON.stringify(task)).run();
 await lease(env,owner);await env.DB.prepare('INSERT INTO task_cache(page_id,version,observed_at,content_hash,payload) VALUES(?,?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET version=excluded.version,observed_at=excluded.observed_at,content_hash=excluded.content_hash,payload=excluded.payload WHERE excluded.version>=task_cache.version').bind(task.pageId,task.editedAt,now(),contentHash,JSON.stringify(task)).run();
 await lease(env,owner);
 // Retire historical positive checks on fresh reads, including Notion reopening.
 await env.DB.prepare('DELETE FROM task_checks WHERE page_id=? AND checked_at<=? AND (synced_at IS NOT NULL OR ?=1)').bind(task.pageId,task.editedAt,task.completed?1:0).run();
}
export async function overlayTasks(env:TaskEnv,data:Data){
 try{
 await env.DB.prepare('SELECT version FROM task_versions LIMIT 1').first();
 const cached=(await env.DB.prepare('SELECT payload FROM task_cache').all<{payload:string}>()).results,ops=(await env.DB.prepare('SELECT * FROM task_operations ORDER BY created_at,op_id').all<Op>()).results;
 const tasks=new Map(data.tasks.map(t=>[notionId(t.notion),t]));
 for(const row of cached){const t=JSON.parse(row.payload),old=tasks.get(t.pageId);if(!old?.version||(old.editedAt||old.version.split('#')[0])<=(t.editedAt||t.version.split('#')[0]))tasks.set(t.pageId,{...old,...t,id:old?.id||null,webChecked:!t.completed&&!!old?.webChecked&&!old?.webSyncedAt,webCheckedAt:old?.webCheckedAt||null,webSyncedAt:null});}
 const latest=new Map<string,Op>();for(const op of ops)latest.set(op.result_page_id||op.entity_id,op);
 data.tasks=[...tasks.values()].filter(t=>!t.archived||latest.get(notionId(t.notion))?.status!=='confirmed'&&latest.has(notionId(t.notion))).map(t=>taskView(t,latest.get(notionId(t.notion)),data.courses,data.today));
 for(const op of ops.filter(o=>o.kind==='create'&&!o.result_page_id&&o.status!=='confirmed'))data.tasks.push(taskView({id:null,pageId:op.entity_id,notion:'',title:'新任务',completed:false,...JSON.parse(op.patch)},op,data.courses,data.today));
 const state=await env.DB.prepare("SELECT payload FROM task_sync_state WHERE id='sync'").first<{payload:string}>();
 const sync=state?JSON.parse(state.payload):{};
 data.taskSync={configured:taskConnected(env),schemaReady:true,pending:ops.filter(o=>['pending','uncertain'].includes(o.status)).length,failed:ops.filter(o=>['failed','conflict'].includes(o.status)).length,...sync};
 if(sync.readAt)data.sync.notionReadAt=sync.readAt;data.sync.liveConfigured=taskConnected(env);
 }catch(e){if(!String(e).includes('no such table'))throw e;data.taskSync={configured:false,schemaReady:false,pending:0,failed:0};}
}
export async function queueTask(env:TaskEnv,data:Data,input:Record<string,unknown>){
 if(!uuid(input.opId))throw new Error('操作 UUID 无效');
 const requestHash=await hash(input),old=await env.DB.prepare('SELECT * FROM task_operations WHERE op_id=?').bind(input.opId).first<Op>();
 if(old){if(old.request_hash!==requestHash)throw new Error('同一操作 ID 的内容不能改变');return old;}
 const create=input.kind==='create',entity=create?'draft:'+input.opId:notionId(input.pageId as string);
 const patch=patchValues(input.patch,data.courses,create),target=data.tasks.find(t=>t.pageId===entity||notionId(t.notion)===entity);
 let base=target;if(!create&&target?.version&&input.baseVersion!==target.version){const version=await env.DB.prepare('SELECT payload FROM task_versions WHERE page_id=? AND version=?').bind(entity,input.baseVersion).first<{payload:string}>();base=version?JSON.parse(version.payload):undefined;}
 if(!create&&(!target||!base?.version||input.baseVersion!==base.version))throw new Error('任务版本缺失或无法验证，请读取最新 Notion 后重新编辑');
 const active=await env.DB.prepare("SELECT op_id FROM task_operations WHERE entity_id=? AND status!='confirmed'").bind(entity).first();
 if(active)throw new Error('该任务还有待同步操作，请先重试或处理冲突');
 const time=now();await env.DB.prepare('INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(op_id) DO NOTHING').bind(input.opId,entity,create?'create':'update',base?.version||null,JSON.stringify(base||{}),JSON.stringify(patch),requestHash,'pending',time,time).run();
 const saved=await env.DB.prepare('SELECT * FROM task_operations WHERE op_id=?').bind(input.opId).first<Op>();if(saved?.request_hash!==requestHash)throw new Error('同一操作 ID 的内容不能改变');return saved;
}
export async function retryTask(env:TaskEnv,input:Record<string,unknown>){
 if(!uuid(input.opId))throw new Error('操作 UUID 无效');
 const op=await env.DB.prepare('SELECT * FROM task_operations WHERE op_id=?').bind(input.opId).first<Op>();if(!op)throw new Error('操作不存在');
 if(op.status==='conflict'){
  const conflicts=JSON.parse(op.conflict||'{}'),choices=input.choices as Record<string,string>;
  if(!choices||Object.keys(conflicts).some(k=>!['local','remote'].includes(choices[k])))throw new Error('请为每个冲突字段选择保留哪一端');
  const row=await env.DB.prepare('SELECT payload FROM task_cache WHERE page_id=?').bind(op.result_page_id||op.entity_id).first<{payload:string}>();if(!row)throw new Error('需先重新读取 Notion');
  const base=JSON.parse(row.payload),patch=JSON.parse(op.patch);for(const k of Object.keys(conflicts))if(choices[k]==='remote')delete patch[k];
  await env.DB.prepare("UPDATE task_operations SET entity_id=?,kind='update',base=?,base_version=?,patch=?,status='pending',conflict=NULL,error=NULL,next_attempt_at=NULL,updated_at=? WHERE op_id=? AND status='conflict'").bind(op.result_page_id||op.entity_id,JSON.stringify(base),base.version,JSON.stringify(patch),now(),op.op_id).run();
 }else await env.DB.prepare("UPDATE task_operations SET status=CASE WHEN status='uncertain' THEN 'uncertain' ELSE 'pending' END,error=NULL WHERE op_id=? AND status IN ('failed','pending','uncertain')").bind(op.op_id).run();
}
class NotionError extends Error{constructor(public status:number,public retryAfter:number,public path:string){super(status===429?'Notion限流，稍后重试':`Notion请求失败（${status}）`);}}
type RichText={plain_text?:string;text?:{content:string}};
type NotionBlock={id:string;type:string;has_children?:boolean;paragraph?:{rich_text:RichText[]};[key:string]:unknown};
type NotionPage={id:string;url:string;parent:{data_source_id:string};properties:Record<string,{type?:string;title?:RichText[];relation?:{id:string}[];has_more?:boolean;date?:{start:string}|null;checkbox?:boolean;select?:{name:string}|null}>;last_edited_time:string;archived?:boolean;in_trash?:boolean};
type NotionResponse=NotionPage&{results:(NotionPage&NotionBlock)[];has_more:boolean;next_cursor?:string;request_status?:{type:string}};
class NotionClient{
 last=0;constructor(private env:TaskEnv){}
 async call(path:string,method='GET',body?:unknown){const wait=350-(Date.now()-this.last);if(wait>0)await new Promise(r=>setTimeout(r,wait));this.last=Date.now();
 const response=await fetch('https://api.notion.com/v1/'+path,{method,headers:{Authorization:'Bearer '+this.env.NOTION_TOKEN,'Notion-Version':'2025-09-03','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw new NotionError(response.status,Number(response.headers.get('Retry-After')||0),path);return response.json() as Promise<NotionResponse>;}
}
async function lease(env:TaskEnv,owner:string,release=false){
 if(release){await env.DB.prepare("DELETE FROM study_writer_lease WHERE id='study' AND owner=?").bind(owner).run();return;}
 const held=await env.DB.prepare("SELECT owner,expires_at FROM study_writer_lease WHERE id='study'").first<{owner:string;expires_at:number}>();if(held?.owner!==owner||held.expires_at<=Date.now())throw new Error('共享写入租约失效');
}
async function setOp(env:TaskEnv,op:Op,status:string,error:string|null=null,conflict:unknown=null,resultId:string|null=null,delay=0){await env.DB.prepare('UPDATE task_operations SET status=?,error=?,conflict=?,entity_id=COALESCE(?,entity_id),result_page_id=COALESCE(?,result_page_id),updated_at=?,next_attempt_at=?,attempts=attempts+1 WHERE op_id=?').bind(status,error,conflict?JSON.stringify(conflict):null,resultId,resultId,now(),delay?new Date(Date.now()+delay).toISOString():null,op.op_id).run();}
async function remember(env:TaskEnv,client:NotionClient,id:string,data:Data,owner:string){const t=fromPage(await client.call('pages/'+id),data.courses);await cache(env,t,owner);return t;}
async function findCreated(client:NotionClient,op:Op,data:Data){let cursor;const matches=[];do{const d=await client.call('data_sources/'+TASK_SOURCE+'/query','POST',{filter:{property:'作业名称',title:{equals:JSON.parse(op.patch).title}},page_size:100,...(cursor?{start_cursor:cursor}:{})});for(const page of d.results){let blockCursor;do{const blocks=await client.call('blocks/'+page.id+'/children'+(blockCursor?'?start_cursor='+blockCursor:''));if(blocks.results.some((b:NotionBlock)=>(b.paragraph?.rich_text||[]).map((r:RichText)=>r.plain_text??r.text?.content).join('')==='工作台操作：'+op.op_id))matches.push(fromPage(page,data.courses));blockCursor=blocks.has_more?blocks.next_cursor:null;}while(blockCursor);}cursor=d.has_more?d.next_cursor:null;}while(cursor);if(matches.length>1)throw new Error('操作标记出现多个页面，请人工核对');return matches[0];}
async function applyOperation(env:TaskEnv,client:NotionClient,op:Op,data:Data,owner:string){
 const patch=JSON.parse(op.patch);let remote;
 if(op.kind==='create'){
  if(op.status==='uncertain'){remote=op.result_page_id?await remember(env,client,op.result_page_id,data,owner):await findCreated(client,op,data);if(!remote){await setOp(env,op,'uncertain','创建回包未确认；将继续回读，避免重复创建');return;}}
  else{
   await lease(env,owner);await setOp(env,op,'uncertain','正在创建，等待回读');
   const p=await client.call('pages','POST',{parent:{type:'data_source_id',data_source_id:TASK_SOURCE},properties:properties({completed:false,type:'事务',optional:false,...patch}),children:[{object:'block',type:'paragraph',paragraph:{rich_text:[{type:'text',text:{content:'工作台操作：'+op.op_id}}]}}]});
   await lease(env,owner);await setOp(env,op,'uncertain',null,null,notionId(p.id));remote=await remember(env,client,p.id,data,owner);
  }
 }else{
  remote=await remember(env,client,op.entity_id,data,owner);
  if(remote.archived){await setOp(env,op,'failed','Notion页面已归档，未写入');return;}
  const merged=mergeFields(JSON.parse(op.base),remote,patch);
  if(Object.keys(merged.conflict).length){await setOp(env,op,'conflict','同一字段在两端改变，请选择保留内容',merged.conflict);return;}
  if(Object.keys(merged.write).length){
   // Notion offers no atomic If-Match: narrow the race with a second read, then verify every changed field.
   const check=fromPage(await client.call('pages/'+op.entity_id),data.courses);await stamp(check);if(check.version!==remote.version){await cache(env,check,owner);await setOp(env,op,'pending','Notion正在修改，下一轮重新比较',null,null,1000);return;}
   await lease(env,owner);await setOp(env,op,'uncertain','写入处理中，等待回读');await client.call('pages/'+op.entity_id,'PATCH',{properties:properties(merged.write)});remote=await remember(env,client,op.entity_id,data,owner);
  }
 }
 await lease(env,owner);
 if(Object.entries(patch).some(([k,v])=>!equal(remote[k as keyof typeof remote],v))){await setOp(env,op,'conflict','回读内容与修改不一致，请核对',mergeFields(JSON.parse(op.base),remote,patch).conflict,remote.pageId);return;}
 await cache(env,remote,owner);await setOp(env,op,'confirmed',null,null,remote.pageId);
}
export async function syncTasks(env:TaskEnv,data:Data,full=false,background=false){
 if(!taskConnected(env))throw new Error('持续Notion连接尚未授权配置；当前只保存待同步队列');
 const stateBefore=await env.DB.prepare("SELECT payload FROM task_sync_state WHERE id='sync'").first<{payload:string}>();const before=stateBefore?JSON.parse(stateBefore.payload):{};
 if(before.retryAt&&Date.parse(before.retryAt)>Date.now())return {backoff:true,retryAt:before.retryAt};
 if(background&&before.readAt&&Date.now()-Date.parse(before.readAt)<30000){const queued=await env.DB.prepare("SELECT op_id FROM task_operations WHERE status IN ('pending','uncertain') LIMIT 1").first();if(!queued)return {fresh:true};}
 const owner='task-sync:'+crypto.randomUUID(),time=Date.now();
 await env.DB.prepare("INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=?").bind(owner,time+45*60000,time).run();
 const held=await env.DB.prepare("SELECT owner FROM study_writer_lease WHERE id='study'").first<{owner:string}>();if(held?.owner!==owner)return {busy:true};
 try{
 const client=new NotionClient(env),stateRow=await env.DB.prepare("SELECT payload FROM task_sync_state WHERE id='sync'").first<{payload:string}>(),state=stateRow?JSON.parse(stateRow.payload):{};
 // Validate existing schema only; never create or alter a property.
 if(full||!state.schemaCheckedAt||Date.now()-Date.parse(state.schemaCheckedAt)>86400000){const schema=await client.call('data_sources/'+TASK_SOURCE);for(const [name,type] of Object.entries({'作业名称':'title','已完成':'checkbox','截止日期':'date','开始日期':'date','课程':'relation','类型':'select','参加要求':'select'}))if(schema.properties[name]?.type!==type)throw new Error('Notion字段不兼容：'+name);state.schemaCheckedAt=now();}
 const started=now(),after=state.cursor?new Date(Date.parse(state.cursor)-2000).toISOString():null,seen=new Set<string>();let cursor;
 do{const page=await client.call('data_sources/'+TASK_SOURCE+'/query','POST',{page_size:100,sorts:[{timestamp:'last_edited_time',direction:'ascending'}],...(!full&&after?{filter:{timestamp:'last_edited_time',last_edited_time:{on_or_after:after}}}:{}),...(cursor?{start_cursor:cursor}:{})});if(page.request_status?.type==='incomplete')throw new Error('Notion查询不完整，游标未推进');for(const row of page.results){await lease(env,owner);const t=fromPage(row,data.courses);seen.add(t.pageId);await cache(env,t,owner);}cursor=page.has_more?page.next_cursor:null;}while(cursor);
 if(full){const rows=(await env.DB.prepare('SELECT page_id FROM task_cache').all<{page_id:string}>()).results;for(const row of rows.filter(r=>!seen.has(r.page_id)))await remember(env,client,row.page_id,data,owner);}
 const operations=(await env.DB.prepare("SELECT * FROM task_operations WHERE status IN ('pending','uncertain','failed') AND (status!='failed' OR next_attempt_at IS NOT NULL) AND (next_attempt_at IS NULL OR next_attempt_at<=?) ORDER BY created_at,op_id LIMIT 8").bind(now()).all<Op>()).results;
 for(const op of operations){try{await applyOperation(env,client,op,data,owner);}catch(e){await lease(env,owner);const current=await env.DB.prepare('SELECT status FROM task_operations WHERE op_id=?').bind(op.op_id).first<{status:string}>();await setOp(env,op,current?.status==='uncertain'&&!(e instanceof NotionError&&e.path==='pages'&&e.status<500)?'uncertain':'failed',e instanceof Error?e.message:'同步失败',null,null,e instanceof NotionError&&e.status<500&&e.status!==429?0:Math.max(e instanceof NotionError?e.retryAfter*1000:0,Math.min(3600000,1000*2**Math.min(op.attempts,10))));}}
 await lease(env,owner);const next={schemaCheckedAt:state.schemaCheckedAt,cursor:started,readAt:now(),lastReconciledAt:full?now():state.lastReconciledAt||null};await env.DB.prepare("INSERT INTO task_sync_state(id,payload) VALUES('sync',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").bind(JSON.stringify(next)).run();return next;
 }catch(e){await lease(env,owner);const retryAt=new Date(Date.now()+Math.max(e instanceof NotionError?e.retryAfter*1000:0,60000)).toISOString();await env.DB.prepare("INSERT INTO task_sync_state(id,payload) VALUES('sync',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload").bind(JSON.stringify({...before,lastError:e instanceof Error?e.message:'同步失败',retryAt})).run();throw e;}finally{await lease(env,owner,true);}
}
export async function taskBody(env:TaskEnv,id:string){
 if(!taskConnected(env)||!notionId(id))throw new Error('Notion正文连接未配置');
 const client=new NotionClient(env);await client.call('pages/'+id).then(p=>fromPage(p,[]));
 const blocks=await client.call('blocks/'+id+'/children?page_size=100');
 return {blocks:blocks.results.map((b:NotionBlock)=>({type:b.type,text:((b[b.type] as {rich_text?:RichText[]})?.rich_text||[]).map((r:RichText)=>r.plain_text??r.text?.content??'').join(''),hasChildren:!!b.has_children})),hasMore:blocks.has_more,readOnly:true};
}
