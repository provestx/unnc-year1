// Only non-sensitive reading/navigation state belongs in a location link.
export const locationDefaults={view:'today',mode:'mastery',course:'',week:'all',file:'',page:1,type:'all',q:'',pcourse:'CALC',hcourse:'',hstatus:'',hweek:'',hmode:''};
const views=['today','tasks','courses','practice','history','sync'];
export function readLocation(search){
 const p=new URLSearchParams(search),state={...locationDefaults};
 if(views.includes(p.get('view')))state.view=p.get('view');
 if(p.get('mode')==='drill')state.mode='drill';
 for(const key of ['course','pcourse','hcourse']){const value=p.get(key);if(value&&/^(all|[A-Z0-9]{1,16})$/.test(value))state[key]=value;}
 const week=p.get('week');if(week&&/^(all|Week\d{2}|长期资料)$/.test(week))state.week=week;
 const file=p.get('file');if(file&&file.length<=600&&!file.split('/').includes('..')&&!/[\x00-\x1f]/.test(file))state.file=file;
 const page=Number(p.get('page'));if(Number.isSafeInteger(page)&&page>0&&page<=10000)state.page=page;
 if(fileTypes.includes(p.get('type')))state.type=p.get('type');
 state.q=(p.get('q')||'').slice(0,100);
 if(['draft','pending','grading','failed','unimported','imported'].includes(p.get('hstatus')))state.hstatus=p.get('hstatus');
 if(/^Week\d{2}$/.test(p.get('hweek')||''))state.hweek=p.get('hweek');
 if(['mastery','drill','legacy'].includes(p.get('hmode')))state.hmode=p.get('hmode');
 return state;
}
export function locationSearch(state){
 const p=new URLSearchParams();
 for(const key of Object.keys(locationDefaults))if(state[key]!==locationDefaults[key])p.set(key,String(state[key]));
 return p.size?'?'+p.toString():'';
}
export const fileTypes=['lecture','revision','transcript','seminar','tutorial','reading','course-guide','coursework-brief','rubric','my-notes','recall','quiz','draft','feedback','exam','formula-sheet','other'];
export function studyFileType(name){
 const stem=name.toLowerCase().replace(/\.[^.]+$/,'').replace(/^week\d+-/,'');
 return fileTypes.find(type=>stem===type||stem.startsWith(type+'-'))||'other';
}
export function filterStudyFiles(files,{week='all',type='all',q=''}){
 const words=q.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
 return files.filter(f=>(week==='all'||f.week===week)&&(type==='all'||studyFileType(f.name)===type)&&words.every(w=>f.name.toLocaleLowerCase().includes(w)));
}
export function clampPage(page,count){return Math.min(Math.max(Number.isSafeInteger(page)?page:1,1),Math.max(count,1));}
export const SYNC_TIMEOUT_MS=20*60*1000;
export function convergeSync(server,optimistic){
 if(!optimistic)return server||null;
 // Same run: its server completion and progress take precedence. Older reads
 // cannot erase a just-started run; a later server run always replaces it.
 return server?.firedAt&&server.firedAt>=optimistic.firedAt?server:optimistic;
}
export function syncState(sync,now=Date.now()){
 const fired=Date.parse(sync?.firedAt||''),finished=Date.parse(sync?.finishedAt||'');
 if(!Number.isFinite(fired))return 'idle';
 if(Number.isFinite(finished)&&finished>=fired)return 'done';
 return Math.max(0,now-fired)<SYNC_TIMEOUT_MS?'running':'timeout';
}
export function parseDue(due){
 if(!due)return Infinity;
 const s=due.length===10?`${due} 23:59`:due;
 const iso=s.includes('T')?s:s.replace(' ','T')+':00+08:00';
 const time=Date.parse(iso);return Number.isFinite(time)?time:Infinity;
}
export function deadlineFocus(tasks,end,now){
 const mandatory=tasks.filter(t=>!t.completed&&!t.optional&&!t.webChecked).slice().sort((a,b)=>parseDue(a.due)-parseDue(b.due));
 const nearest=mandatory[0],overdue=mandatory.find(t=>parseDue(t.due)<now);
 return {nearest,overdue,within48h:!!nearest&&parseDue(nearest.due)>=now&&parseDue(nearest.due)-now<=48*60*60*1000,week:mandatory.filter(t=>t.due&&t.due.slice(0,10)<=end)};
}
// Drafts remain owned by their editor. Completed answers are immutable, while
// their separate review/import metadata can advance without a session timestamp.
export function convergeSessionReview(local,server){
 if(!local?.id||local.status!=='awaiting-review'||server?.id!==local.id||server.status!=='awaiting-review'||!server.review)return local;
 const previous=local.review,next=server.review;
 if(previous?.importedAt&&!next.importedAt)return local;
 const time=r=>Math.max(0,...['startedAt','gradedAt','importedAt'].map(k=>Date.parse(r?.[k]||'')||0));
 const oldTime=time(previous),newTime=time(next),phase={grading:1,failed:2,graded:3};
 if(newTime<oldTime||newTime===oldTime&&(phase[next.status]||0)<(phase[previous?.status]||0))return local;
 return JSON.stringify(previous)===JSON.stringify(next)?local:{...local,review:next};
}
