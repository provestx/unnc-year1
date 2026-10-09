import fs from 'node:fs';
import {notion,calendar,d1,TIMETABLE,SOURCES,required} from './cloud-api.mjs';
import {lease} from './lease.mjs';
const selected=process.env.UNNC_MODE;
if(selected&&!['check','import','sync'].includes(selected))throw new Error('运行模式无效');
const mode=selected|| (process.env.GITHUB_EVENT_SCHEDULE==='45 23 * * *'?'check':'sync');
const owner=required(process.env,'UNNC_LEASE_OWNER');
let locked=false;
function output(key,value){fs.appendFileSync(required(process.env,'GITHUB_OUTPUT'),`${key}=${value}\n`);}
try{
 required(process.env,'NOTION_API_TOKEN');required(process.env,'CLOUDFLARE_API_TOKEN');
 for(const id of Object.values(SOURCES))await notion('GET','/data_sources/'+id);
 if(mode!=='import'){
  required(process.env,'GOOGLE_SERVICE_ACCOUNT_JSON');required(process.env,'GOOGLE_CALENDAR_ID');
  for(const id of [process.env.GOOGLE_CALENDAR_ID,TIMETABLE])await calendar('GET','/calendars/'+encodeURIComponent(id)+'/events?maxResults=1');
 }
 const lock=await lease('acquire',owner);if(!lock.held){console.log('另一学习助手正在写入，本次安全退出；未调用模型。');output('ready','false');process.exit(0);}
 locked=true;
 if(mode==='import'){
  const pending=await d1("SELECT COUNT(*) AS count FROM cloud_reviews WHERE status='graded' AND imported_at IS NULL");
  if(!pending.results[0].count){await lease('release',owner);console.log('没有待入账轮次，未调用模型。');output('ready','false');process.exit(0);}
 }
 const file=required(process.env,'RUNNER_TEMP')+'/unnc-codex-prompt.md';
 const base=fs.readFileSync(new URL('./prompt.md',import.meta.url),'utf8');
 fs.writeFileSync(file,`本轮模式：${mode}；租约owner：${owner}。\n\n`+base);
 output('prompt',file);output('ready','true');output('mode',mode);
}catch(e){if(locked)try{await lease('release',owner);}catch{}console.error(e.message);process.exitCode=1;}
