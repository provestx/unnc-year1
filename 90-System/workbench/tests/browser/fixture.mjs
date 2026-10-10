// Isolated local Worker/D1 only. Never uses remote bindings, study documents,
// user passwords, Notion, routine triggers or real model credentials.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
export async function testWorker(){
 const app=path.resolve(import.meta.dirname,'../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'unnc-browser-'));
 const env={...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false',CLOUDFLARE_CF_FETCH_ENABLED:'false',WRANGLER_LOG_PATH:path.join(temp,'logs'),XDG_CONFIG_HOME:path.join(temp,'config'),WRANGLER_REGISTRY_PATH:path.join(temp,'registry'),MINIFLARE_REGISTRY_PATH:path.join(temp,'miniflare')};
 // Do not inherit credentials even if the calling shell has them configured.
 for(const name of ['CLOUDFLARE_API_TOKEN','CLOUDFLARE_API_KEY','CLOUDFLARE_EMAIL','GRADER_API_KEY','IMPORT_ROUTINE_TOKEN','NOTION_TOKEN'])delete env[name];
 const assets=path.join(temp,'assets');fs.cpSync(path.join(app,'dist/client'),assets,{recursive:true});fs.mkdirSync(path.join(assets,'__private/files'),{recursive:true});fs.mkdirSync(path.join(assets,'__private/preview'),{recursive:true});
 fs.writeFileSync(path.join(assets,'__private/files/revision.md'),'# Synthetic revision\n\nBrowser fixture only.\n\nADMIN_PRIVATE_REVISION_MARKER\n');
 const publicRevision='# Synthetic revision\n\nBrowser fixture only.\n';fs.writeFileSync(path.join(assets,'__private/preview/revision.md'),publicRevision);
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>'];
 for(let n=0;n<3;n++){objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 9 0 R >> >> /Contents ${4+n*2} 0 R >>`);const text=`BT /F1 24 Tf 40 400 Td (Synthetic page ${n+1}) Tj ET`;objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);}
 objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');let pdf='%PDF-1.4\n';const offsets=[0];
 objects.forEach((o,n)=>{offsets.push(pdf.length);pdf+=`${n+1} 0 obj\n${o}\nendobj\n`;});const start=pdf.length;pdf+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;offsets.slice(1).forEach(o=>pdf+=`${String(o).padStart(10,'0')} 00000 n \n`);pdf+=`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;fs.writeFileSync(path.join(assets,'__private/files/lecture.pdf'),pdf);
 const files=[{path:'synthetic/Week03/week03-lecture-01-intro.pdf',name:'week03-lecture-01-intro.pdf',week:'Week03',size:pdf.length},{path:'synthetic/Week03/revision.md',name:'revision.md',week:'Week03',size:50},{path:'synthetic/Week04/week04-transcript-01-class.md',name:'week04-transcript-01-class.md',week:'Week04',size:50}];
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const due=new Date(Date.parse(today+'T12:00:00+08:00')+4*86400000).toISOString().slice(0,10)+' 23:59';
 const questions=Array.from({length:6},(_,n)=>({id:`CALC-W03-RQ0${n+1}`,course:'CALC',week:'Week03',short:'Synthetic',question:`Explain synthetic concept ${n+1}.`,originalQuestion:`Explain synthetic concept ${n+1}.`,hasReliableOriginal:true,mastery:'未作答',streak:0,last:'',next:today,active:true,due:true}));
 const snapshot={today,courses:[{id:'CALC',name:'Synthetic calculus',code:'TEST',semester:'1',dir:'synthetic',notion:null,files,questions:6,due:6,mastery:{未作答:6}}],questions,tasks:[{id:'T-TEST',title:'第5天合成截止任务',type:'作业',due,next:'',notion:'https://app.notion.com/p/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',course:'CALC',optional:false,completed:false,verified:true,overdue:false,withinWeek:true,changed:false}],sessions:[],feedback:[],sync:{notionReadAt:null,notionComplete:true,notionTotal:1,localAlignedAt:null,recordingsCheckedAt:null,liveConfigured:false,differences:0},fileAssets:Object.fromEntries(files.map(f=>[f.path,{url:'/__private/files/'+(f.name.endsWith('.pdf')?'lecture.pdf':'revision.md'),type:f.name.endsWith('.pdf')?'application/pdf':'text/markdown'}])),previewAssets:Object.fromEntries(files.map(f=>[f.path,{url:f.name.endsWith('.pdf')?'/__private/files/lecture.pdf':'/__private/preview/revision.md',type:f.name.endsWith('.pdf')?'application/pdf':'text/markdown',version:crypto.createHash('sha256').update(f.name.endsWith('.pdf')?pdf:publicRevision).digest('hex')}])),reviewCoverage:{},formalEvents:{}};
 const quote=s=>"'"+s.replaceAll("'","''")+"'";
 fs.writeFileSync(path.join(temp,'seed.sql'),fs.readFileSync(path.join(app,'cloud/schema.sql'),'utf8')+`\nINSERT INTO workbench_snapshot(id,payload) VALUES('personal',${quote(JSON.stringify(snapshot))});`);
 const config=JSON.parse(fs.readFileSync(path.join(app,'dist/server/wrangler.json'),'utf8'));
 Object.assign(config,{name:'unnc-browser-local-only',main:path.join(app,'dist/server/index.js'),assets:{binding:'ASSETS',run_worker_first:true,directory:assets},d1_databases:[{binding:'DB',database_name:'synthetic-only',database_id:'00000000-0000-4000-8000-000000000088'}],vars:{SESSION_SECRET:'synthetic-test-only',LOGIN_PASSWORD_HASH:crypto.createHash('sha256').update('synthetic-admin-only').digest('hex'),PREVIEW_PASSWORD_HASH:crypto.createHash('sha256').update('synthetic-preview-only').digest('hex')}});
 const configPath=path.join(temp,'wrangler.json');fs.writeFileSync(configPath,JSON.stringify(config));
 const wrangler=path.join(app,'node_modules/wrangler/bin/wrangler.js'),persist=path.join(temp,'state');
 const seed=spawnSync(process.execPath,[wrangler,'d1','execute','DB','--local','--config',configPath,'--persist-to',persist,'--file',path.join(temp,'seed.sql')],{cwd:temp,env,encoding:'utf8'});if(seed.status!==0)throw new Error('Local fixture setup failed: '+seed.stderr);
 const log=fs.openSync(path.join(temp,'worker.log'),'w'),port=Number(process.env.TEST_PORT||5194);
 const server=spawn(process.execPath,[wrangler,'dev','--config',configPath,'--local','--persist-to',persist,'--port',String(port),'--ip','127.0.0.1','--inspector-port','0'],{cwd:temp,env,stdio:['ignore',log,log]});
 const url=`http://localhost:${port}`;
 for(let n=0;n<120;n++){try{await fetch(url);break;}catch{if(n===119)throw new Error('Local Worker did not start');await new Promise(r=>setTimeout(r,250));}}
 return {url,temp,files,async close(){server.kill('SIGTERM');await new Promise(resolve=>{server.once('exit',resolve);setTimeout(resolve,2000);});fs.closeSync(log);fs.rmSync(temp,{recursive:true,force:true});}};
}
