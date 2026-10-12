// 发布到 unncstudy.online。
//   node scripts/publish-cloud.mjs                 只列出与上次发布的差异，不上传
//   node scripts/publish-cloud.mjs --yes           已停用：不再导入本地学习目录
//   node scripts/publish-cloud.mjs --code-only --yes  只发布代码，沿用上次上传的资料和快照
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {assertLocalStudyWebsiteImportAllowed} from './local-study-website-policy.mjs';
import {lease} from '../../cloud-backup/lease.mjs';
const args=process.argv.slice(2),yes=args.includes('--yes'),codeOnly=args.includes('--code-only');
if(yes&&!codeOnly)assertLocalStudyWebsiteImportAllowed();
const {collect,prepare,patchConfig}=await import('./prepare-cloud.mjs');
const state='.sites-runtime/cloud',snapshotFile=path.join(state,'snapshot.json'),privateDir='dist/client/__private';
const previous=fs.existsSync(snapshotFile)?JSON.parse(fs.readFileSync(snapshotFile,'utf8')):null;
const wrangler=(...a)=>run(process.execPath,['node_modules/wrangler/bin/wrangler.js',...a]);
function run(cmd,a,env={}){const r=spawnSync(cmd,a,{stdio:'inherit',env:{...process.env,...env}});if(r.status!==0)throw new Error('命令失败：'+a.slice(0,3).join(' '));}
function diff(){
 const next=collect(),old=previous?.fileAssets||{},now=next.fileAssets;
 const added=Object.keys(now).filter(p=>!old[p]),changed=Object.keys(now).filter(p=>old[p]&&old[p].url!==now[p].url),removed=Object.keys(old).filter(p=>!now[p]);
 const oq=new Map((previous?.questions||[]).map(q=>[q.id,q])),questions=next.data.questions.filter(q=>{const o=oq.get(q.id);return !o||o.mastery!==q.mastery||o.next!==q.next||o.question!==q.question||o.active!==q.active;});
 const key=t=>t.id||t.notion,ot=new Map((previous?.tasks||[]).map(t=>[key(t),t])),nt=new Map(next.data.tasks.map(t=>[key(t),t]));
 const tasks={added:[...nt.keys()].filter(k=>!ot.has(k)),removed:[...ot.keys()].filter(k=>!nt.has(k)),changed:[...nt.keys()].filter(k=>ot.has(k)&&(ot.get(k).due!==nt.get(k).due||ot.get(k).completed!==nt.get(k).completed))};
 const {notionReadAt,localAlignedAt}=next.data.sync,notionStale=!!localAlignedAt&&(!notionReadAt||Date.parse(notionReadAt)<Date.parse(localAlignedAt.replace(' ','T')+':00+08:00'));
 return {added,changed,removed,questions,tasks,notionStale,notionReadAt,localAlignedAt};
}
function report(d){
 const list=(title,items)=>items.length?`${title}（${items.length}）：\n${items.map(i=>'  - '+i).join('\n')}`:`${title}：无`;
 return [`上次导入：${previous?.importedAt||'未记录'}`,list('新增资料',d.added),list('变更资料',d.changed),list('移除资料',d.removed),`回忆题变化：${d.questions.length} 题${d.questions.length?'（'+d.questions.slice(0,12).map(q=>q.id).join('、')+(d.questions.length>12?' 等':'')+'）':''}`,`任务：新增 ${d.tasks.added.length}，移除 ${d.tasks.removed.length}，截止或完成状态变化 ${d.tasks.changed.length}`,d.notionStale?`⚠ Notion 任务快照（${d.notionReadAt||'无'}）早于本地任务对齐（${d.localAlignedAt}），快照中的截止时间可能覆盖较新的本地记录。`:'Notion 任务快照不早于本地任务对齐。'].join('\n');
}
// 新构建会清空 dist；保留上次快照引用的资料，避免导入新快照前出现短暂缺文件。
function backupPrivate(strict){if(!previous)return null;const dir=fs.mkdtempSync(path.join(os.tmpdir(),'unncstudy-private-'));for(const {url} of Object.values(previous.fileAssets)){const from=path.join('dist/client',url);if(!fs.existsSync(from)){if(strict)throw new Error('上次发布的资料不在 dist 中，请改用完整发布：'+url);continue;}fs.mkdirSync(path.dirname(path.join(dir,url)),{recursive:true});fs.copyFileSync(from,path.join(dir,url));}return dir;}
function restorePrivate(dir){if(!dir||!fs.existsSync(path.join(dir,'__private')))return;fs.cpSync(path.join(dir,'__private'),privateDir,{recursive:true});fs.rmSync(dir,{recursive:true,force:true});}
function build(){run(process.execPath,['scripts/run-framework.mjs','build'],{CLOUDFLARE_DEPLOY:'1'});}
async function assertPublishLease(){if(process.env.UNNC_LEASE_OWNER){await lease('renew',process.env.UNNC_LEASE_OWNER);await lease('assert',process.env.UNNC_LEASE_OWNER);}}

if(codeOnly){
 if(!previous)throw new Error('还没有完整发布过，不能只发布代码。');
 console.log('只发布代码：沿用上次导入（'+(previous.importedAt||'时间未记录')+'）的资料与快照。');
 if(!yes){console.log('确认后加 --yes 执行。');process.exit(0);}
 const kept=backupPrivate(true);build();restorePrivate(kept);patchConfig();
 const missing=Object.values(previous.fileAssets).filter(a=>!fs.existsSync(path.join('dist/client',a.url)));if(missing.length)throw new Error(`缺少 ${missing.length} 份上次发布的资料，已停止。`);
 await assertPublishLease();
 wrangler('deploy','--config','dist/server/wrangler.json');
 console.log('代码已发布；资料与快照未改变。');
}else{
 const d=diff();console.log(report(d));
 if(!yes){console.log('\n以上为预览，未上传。本地资料导入网站已停用。');process.exit(0);}
 const kept=backupPrivate(false);build();restorePrivate(kept);prepare();
 await assertPublishLease();
 wrangler('deploy','--config','dist/server/wrangler.json');
 await assertPublishLease();
 wrangler('d1','execute','DB','--remote','--config','dist/server/wrangler.json','--file',path.join(state,'seed.sql'),'-y');
 const record=`## ${new Date().toISOString()}\n${report(d)}\n\n`;fs.appendFileSync(path.join(state,'publish-log.md'),record);
 console.log('\n已发布并导入新快照；记录追加到 '+path.join(state,'publish-log.md'));
}
