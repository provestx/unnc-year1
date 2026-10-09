// GitHub runner 的固定服务入口；凭据只从环境读取，绝不写入仓库或输出。
import fs from 'node:fs';
import {createSign} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export const TIMETABLE='t80ii25qt25cblev6huf7n9qmu6lotje@import.calendar.google.com';
export const SOURCES={tasks:'c4ed4765-5ea3-834f-9dc2-8739d683ce21',courses:'febd4765-5ea3-8331-8e51-8712968fb9a4',feedback:'8cbf1aaf-9828-4ead-9860-f0cfe41c64c5',weaknesses:'af4a7754-964d-4a62-942a-8a0bab32cd57'};
export function required(env,name){if(!env[name])throw new Error('缺少Secret／变量：'+name);return env[name];}
async function response(r,label){if(!r.ok)throw new Error(`${label}失败（HTTP ${r.status}），检查权限与共享范围`);return r.status===204?{}:r.json();}
export async function notion(method,route,body,{env=process.env,fetcher=fetch}={}){
 const read=method==='GET'&&/^\/(?:pages|blocks|data_sources|databases|views|users)\/[a-zA-Z0-9_?=&%/.-]+$/.test(route);
 const query=method==='POST'&&(route==='/search'||/^\/data_sources\/[a-f0-9-]+\/query$/.test(route));
 const write=(method==='POST'&&route==='/pages')||(method==='PATCH'&&/^\/(?:pages|blocks)\/[a-f0-9-]+(?:\/children)?$/.test(route));
 const view=method==='PATCH'&&/^\/views\/[a-f0-9-]+$/.test(route)&&body&&Object.keys(body).every(k=>k==='filter');
 if(!(read||query||write||view)||route.includes('..'))throw new Error('Notion路由不允许；禁止删除及数据库结构修改');
 if(body&&(body.archived===true||body.in_trash===true))throw new Error('不允许删除／归档Notion页面');
 return response(await fetcher('https://api.notion.com/v1'+route,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+required(env,'NOTION_API_TOKEN'),'Notion-Version':'2026-03-11','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}),'Notion');
}
async function calendarToken(env,fetcher){
 const account=JSON.parse(required(env,'GOOGLE_SERVICE_ACCOUNT_JSON'));
 const now=Math.floor(Date.now()/1000),enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const input=enc({alg:'RS256',typ:'JWT'})+'.'+enc({iss:account.client_email,scope:'https://www.googleapis.com/auth/calendar.events',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
 const assertion=input+'.'+createSign('RSA-SHA256').update(input).sign(account.private_key,'base64url');
 const token=await response(await fetcher('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})}),'Google认证');
 if(!token.access_token)throw new Error('Google未返回访问令牌');return token.access_token;
}
export async function calendar(method,route,body,{env=process.env,fetcher=fetch}={}){
 const match=route.match(/^\/calendars\/([^/]+)\/events(?:\/([a-zA-Z0-9_-]+))?(?:\?[^#]*)?$/);
 if(!match||route.includes('..'))throw new Error('仅允许Calendar事件接口');
 const id=decodeURIComponent(match[1]),primary=required(env,'GOOGLE_CALENDAR_ID');
 const query=new URL('https://calendar.invalid'+route).searchParams;
 if(query.has('sendUpdates')||query.has('sendNotifications')||query.has('conferenceDataVersion'))throw new Error('不允许发送通知或创建会议');
 if(![primary,TIMETABLE].includes(id)||!['GET','POST','PATCH'].includes(method)||id===TIMETABLE&&method!=='GET')throw new Error('日历范围不允许；课表只读');
 if(method!=='GET'){
  const event=body||{};
  if(event.attendees||event.sendUpdates||event.conferenceData)throw new Error('不允许发送邀请或创建会议');
  if(method==='PATCH'){
   const existing=await calendar('GET','/calendars/'+match[1]+'/events/'+match[2],undefined,{env,fetcher});
   if(!existing.description?.match(/T-\d{3}/)||!existing.description?.includes('notion.com/'))throw new Error('只允许修改学习系统DDL事件');
  }else if(!event.summary?.startsWith('【DDL】')||!event.description?.match(/T-\d{3}/)||!event.description?.includes('notion.com/'))throw new Error('新建事件须含DDL标题、T-ID及Notion来源');
 }
 const token=await calendarToken(env,fetcher);
 return response(await fetcher('https://www.googleapis.com/calendar/v3'+route,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}),'Calendar');
}
export async function d1(sql,params=[],{env=process.env,fetcher=fetch}={}){
 const account=env.CLOUDFLARE_ACCOUNT_ID||'b47e61f0f5f8d4c78c85f941a07ffa50';
 const settings=JSON.parse(fs.readFileSync(new URL('../workbench/data/cloud-settings.json',import.meta.url),'utf8'));
 const data=await response(await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${settings.database_id}/query`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+required(env,'CLOUDFLARE_API_TOKEN'),'Content-Type':'application/json'},body:JSON.stringify({sql,params})}),'Cloudflare D1');
 if(!data.success||!data.result?.[0]?.success)throw new Error('Cloudflare D1查询失败');return data.result[0];
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const [service,method,route,file]=process.argv.slice(2);if(!['notion','calendar'].includes(service))throw new Error('用法：node cloud-api.mjs notion|calendar METHOD /route [临时JSON文件]');const body=file?JSON.parse(fs.readFileSync(file,'utf8')):undefined;console.log(JSON.stringify(await ({notion,calendar}[service])(method,route,body)));}catch(e){console.error(e.message);process.exitCode=1;}
}
