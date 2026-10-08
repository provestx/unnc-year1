import {withPotatoCourse,potatoFilePath,potatoRevision} from '../lib/potato-bank.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const APP = process.cwd();
// 工作台位于学习目录的 90-System/workbench/；STUDY_ROOT 可覆盖。
const ROOT = path.resolve(process.env.STUDY_ROOT || path.join(APP, '../..'));
const STATE = path.resolve(process.env.WORKBENCH_STATE || path.join(APP, '.sites-runtime/personal'));
fs.mkdirSync(STATE, { recursive: true });
const db = new DatabaseSync(path.join(STATE, 'practice.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL);`);
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const optional = p => { try { return read(p); } catch { return ''; } };
const strip = s => s.replace(/\*\*|`/g, '').trim();
function tables(text) {
  const all=[]; let headers=null;
  for(const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) { headers=null; continue; }
    const cells=line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(s=>s.trim());
    if(cells.every(s=>/^:?-{3,}:?$/.test(s))) continue;
    if(!headers) { headers=cells; continue; }
    all.push(Object.fromEntries(headers.map((h,i)=>[h,cells[i]||''])));
  }
  return all;
}
export function chinaDate(d=new Date()) { return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(d); }
export function localDue(s) {
  if(!s||s==='无') return null;
  if(/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const normalized=s.replace(' ','T');
  const d=new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(normalized)?normalized+'+08:00':normalized);
  if(Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d);
}
export function isOverdue(due, now=new Date()) {
  if(!due) return false;
  if(due.length===10) return due<chinaDate(now);
  return new Date(due.replace(' ','T')+':00+08:00').getTime()<now.getTime();
}
function pageId(url='') { return url.replace(/-/g,'').match(/[a-f0-9]{32}/)?.[0]||url; }
function snapshot() { try { return JSON.parse(fs.readFileSync(path.join(APP,'.sites-runtime/notion-snapshot.json'),'utf8')); } catch {return {tasks:[],readAt:null,complete:false};} }
function files(dir) {
  const result=[]; const base=path.join(ROOT,dir);
  if(!fs.existsSync(base)) return result;
  const walk=(p)=>{for(const e of fs.readdirSync(p,{withFileTypes:true})) {if(e.name.startsWith('.')||e.name==='Archive'||e.isSymbolicLink())continue;const file=path.join(p,e.name);if(e.isDirectory())walk(file);else result.push({path:path.relative(ROOT,file),name:e.name,week:file.match(/Week\d+/)?.[0]||'长期资料',size:fs.statSync(file).size});}};
  walk(base); return result;
}
function questionFromRevision(text,id,fallback) {
  let question=fallback; const all=text.split('\n');
  // 只读 Active recall 小节；反馈、补练等小节也以题号开头，不能当题干。
  let inRecall=false; const scoped=all.filter(l=>{if(/^##\s/.test(l))inRecall=/^##\s+Active recall/i.test(l);return inRecall;});
  const lines=scoped.length?scoped:all;
  for(let i=0;i<lines.length;i++) { const line=lines[i];
    if(line.includes(id)&&(/(?:^\s*\d+[.)]|^\s*[-*])/.test(line))&&/[：:]/.test(line)) {
      const found=line.match(new RegExp(id+'\\*{0,2}\\s*[：:]\\s*(.+)')); if(found)question=strip(found[1]);
      for(let j=i+1;j<lines.length;j++){if(!/^\s+[-*]/.test(lines[j]))break;const revised=lines[j].match(/修订：(.*?)(?:；依据|；原因|）$)/);if(revised)question=strip(revised[1]);}
    }
  }
  return question;
}
export function getData() {
  const now=new Date(), today=chinaDate(now), end=chinaDate(new Date(Date.parse(today+'T12:00:00+08:00')+6*86400000));
  const home=read('00-首页.md'); const notion=snapshot();
  const courseRows=tables(read('90-System/courses.md')).filter(r=>r['简称']);
  const courses=courseRows.map(r=>({id:r['简称'],name:r['正式名'],code:r['代码'],semester:r['学期'],dir:strip(r['目录']).replace(/\/$/,''),notion:r['Notion 课程页'].match(/https:\/\/[^\s|]+/)?.[0]||null}));
  const questions=[];
  for(const c of courses) {
    const rows=tables(optional(c.dir+'/recall-tracker.md'));
    for(const r of rows) {
      if(!r.ID||!r.ID.includes('-RQ'))continue;
      const week='Week'+r.ID.match(/-W(\d+)/)?.[1]; const revision=optional(c.dir+'/'+week+'/revision.md');
      const q={id:r.ID,course:c.id,week,short:r['题干（简短）']||r['题干']||'',mastery:r['掌握度']||r['题目掌握度']||'未作答',streak:Number(r['连续正确']||0),last:r['最近复习'],next:r['下次复习'],active:r['状态']==='使用中'};
      q.question=questionFromRevision(revision,q.id,q.short);q.due=q.active&&q.next<=today;questions.push(q);
    }
    c.files=files(c.dir); c.questions=questions.filter(q=>q.course===c.id&&q.active).length;c.due=questions.filter(q=>q.course===c.id&&q.due).length;
    c.mastery=Object.fromEntries(['未作答','未掌握','模糊','掌握'].map(m=>[m,questions.filter(q=>q.course===c.id&&q.active&&q.mastery===m).length]));
  }
  const pending=tables(read('90-System/pending-items.md')).filter(r=>/^T-\d+$/.test(r.ID)).map(r=>({id:r.ID,title:r['事项'],type:r['类型'],due:r['截止']==='无'?null:r['截止'],next:r['下一步'],notion:r['Notion'],details:r['详情'],course:courses.find(c=>r['事项'].includes(c.id))?.id||null,optional:/【(?:可选|按需)】/.test(r['事项'])}));
  const ns=new Map(notion.tasks.map(t=>[pageId(t.url),t]));const matched=new Set();
  const tasks=pending.map(t=>{const n=ns.get(pageId(t.notion));if(n)matched.add(pageId(n.url));return {...t,due:n?localDue(n.due):t.due,completed:n?n.completed==='__YES__':false,verified:!!n,type:n?.type||t.type,optional:n?.requirement?n.requirement==='按需':t.optional,changed:!!n&&(n.completed==='__YES__'||localDue(n.due)!==t.due)};});
  for(const n of notion.tasks.filter(n=>!matched.has(pageId(n.url))))tasks.push({id:null,title:n.title,due:localDue(n.due),completed:n.completed==='__YES__',notion:n.url,type:n.type,optional:n.requirement==='按需',verified:true,course:courses.find(c=>n.title.includes(c.id))?.id||null,next:n.completed==='__YES__'?'已在 Notion 勾选完成':'来自 Notion，等待学习助手登记本地 ID'});
  tasks.forEach(t=>{t.overdue=!t.completed&&isOverdue(t.due,now);t.withinWeek=!t.completed&&!!t.due&&t.due.slice(0,10)>=today&&t.due.slice(0,10)<=end;});tasks.sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999'));
  const feedback=fs.readdirSync(path.join(ROOT,'90-System/Notion-Inbox')).filter(f=>/^[A-Z0-9]+-W\d+\.md$/.test(f)).map(f=>{const text=optional('90-System/Notion-Inbox/'+f);return {course:f.split('-')[0],path:'90-System/Notion-Inbox/'+f,status:text.match(/sync_status:\s*"?([^"\n]+)/)?.[1]?.trim()||'unknown',updatedAt:text.match(/updated_at:\s*"?([^"\n]+)/)?.[1]||null};});
  const week=tables(read('90-System/academic-calendar.md')).find(r=>r['官方周']&&r['起止日期']?.slice(0,10)<=today&&r['起止日期']?.slice(-10)>=today)?.['官方周']||'未登记';
  const sessions=db.prepare('SELECT id, created_at, updated_at, status, payload FROM sessions ORDER BY updated_at DESC').all().map(r=>({...JSON.parse(r.payload),id:r.id,createdAt:r.created_at,updatedAt:r.updated_at,status:r.status}));
  return {today,end,week,readAt:now.toISOString(),project:ROOT,courses,tasks,questions,feedback,sessions,sync:{notionReadAt:notion.readAt,notionComplete:notion.complete,notionTotal:notion.tasks.length,localAlignedAt:home.match(/任务对齐\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/)?.[1]||null,recordingsCheckedAt:home.match(/录音检查\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/)?.[1]||null,liveConfigured:!!process.env.NOTION_TOKEN,differences:tasks.filter(t=>t.changed).length},recordings:(home.match(/录音已导出、待课后处理：([^\n]+)/)||[])[1]||null};
}
function send(res,status,data) { res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(data)); }
function safeFile(relative) {
  if(typeof relative!=='string'||!relative||relative.includes('\0'))throw new Error('资料路径无效');
  const candidate=fs.realpathSync(path.resolve(ROOT,relative));const rel=path.relative(ROOT,candidate);
  if(rel.startsWith('..')||path.isAbsolute(rel)||rel.split(path.sep).some(p=>p.startsWith('.')))throw new Error('仅可打开项目资料');
  if(!/^(10-Semester-1|11-Semester-2|20-Admin)\//.test(rel)&&!/^90-System\/Notion-Inbox\/[A-Z0-9]+-W\d+\.md$/.test(rel))throw new Error('仅可打开学习资料');
  if(!fs.statSync(candidate).isFile())throw new Error('资料不存在');return candidate;
}
async function body(req) {let text='';for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>160000)throw new Error('回答过长');}return JSON.parse(text);}
function validateSession(payload) {
  if(!payload||!Array.isArray(payload.items)||payload.items.length<1||payload.items.length>40)throw new Error('练习题目无效');
  const known=new Map(getData().questions.filter(q=>q.active).map(q=>[q.id,q]));const seen=new Set();
  const items=payload.items.map(item=>{const q=known.get(item.id);if(!q||seen.has(q.id))throw new Error('题目不存在或重复');seen.add(q.id);if(typeof item.answer!=='string'||item.answer.length>10000||!['pending','answered','skipped'].includes(item.state))throw new Error('回答格式无效');if(item.state==='answered'&&!item.answer.trim())throw new Error('请填写回答或选择不会');return {id:q.id,question:q.question,course:q.course,week:q.week,answer:item.answer,state:item.state};});
  return {workspace:'personal',items,index:Math.max(0,Math.min(Number(payload.index)||0,items.length)),label:typeof payload.label==='string'?payload.label.slice(0,100):'回忆练习'};
}
async function notionRefresh() {
  if(!process.env.NOTION_TOKEN)throw new Error('实时连接尚未配置，可在 Notion 查看最新任务');
  const tasks=[];let cursor;
  do {const r=await fetch('https://api.notion.com/v1/data_sources/c4ed4765-5ea3-834f-9dc2-8739d683ce21/query',{method:'POST',headers:{Authorization:'Bearer '+process.env.NOTION_TOKEN,'Notion-Version':'2025-09-03','Content-Type':'application/json'},body:JSON.stringify({page_size:100,...(cursor?{start_cursor:cursor}:{})}),signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error('Notion 读取失败，请检查连接权限');const d=await r.json();for(const row of d.results){const p=row.properties;tasks.push({url:row.url,title:(p['作业名称']?.title||[]).map(t=>t.plain_text).join(''),completed:p['已完成']?.checkbox?'__YES__':'__NO__',due:p['截止日期']?.date?.start||null,requirement:p['参加要求']?.select?.name||null,type:p['类型']?.select?.name||null});}cursor=d.has_more?d.next_cursor:null;}while(cursor);
  const file=path.join(APP,'.sites-runtime/notion-snapshot.json');fs.writeFileSync(file+'.tmp',JSON.stringify({readAt:new Date().toISOString(),complete:true,source:'Notion API',tasks}));fs.renameSync(file+'.tmp',file);
}
export default function localWorkbench() {
 return {name:'local-study-workbench',apply:'serve',configureServer(server) {server.middlewares.use(async(req,res,next)=>{
  if(!req.url?.startsWith('/api/local/'))return next();
  const host=req.headers.host;const expected='http://'+host;
  if(!host||!/^127\.0\.0\.1:\d+$/.test(host)){return send(res,403,{error:'仅支持本机访问'});}
  if(req.headers.origin&&req.headers.origin!==expected)return send(res,403,{error:'来源不允许'});
  res.setHeader('X-Content-Type-Options','nosniff');
  try{const u=new URL(req.url,expected);
   if(u.pathname==='/api/local/data'&&req.method==='GET')return send(res,200,withPotatoCourse(getData()));
   if(u.pathname==='/api/local/notion-refresh'&&req.method==='POST'){await notionRefresh();return send(res,200,withPotatoCourse(getData()));}
   if(u.pathname==='/api/local/test-grade'&&req.method==='POST'){const input=await body(req);const {gradePotatoSession}=await server.ssrLoadModule('/cloud/test-grader.ts');return send(res,200,await gradePotatoSession(input,process.env));}
   if(u.pathname==='/api/local/file'&&req.method==='GET'){if(u.searchParams.get('path')===potatoFilePath){res.setHeader('Content-Type','text/plain;charset=utf-8');res.setHeader('Cache-Control','no-store');return res.end(potatoRevision);}const file=safeFile(u.searchParams.get('path'));const ext=path.extname(file);const type={'.md':'text/plain; charset=utf-8','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation'}[ext]||'application/octet-stream';res.setHeader('Content-Type',type);res.setHeader('Cache-Control','no-store');if(ext!=='.pdf')res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");return fs.createReadStream(file).pipe(res);}
   if(u.pathname==='/api/local/sessions'&&req.method==='POST'){const input=await body(req),payload=validateSession(input),id=input.id||crypto.randomUUID();if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('练习 ID 无效');const old=db.prepare('SELECT * FROM sessions WHERE id=?').get(id);if(old?.status==='awaiting-review')throw new Error('已结束的练习保留原文，请开始新一轮');if(old){const previous=JSON.parse(old.payload);if(previous.items.length!==payload.items.length||previous.items.some((item,i)=>item.id!==payload.items[i].id))throw new Error('已保存练习的题目不能替换');payload.items.forEach((item,i)=>{item.question=previous.items[i].question;});}const time=new Date().toISOString();const status=input.finish?'awaiting-review':'draft';db.prepare('INSERT INTO sessions(id,created_at,updated_at,status,payload) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,status=excluded.status,payload=excluded.payload').run(id,old?.created_at||time,time,status,JSON.stringify(payload));return send(res,200,{...payload,id,createdAt:old?.created_at||time,updatedAt:time,status});}
   return send(res,404,{error:'未找到此功能'});
  }catch(e){return send(res,400,{error:e.message||'读取失败，请重试'});}
 });}};
}
