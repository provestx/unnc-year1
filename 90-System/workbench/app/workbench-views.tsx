"use client";
import {useEffect,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {BookOpen,FileText,ExternalLink,Brain,Save,Download,CheckCircle2,RefreshCw,Link2,FolderOpen,NotebookPen,Target,ArrowLeft} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogHeader} from '@/components/ui/dialog';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {Progress} from '@/components/ui/progress';
import type {Data,Course,StudyFile,Session,Review,CloudSync,RecallMode,Item,DrillAttempt,ReviewItem} from '@/lib/workbench-types';
import {drillPassed} from '@/lib/recall.mjs';
import {guidedReviewItems} from '@/lib/drill.mjs';
import {DrillFeedback,DrillAttempts} from './drill-feedback';
import {PdfReader} from './pdf-reader';
const formatTime=(s:string|null|undefined)=>s?new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'尚未读取';
function fileUrl(p:string){return '/api/local/file?path='+encodeURIComponent(p)}
function sessionInput(s:Session){return {...s,items:s.items.map(({drillAttempts,...i})=>i)};}
function download(name:string,text:string,type='text/markdown;charset=utf-8'){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);}
export function CoursesView({data,onHistory}:{data:Data;onHistory?:(course:string)=>void}) {
 const [selected,setSelected]=useState<Course|null>(null),[week,setWeek]=useState('all'),[preview,setPreview]=useState<StudyFile|null>(null),[text,setText]=useState(''),[loading,setLoading]=useState(false),[error,setError]=useState('');
 async function open(f:StudyFile){setPreview(f);setText('');setError('');if(f.name.endsWith('.md')){setLoading(true);try{const r=await fetch(fileUrl(f.path));if(!r.ok)throw new Error('资料读取失败');setText(await r.text());}catch(e){setError(e instanceof Error?e.message:'资料读取失败');}finally{setLoading(false);}}}
 const weeks=selected?[...new Set(selected.files.map(f=>f.week))].sort():[];
 const filtered=selected?.files.filter(f=>week==='all'||f.week===week)||[];
 return <><div className="course-layout"><div className="course-grid">{data.courses.map(c=><button key={c.id} onClick={()=>{setSelected(c);setWeek('all')}} className={'course-card'+(selected?.id===c.id?' selected':'')}><div className="course-card-head"><span>{c.id}</span><BookOpen size={20}/></div><h2>{c.name}</h2><p>{c.code==='未知'?'课程已登记':c.code}</p><div className="course-counts"><span>{c.files.length} 份资料</span><span>{c.due?`${c.due} 题待复习`:c.questions?'本轮无到期题':'尚未出回忆题'}</span></div><div className="mastery-track" aria-label={`${c.id} 题目状态`}>{Object.entries(c.mastery).filter(([,n])=>n>0).map(([m,n])=><span key={m} className={'mastery-'+m} style={{width:`${n/c.questions*100}%`}} title={`${m} ${n}题`}/>)}</div></button>)}</div><div className="mastery-legend">{['未作答','未掌握','模糊','掌握'].map(m=><span key={m}><i className={'mastery-'+m}/>{m}</span>)}</div></div>{selected?<section className="files-panel"><div className="section-heading"><div><div className="eyebrow">{selected.id}</div><h2>{selected.name}</h2></div><div className="course-history-actions">{onHistory&&<Button variant="outline" size="sm" onClick={()=>onHistory(selected.id)}>练习记录<ArrowLeft size={14} className="rotate-180"/></Button>}{selected.notion&&<a className="notion-link" href={selected.notion} target="_blank" rel="noreferrer">Notion 课程页<ExternalLink size={15}/></a>}</div></div><div className="files-toolbar"><span>{filtered.length} 份资料</span><Select value={week} onValueChange={setWeek}><SelectTrigger aria-label="按教学周查看"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">全部教学周</SelectItem>{weeks.map(w=><SelectItem value={w} key={w}>{w==='长期资料'?w:w.replace('Week','官方 Week ')}</SelectItem>)}</SelectContent></Select></div>{filtered.length?<div className="file-list">{filtered.map(f=><button className="file-row" key={f.path} onClick={()=>open(f)}><FileText size={19}/><div><strong>{f.name}</strong><span>{f.week} · {f.size<1024?`${f.size} B`:`${Math.round(f.size/1024)} KB`}</span></div><span className="file-action">阅读</span></button>)}</div>:<div className="empty-state"><FolderOpen/><h3>课程已登记，等待资料</h3><p>收到课程资料后，这里会显示对应文件。</p></div>}</section>:<div className="empty-state"><BookOpen/><h3>选择一门课程，打开资料</h3><p>{data.storageMode==='cloud'?'课程资料来自本次上传的个人资料库。':'课件、整理笔记和原始转录都保留在原来的学习目录。'}</p></div>}<Dialog open={!!preview} onOpenChange={o=>{if(!o)setPreview(null)}}><DialogContent className="reader-dialog"><DialogHeader><DialogTitle>{preview?.name}</DialogTitle><DialogDescription>{preview?.week} · 原始资料按原文件展示</DialogDescription></DialogHeader>{loading?<p>正在读取…</p>:error?<p role="alert">{error}</p>:preview?.name.endsWith('.md')?<div className="markdown-reader"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{a:({href,children})=>{let url=href||'';if(url&&!/^https?:/.test(url)&&!url.startsWith('#')){const parts=(preview.path.split('/').slice(0,-1).join('/')+'/'+url).split('/');const resolved:string[]=[];for(const p of parts){if(p==='..')resolved.pop();else if(p!=='.')resolved.push(p);}url=fileUrl(resolved.join('/'));}return <a href={url} target="_blank" rel="noreferrer">{children}</a>}}}>{text}</ReactMarkdown></div>:preview?.name.endsWith('.pdf')?<PdfReader url={fileUrl(preview.path)} name={preview.name}/>:preview&&/\.(png|jpe?g)$/i.test(preview.name)?<img className="image-reader" src={fileUrl(preview.path)} alt={preview.name}/>:<p>此格式可以下载后用对应应用打开。</p>}{preview&&<a className="reader-open" href={fileUrl(preview.path)} target="_blank" rel="noreferrer">在新标签页打开原文件<ExternalLink size={15}/></a>}</DialogContent></Dialog></>;
}
function sessionState(r:Review|null|undefined){return r?.status==='graded'?(r.importedAt?'已批改 · 已写入记录':'已批改 · 待写入记录'):r?.status==='grading'?'批改中':r?.status==='failed'?'批改失败':'待批改';}
export function syncRunning(s:CloudSync|null|undefined,now:string){return !!s?.firedAt&&!(s.finishedAt&&s.finishedAt>=s.firedAt)&&Date.parse(now)-Date.parse(s.firedAt)<1200000;}
export async function startSync(path:string,body?:unknown){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});const d=await r.json() as CloudSync & {error?:string};if(!r.ok)throw new Error(d.error);return {firedAt:d.firedAt,url:d.url,finishedAt:d.finishedAt} as CloudSync;}

function ReviewPanel({session,cloud,preview,grading,error,onGrade,onBack,sync,now,importing,onImport}:{session:Session;cloud:boolean;preview?:boolean;grading:boolean;error:string;onGrade:()=>void;onBack:()=>void;sync:CloudSync|null;now:string;importing:boolean;onImport:()=>void}){
 const review=session.review,graded=review?.status==='graded',awaitingImport=cloud&&!preview&&graded&&!review.importedAt,running=syncRunning(sync,now),count=(v:string)=>review?.items.filter(i=>i.verdict===v).length||0,skipped=session.items.filter(i=>i.state!=='answered').length;
 const isDrill = session.mode === 'drill';
 const guided=session.drillFlow==='guided-v1';
 const uniqueIds = [...new Set(session.items.map(i=>i.id))];

 return <>{preview?<div className="finished-heading"><CheckCircle2 size={28}/><h2>{graded?'预览批改结果（仅本页）':grading?'模型批改中…':'预览模式：回答仅在当前页面保留'}</h2><p>{graded&&guided?`本轮逐项补练已结束；${session.items.filter(drillPassed).length}/${session.items.length} 个要点答对。掌握度、连续正确次数与复习安排沿用原记录。${preview?'结果只保留在当前页面。':review.importedAt?'补练原文已写入学习记录。':'每次原答、补答和反馈已保存在云端；可点“立即入账”追加补练记录。'}`:graded?`正确 ${count('正确')} · 部分正确 ${count('部分正确')} · 错误 ${count('错误')}${skipped?` · 未作答/跳过 ${skipped}`:''}。结果只显示在本页，不保存、不入账，掌握度和复习日期仍是 admin 当前状态；刷新或退出即清空。`:grading?'按课程整理笔记逐题批改，通常一两分钟，请留在此页。':'本轮回答只在当前页面。可以请云端模型批改：回答只为这次批改发送给模型，结果只显示在本页，不保存、不入账、不改变任何记录。刷新或退出即清空；需要保留可以导出到本机。'}</p></div>:<div className="finished-heading"><CheckCircle2 size={28}/><h2>{graded?(guided?'精细追问补练结果':isDrill?'精细追问批改结果':session.mode==='mastery'?'掌握检测批改结果':'旧版练习批改结果'):grading||review?.status==='grading'?'云端批改中…':(isDrill?'精细追问回答已保存':session.mode==='mastery'?'掌握检测回答已保存':'旧版练习回答已保存')}</h2><p>{graded&&guided?`本轮逐项补练已结束；${session.items.filter(drillPassed).length}/${session.items.length} 个要点答对。掌握度、连续正确次数与复习安排沿用原记录。${review.importedAt?'补练原文已写入学习记录。':running?'学习助手正在同步补练原文。':'每次原答、补答和反馈已保存在云端；可点“立即入账”追加补练记录。'}`:graded?`正确 ${count('正确')} · 部分正确 ${count('部分正确')} · 错误 ${count('错误')}${skipped?` · 未作答/跳过 ${skipped}`:''}。${isDrill?'本轮按原题合并评定；未完成小问会在下方列出。本轮补练不代表重新完整检测原题。':''}${review.importedAt?'已写入学习记录和 Notion。':running?'掌握度和下次复习日期已在网站更新；学习助手正在云端同步，写入正式记录和 Notion，约 5–10 分钟后刷新查看。':'掌握度和下次复习日期已在网站更新。点“立即入账”由学习助手写入正式记录和 Notion；不点也会在今晚 22:30 或明早启动检查时写入。'}`:grading||review?.status==='grading'?'按课程整理笔记逐题批改，通常一两分钟。请留在此页等待；如超过 5 分钟没有结果，可以重新批改。':cloud?'由云端按批改规则逐题判定。':'待学习助手统一批改，掌握度和复习日期沿用原记录。'}</p></div>}
 {error&&<p className="danger" role="alert">{error}</p>}{review?.status==='failed'&&review.error&&!error&&<p className="danger">上次批改失败：{review.error}</p>}
 <div className="session-actions">{cloud&&!graded&&<Button onClick={onGrade} disabled={grading}>{grading?<RefreshCw className="spin" size={16}/>:<Brain size={16}/>}{review?.status==='failed'?'重新批改':preview?'模型批改（结果仅本页）':'开始批改'}</Button>}{awaitingImport&&(running?<a className="notion-link" href={sync?.url||'https://claude.ai/code/routines'} target="_blank" rel="noreferrer">入账进行中 · 查看进度<ExternalLink size={15}/></a>:<Button onClick={onImport} disabled={importing}>{importing?<RefreshCw className="spin" size={16}/>:<NotebookPen size={16}/>}立即入账</Button>)}<Button variant="outline" onClick={()=>download(`recall-${session.id}.md`,exportSession(session))}><Download size={16}/>{preview?'导出本轮回答到本机':cloud?'导出原始回答':'导出给学习助手批改'}</Button><Button variant="outline" onClick={onBack} disabled={grading}>返回练习列表</Button></div>
 <div className="answer-list">
  {isDrill ? (
    uniqueIds.map(qid => {
      const subItems = session.items.filter(i=>i.id===qid);
      const r = graded ? review.items.find(x=>x.id===qid) : undefined;
      return <article key={qid} className="drill-review-card">
        <div className="eyebrow">{qid} · {r?.verdict?<span className={'verdict verdict-'+r.verdict}>{r.verdict}</span>:subItems.every(s=>s.state==='answered')?'全部小问已答':subItems.some(s=>s.state==='answered')?'部分小问已答':'未回答/跳过'}</div>
        <div className="drill-sub-list">
          {subItems.map(sub => (
            <div key={sub.subIndex||sub.question} className="drill-sub-row">
              <span className="drill-sub-label">小问 {sub.subIndex}/{sub.subTotal}：{sub.question}</span>
              <p className="drill-sub-answer">{sub.answer || (sub.state==='skipped'?'【此小问跳过】':'【未回答】')}</p>
              <DrillAttempts attempts={sub.drillAttempts}/>
            </div>
          ))}
        </div>
        {r?.verdict&&<div className="review-detail">
          {r.gaps&&<p><strong>缺漏：</strong>{r.gaps}</p>}
          {r.misconceptions&&<p><strong>误解：</strong>{r.misconceptions}</p>}
          {r.keyPoints.length>0&&<><strong>正确要点</strong><ul>{r.keyPoints.map((k,n)=><li key={n}>{k}</li>)}</ul></>}
          {r.uncertain&&<p className="muted">【待核实】{r.uncertain}</p>}
          {r.nextStem&&<p><strong>下次题干：</strong>{r.nextStem}</p>}
          {r.correctionNote&&<p className="review-correction">{r.correctionNote}{r.cloudOriginal?`（云端原判：${r.cloudOriginal.verdict||'—'}／${r.cloudOriginal.mastery}${r.cloudOriginal.substantive?'，计入实质性错误':''}）`:''}</p>}
          <p className="review-meta">{preview?'预览参考，未计入记录 · ':''}{r.guidedPractice?'引导补练 · 掌握度与复习安排沿用原记录':`本轮追问漏点已评定 · 题目掌握度 ${r.masteryBefore||'未作答'} → ${r.mastery} · 下次复习 ${r.next}${r.substantive?' · 计入实质性错误':''}`}</p>
        </div>}
      </article>;
    })
  ) : (
    session.items.map(i=>{
      const r=graded?review.items.find(x=>x.id===i.id):undefined;
      return <article key={i.id}><div className="eyebrow">{i.id} · {r?.verdict?<span className={'verdict verdict-'+r.verdict}>{r.verdict}</span>:i.state==='answered'?'已回答':i.state==='skipped'?'跳过':'未回答'}</div><h3>{i.question}</h3><p>{i.answer||'本题保持原状态和到期日。'}</p>{r?.verdict&&<div className="review-detail">{r.gaps&&<p><strong>缺漏：</strong>{r.gaps}</p>}{r.misconceptions&&<p><strong>误解：</strong>{r.misconceptions}</p>}{r.keyPoints.length>0&&<><strong>正确要点</strong><ul>{r.keyPoints.map((k,n)=><li key={n}>{k}</li>)}</ul></>}{r.uncertain&&<p className="muted">【待核实】{r.uncertain}</p>}{r.nextStem&&<p><strong>下次题干：</strong>{r.nextStem}</p>}{r.correctionNote&&<p className="review-correction">{r.correctionNote}{r.cloudOriginal?`（云端原判：${r.cloudOriginal.verdict||'—'}／${r.cloudOriginal.mastery}${r.cloudOriginal.substantive?'，计入实质性错误':''}）`:''}</p>}{<p className="review-meta">{preview?'预览参考，未计入记录 · 若计入：':''}题目掌握度 {r.masteryBefore||'未作答'} → {r.mastery} · 下次复习 {r.next}{r.substantive?' · 计入实质性错误':''}</p>}</div>}</article>;
    })
  )}
 </div></>;
}

function exportSession(s:Session){
  const isDrill = s.mode === 'drill';
  if(isDrill){
    const qIds = [...new Set(s.items.map(i=>i.id))];
    const done = s.items.filter(i=>i.state==='answered').length;
    const skipped = s.items.filter(i=>i.state==='skipped').length;
    const pending = s.items.filter(i=>i.state==='pending').length;
    const body = qIds.map(qid => {
      const subItems = s.items.filter(i=>i.id===qid);
      const first = subItems[0];
      const subs = subItems.map(sub => `### 小问 ${sub.subIndex||1}/${sub.subTotal||subItems.length}：${sub.question}\n\n状态：${sub.state==='answered'?'已回答':sub.state==='skipped'?'跳过':'未回答'}\n\n原始回答：\n\n${sub.answer||'（未作答/跳过）'}${sub.drillAttempts?.map((a,n)=>`\n\n第 ${n+1} 次回答（${a.verdict}）：\n\n${a.answer}\n\n对应要点：${a.keyPoints.join('；')}\n缺漏：${a.gaps||'无'}；误解：${a.misconceptions||'无'}`).join('')||''}`).join('\n\n');
      return `## ${qid}\n\n${first.originalQuestion?`原题：${first.originalQuestion}\n\n`:''}${subs}`;
    }).join('\n\n---\n\n');

    return `# 回忆练习 · 精细追问 · 待批改\n\n练习 ID：${s.id}\n保存时间：${s.updatedAt}\n模式：精细追问\n原题数：${qIds.length}；小问数：${s.items.length}（已回答：${done}；跳过：${skipped}；未回答：${pending}）\n\n${s.drillFlow==='guided-v1'?'本轮为逐项反馈后的引导补练；仅追加补练原文和诊断，不更新 tracker、题干、复习日期或错误次数。':'请按 UNNC-Year1/AGENTS.md 批改本轮，保留原文；本文件为工作台草稿，尚未写入课程正式回答、tracker、错题或 Notion。'}同一原题的多个小问归并为一条正式题级结果；整题未答保持原状态，部分作答不得仅凭已答部分判整题掌握。\n\n${body}`;
  }

  const done=s.items.filter(i=>i.state==='answered').length;
  return `# 回忆练习 · ${s.mode==='mastery'?'掌握检测 · ':''}待批改\n\n练习 ID：${s.id}\n保存时间：${s.updatedAt}\n${s.mode?`模式：${s.mode==='mastery'?'掌握检测':'精细追问'}\n`:''}已回答：${done}；跳过：${s.items.filter(i=>i.state==='skipped').length}；未回答：${s.items.filter(i=>i.state==='pending').length}\n\n请按 UNNC-Year1/AGENTS.md 批改本轮，保留原文；本文件为工作台草稿，尚未写入课程正式回答、tracker、错题或 Notion。跳过和未回答保持原到期日。\n\n${s.items.map(i=>`## ${i.id}\n\n题干：${i.question}\n\n状态：${i.state==='answered'?'已回答':i.state==='skipped'?'跳过':'未回答'}\n\n原始回答：\n\n${i.answer}\n`).join('\n')}`;
}

export function PracticeView({data,onChanged,initialCourse='CALC',mode='mastery',onModeChange,onHistory,initialSession}:{data:Data;onChanged:()=>void;initialCourse?:string;mode?:RecallMode;onModeChange?:(m:RecallMode)=>void;onHistory?:(course?:string,status?:string)=>void;initialSession?:Session|null}) {
 const [masteryCourse,setMasteryCourse]=useState(initialCourse);
 const [drillCourse,setDrillCourse]=useState(initialCourse);
 const [masterySession,setMasterySession]=useState<Session|null>(null);
 const [drillSession,setDrillSession]=useState<Session|null>(null);
 const [legacySession,setLegacySession]=useState<Session|null>(null);

 const [masteryAnswer,setMasteryAnswer]=useState('');
 const [drillAnswer,setDrillAnswer]=useState('');
 const [legacyAnswer,setLegacyAnswer]=useState('');

 const [masterySaved,setMasterySaved]=useState('');
 const [drillSaved,setDrillSaved]=useState('');
 const [legacySaved,setLegacySaved]=useState('');

 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[grading,setGrading]=useState(false),[importing,setImporting]=useState(false),[fired,setFired]=useState<CloudSync|null>(null);
 const cloud=data.storageMode==='cloud';
 // preview：练习只存在本组件内存，刷新或退出即清空；不读取也不显示 admin 的练习记录。
 const preview=data.userRole==='preview';
 const [previewSessions,setPreviewSessions]=useState<Session[]>([]);
 const visibleSessions=preview?previewSessions:data.sessions;
 const roundSize=6;

 const isDrill = mode === 'drill' && !legacySession;
 const isLegacy = !!legacySession;

 const course = isLegacy ? (legacySession.items[0]?.course || initialCourse) : isDrill ? drillCourse : masteryCourse;
 const setCourse = isDrill ? setDrillCourse : setMasteryCourse;

 const session = isLegacy ? legacySession : isDrill ? drillSession : masterySession;
 const setSession = isLegacy ? setLegacySession : isDrill ? setDrillSession : setMasterySession;

 const answer = isLegacy ? legacyAnswer : isDrill ? drillAnswer : masteryAnswer;
 const setAnswer = isLegacy ? setLegacyAnswer : isDrill ? setDrillAnswer : setMasteryAnswer;

 const saved = isLegacy ? legacySaved : isDrill ? drillSaved : masterySaved;
 const setSaved = isLegacy ? setLegacySaved : isDrill ? setDrillSaved : setMasterySaved;

 // 掌握检测候选：到期且使用中的原题
 const masteryCandidates=data.questions.filter(q=>q.active&&q.due&&(course==='all'||q.course===course)).sort((a,b)=>a.next.localeCompare(b.next)||(['未掌握','模糊','未作答','掌握'].indexOf(a.mastery)-['未掌握','模糊','未作答','掌握'].indexOf(b.mastery))||a.course.localeCompare(b.course)||a.id.localeCompare(b.id));
 const validMasteryCandidates = masteryCandidates.filter(q=>q.hasReliableOriginal===true&&!!q.originalQuestion);
 const missingMasteryStemsCount = masteryCandidates.length - validMasteryCandidates.length;

 // 精细追问候选：排除整题掌握、未答过、停用题，只包含有追问小问依据的题
 const drillCandidates = data.questions.filter(q=>q.active&&(course==='all'||q.course===course)&&q.drillQuestions&&q.drillQuestions.length>0).sort((a,b)=>a.next.localeCompare(b.next)||(['未掌握','模糊'].indexOf(a.mastery)-['未掌握','模糊'].indexOf(b.mastery))||a.course.localeCompare(b.course)||a.id.localeCompare(b.id));
 const unresolvedDrill=data.questions.filter(q=>q.active&&['未掌握','模糊'].includes(q.mastery)&&(course==='all'||q.course===course)&&!q.drillQuestions?.length);
 const [generating,setGenerating]=useState(false);
 async function generate(){
  if(generating||preview)return;setGenerating(true);setError('');
  try{
   for(const q of unresolvedDrill.filter(q=>q.drillEvidence&&q.revisedQuestion).slice(0,6)){
    let done=false;
    for(let attempt=0;attempt<35;attempt++){
     const r=await fetch('/api/local/questions/split',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:q.id})});
     const result=await r.json() as {error?:string};
     if(r.status===202){await new Promise(resolve=>setTimeout(resolve,5000));continue;}
     if(!r.ok)throw new Error(result.error||'生成失败，请重试');done=true;break;
    }
    if(!done)throw new Error('小问仍在生成，请稍后重试');
   }
  }catch(e){setError(e instanceof Error?e.message:'生成失败，可重试');}
  finally{onChanged();setGenerating(false);}
 }
 const drillSubTotal = drillCandidates.reduce((sum,q)=>sum+(q.drillQuestions?.length||0),0);

 function begin(){
  if(isDrill){
    const selected = drillCandidates.slice(0,roundSize);
    const items: Item[] = [];
    for(const q of selected){
      q.drillQuestions!.forEach((subPrompt,idx)=>{
        items.push({
          id:q.id,
          subIndex: idx+1,
          subTotal: q.drillQuestions!.length,
          question: subPrompt,
          ...(idx===0?{originalQuestion:q.originalQuestion||q.question}:{}),
          course: q.course,
          week: q.week,
          answer: '',
          state: 'pending'
        });
      });
    }
    if(!items.length)return;
    setDrillSession({mode:'drill',drillFlow:'guided-v1',label:course==='all'?'跨课程精细追问':course+' 精细追问',items,index:0});
    setDrillAnswer('');
    setDrillSaved('');
    setError('');
  }else{
    const items=validMasteryCandidates.slice(0,roundSize).map(q=>({id:q.id,question:q.originalQuestion||q.question,course:q.course,week:q.week,answer:'',state:'pending' as const}));
    if(!items.length)return;
    setMasterySession({mode:'mastery',label:course==='all'?'跨课程掌握检测':course+' 掌握检测',items,index:0});
    setMasteryAnswer('');
    setMasterySaved('');
    setError('');
  }
 }

 // A selected history record is loaded once; ordinary navigation keeps unsaved inputs.
 useEffect(()=>{if(initialSession)resume(initialSession);},[initialSession]);
 function resume(s:Session){
  if(session&&session.id!==s.id&&answer!==(session.items[session.index]?.answer||'')&&!window.confirm('当前练习有未保存的回答。切换到另一轮练习会丢弃这些改动，是否继续？'))return;
  if(!s.mode){
    setLegacySession(s);
    setLegacyAnswer(s.items[s.index]?.answer||'');
    setLegacySaved(s.updatedAt?`上次保存 ${formatTime(s.updatedAt)}`:'');
  }else if(s.mode==='drill'){
    setLegacySession(null);
    onModeChange?.('drill');
    setDrillSession(s.status==='draft'?{...s,drillFlow:'guided-v1'}:s);
    setDrillAnswer(s.items[s.index]?.answer||'');
    setDrillSaved(s.updatedAt?`上次保存 ${formatTime(s.updatedAt)}`:'');
  }else{
    setLegacySession(null);
    onModeChange?.('mastery');
    setMasterySession(s);
    setMasteryAnswer(s.items[s.index]?.answer||'');
    setMasterySaved(s.updatedAt?`上次保存 ${formatTime(s.updatedAt)}`:'');
  }
  setError('');
 }

 async function grade(s:Session){if(!s.id||grading)return;
  if(preview){setGrading(true);setError('');try{const r=await fetch('/api/local/preview/grade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:s.mode,label:s.label,items:s.items,index:s.index})});const review=await r.json() as Review & {error?:string};if(!r.ok)throw new Error(review.error||'批改失败，可以重新批改');const next={...s,review};setSession(next);setPreviewSessions(list=>list.map(x=>x.id===next.id?next:x));}catch(e){setError(e instanceof Error?e.message:'批改失败，可以重新批改');}finally{setGrading(false);}return;}setGrading(true);setError('');try{for(let tries=0;tries<40;tries++){const r=await fetch('/api/local/sessions/grade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:s.id})});const review=await r.json() as Review & {error?:string};if(r.status===202){setSession({...s,review});await new Promise(res=>setTimeout(res,5000));continue;}if(!r.ok)throw new Error(review.error);setSession({...s,review});onChanged();return;}throw new Error('批改时间过长，请稍后在练习列表查看');}catch(e){setError(e instanceof Error?e.message:'批改失败，可以重新批改');}finally{setGrading(false);}}
 async function importNow(s:Session){if(!s.id||importing||preview)return;setImporting(true);setError('');try{setFired(await startSync('/api/local/sessions/import',{id:s.id}));onChanged();}catch(e){setError(e instanceof Error?e.message:'唤起学习助手失败，可以稍后再试');}finally{setImporting(false);}}

 async function checkAnswer(value:string){
  if(!session||busy)return;
  if(!value.trim()){setError('请写下回答，或选择“不会”。');return;}
  if(!cloud){setError('请在云端工作台使用逐项批改。');return;}
  setBusy(true);setError('');
  try{
   let draft:Session={...session,drillFlow:'guided-v1' as const};
   if(!preview&&!draft.id){
    const r=await fetch('/api/local/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sessionInput(draft))});
    const result=await r.json() as Session & {error?:string};if(!r.ok)throw new Error(result.error||'保存失败');draft=result;setDrillSession(draft);
   }
   const input=preview?sessionInput({...draft,items:draft.items.map((i,n)=>n===draft.index?{...i,answer:value,state:'answered'}:i)}):{id:draft.id,updatedAt:draft.updatedAt,answer:value};
   const r=await fetch(preview?'/api/local/preview/drill-answer':'/api/local/sessions/drill-answer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
   const result=await r.json() as Session & DrillAttempt & {error?:string};if(!r.ok)throw new Error(result.error||'批改失败，可以重试');
   let next:Session=result;
   if(preview){const time=new Date().toISOString();next={...draft,id:draft.id||crypto.randomUUID(),status:'draft',createdAt:draft.createdAt||time,updatedAt:time,items:draft.items.map((i,n)=>n===draft.index?{...i,answer:value,state:'answered',drillAttempts:[...(i.drillAttempts||[]),result]}:i)};setPreviewSessions(list=>[next,...list.filter(s=>s.id!==next.id)]);}
   setDrillSession(next);setDrillAnswer(value);setDrillSaved(preview?'检查结果仅保留在当前页面':`回答与反馈已保存 ${formatTime(next.updatedAt)}`);
  }catch(e){setError(e instanceof Error?e.message:'批改失败，回答仍保留，可以重试');}finally{setBusy(false);}
 }

 async function save(action:'draft'|'answer'|'skip'|'unknown'|'finish'|'next') {
  if(!session||busy)return;const items=session.items.map(i=>({...i}));const current=items[session.index];
  const guided=session.mode==='drill'&&session.drillFlow==='guided-v1';
  if(guided&&(action==='answer'||action==='unknown')){await checkAnswer(action==='unknown'?'不会':answer);return;}
  if(guided&&action==='skip'){setError('当前要点答对后才能进入下一问。');return;}
  if(action==='next'&&!drillPassed({...current,answer})){setError('请先答对当前要点。');return;}
  if(current){if(action==='answer'&&!answer.trim()){setError('请写下回答，或选择“不会”或“跳过”。');return;}current.answer=action==='unknown'?'不会':action==='skip'?'':answer;current.state=action==='skip'?'skipped':action==='answer'||action==='unknown'||(action==='finish'&&!!answer.trim())?'answered':current.state;}
  const advance=['answer','skip','unknown','next'].includes(action);const index=advance?session.index+1:session.index;const finish=action==='finish'||index>=items.length;
  if(preview){const time=new Date().toISOString(),s:Session={...session,id:session.id||crypto.randomUUID(),items,index:Math.min(index,items.length),status:finish?'awaiting-review':'draft',createdAt:session.createdAt||time,updatedAt:time,review:finish&&guided?{status:'graded',startedAt:time,gradedAt:time,importedAt:null,model:null,error:null,items:guidedReviewItems({...session,items},data.questions) as ReviewItem[]}:null};setSession(s);setPreviewSessions(list=>[s,...list.filter(x=>x.id!==s.id)]);setSaved(`仅保留在当前页面 ${formatTime(time)}`);setError('');if(advance)setAnswer(items[index]?.answer||'');return;}
  setBusy(true);setError('');
  try{const r=await fetch('/api/local/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...sessionInput({...session,items}),index,finish,advanceDrill:action==='next'})});const s=await r.json() as Session & {error:string};if(!r.ok)throw new Error(s.error);setSession(s);setSaved(`已保存 ${formatTime(s.updatedAt)}`);if(advance)setAnswer(items[index]?.answer||'');if(finish){onChanged();if(cloud)void grade(s);}}catch(e){setError(e instanceof Error?e.message:'保存失败，回答仍保留在输入框');}finally{setBusy(false);}
 }

 const current=session?.items[session.index];
 const finished=session?.status==='awaiting-review';

 return <div className="practice-layout">
  <section className="practice-main">
    {isLegacy&&<div className="legacy-session-banner"><span>当前正在查看或作答旧版练习记录</span><Button size="sm" variant="outline" onClick={()=>{setLegacySession(null);}}><ArrowLeft size={14}/>返回当前模式</Button></div>}
    {!session ? (
      isDrill ? (
        <>
          <div className="practice-intro">
            <div className="practice-icon"><Target size={29}/></div>
            <h2>精细追问 · 查漏补缺</h2>
            <p>只追问上次漏答或答错的要点，一次一个小问。每次提交后显示判定与对应要点，答对后才能进入下一问。</p>
          </div>
          <div className="practice-setup">
            <label>选择课程</label>
            <Select value={course} onValueChange={setCourse}>
              <SelectTrigger aria-label="追问课程"><SelectValue/></SelectTrigger>
              <SelectContent>
                {data.courses.length>0&&<SelectItem value="all">所有课程</SelectItem>}
                {data.courses.filter(c=>c.questions).map(c=><SelectItem key={c.id} value={c.id}>{c.id} · {c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="practice-details">
              <span>待追问 {drillCandidates.length} 道原题</span>
              <span>共 {drillSubTotal} 个小问</span>
              <span>本轮 {Math.min(roundSize,drillCandidates.length)} 道原题 · {drillCandidates.slice(0,roundSize).reduce((n,q)=>n+(q.drillQuestions?.length||0),0)} 小问</span>
              <span>一次一个小问</span>
            </div>
            <Button disabled={!drillCandidates.length} onClick={begin} className="begin-button">开始精细追问</Button>
            {unresolvedDrill.length>0&&<div className="drill-unresolved">
              <p className="muted">另有 {unresolvedDrill.length} 道题尚无可用小问：{cloud?'需要生成或缺少最近判定依据。':'本机只能使用有明确编号且对应最近判定的小问；需要语义拆分的题请在云端生成。'}</p>
              {preview&&<p className="muted">预览模式不生成新的小问，可以体验已生成小问的题目。</p>}{cloud&&!preview&&unresolvedDrill.some(q=>q.drillEvidence&&q.revisedQuestion)&&<Button variant="outline" onClick={()=>void generate()} disabled={generating}>{generating?'正在生成小问…':error?'重试生成小问':'生成精细小问'}</Button>}
            </div>}
            {!drillCandidates.length&&!unresolvedDrill.length&&<p className="empty-line" style={{textAlign:'center',paddingTop:'16px'}}>当前没有待追问的要点。你可以进入掌握检测，检验完整题目。</p>}
            {error&&<p role="alert" className="danger">{error}</p>}
          </div>
        </>
      ) : (
        <>
          <div className="practice-intro">
            <div className="practice-icon"><Brain size={29}/></div>
            <h2>掌握检测 · 整体检验</h2>
            <p>使用完整原题检验整体掌握情况。一次只显示一道题，结束后统一批改。</p>
          </div>
          <div className="practice-setup">
            <label>选择课程</label>
            <Select value={course} onValueChange={setCourse}>
              <SelectTrigger aria-label="练习课程"><SelectValue/></SelectTrigger>
              <SelectContent>
                {data.courses.length>0&&<SelectItem value="all">所有课程</SelectItem>}
                {data.courses.filter(c=>c.questions).map(c=><SelectItem key={c.id} value={c.id}>{c.id} · {c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="practice-details">
              <span>到期 {validMasteryCandidates.length} 题</span>
              <span>本轮 {Math.min(roundSize,validMasteryCandidates.length)} 题</span>
              <span>约 15 分钟</span>
            </div>
            {missingMasteryStemsCount>0&&<p className="muted" style={{fontSize:'12px',marginBottom:'12px',textAlign:'center'}}>（有 {missingMasteryStemsCount} 题因缺少可靠完整原题已排除）</p>}
            <Button disabled={!validMasteryCandidates.length} onClick={begin} className="begin-button">开始掌握检测</Button>
            {!validMasteryCandidates.length&&<p className="empty-line" style={{textAlign:'center',paddingTop:'16px'}}>当前没有到期的检测题目。已掌握的题会在到达下次复习日期时自动出现。</p>}
          </div>
        </>
      )
    ) : finished ? (
      <ReviewPanel session={session} cloud={cloud} preview={preview} grading={grading} error={error} onGrade={()=>void grade(session)} onBack={()=>{setSession(null);setAnswer('');setError('')}} sync={fired||data.cloudSync||null} now={fired?fired.firedAt:data.readAt} importing={importing} onImport={()=>void importNow(session)}/>
    ) : current ? (
      <>
        <div className="question-progress">
          <span>{session.label}</span>
          <span>第 {session.index+1} / {session.items.length} {session.mode==='drill'?'问':'题'}</span>
        </div>
        <Progress value={session.index/session.items.length*100} aria-label="本轮答题进度"/>
        <div className="question-body">
          <div className="eyebrow">{current.subIndex&&current.subTotal ? `${current.id} · 小问 ${current.subIndex}/${current.subTotal}` : current.id}</div>
          <h2>{current.question}</h2>
          <label htmlFor={`recall-answer-${initialCourse}`} className="sr-only">我的回答</label>
          <Textarea id={`recall-answer-${initialCourse}`} value={answer} disabled={busy||grading} onChange={e=>{setAnswer(e.target.value);setSaved('尚有未保存内容')}} placeholder={session.mode==='drill'?'针对本小问回答…':'用自己的话回答…'} className="answer-input" maxLength={10000}/>
          <div className="save-status" aria-live="polite">{saved||(preview?'预览模式：回答仅在当前页面保留，不会同步云端。':'回答会在保存或进入下一题时保留。')}</div>
          {session.drillFlow==='guided-v1'&&!!current.drillAttempts?.length&&<DrillFeedback attempt={current.drillAttempts.at(-1)!} changed={current.drillAttempts.at(-1)!.answer!==answer}/>}
          {error&&<p className="danger" role="alert">{error}</p>}
          <div className="question-actions">
            {session.drillFlow==='guided-v1'?<>{drillPassed({...current,answer})?<Button onClick={()=>save('next')} disabled={busy||grading}>{session.index+1===session.items.length?'完成本轮':'进入下一问'}</Button>:<Button onClick={()=>save('answer')} disabled={busy||grading}>{busy?<><RefreshCw className="spin" size={15}/>正在检查…</>:current.drillAttempts?.length?'补答并检查':'提交并查看要点'}</Button>}</>:<Button onClick={()=>save('answer')} disabled={busy||grading}>保存并进入下一{session.mode==='drill'?'问':'题'}</Button>}
            <Button variant="outline" onClick={()=>save('unknown')} disabled={busy}>不会</Button>
            {session.drillFlow!=='guided-v1'&&<Button variant="ghost" onClick={()=>save('skip')} disabled={busy}>跳过</Button>}
          </div>
          <div className="secondary-actions">
            <Button variant="ghost" onClick={()=>save('draft')} disabled={busy}><Save size={15}/>保存草稿</Button>
            <Button variant="ghost" onClick={()=>save('finish')} disabled={busy}>结束本轮</Button>
          </div>
        </div>
      </>
    ) : null}
  </section>
  <aside className="practice-aside">
    <div className="practice-history-heading"><h3>未完成练习</h3>{!preview&&onHistory&&<button className="history-text-button" onClick={()=>onHistory('','draft')}>查看全部</button>}</div>
    {visibleSessions.filter(s=>s.status==='draft').slice(0,3).map(s=><button className="saved-session" key={s.id} disabled={busy||grading} onClick={()=>resume(s)}>
      <div className="session-title-line">
        <span className={'session-mode-tag '+(s.mode==='drill'?'session-mode-drill':s.mode==='mastery'?'session-mode-mastery':'session-mode-legacy')}>
          {s.mode==='drill'?'精细追问':s.mode==='mastery'?'掌握检测':'旧版练习'}
        </span>
        <strong>{s.label}</strong>
      </div>
      <span>{s.status==='awaiting-review'?(preview?(s.review?.status==='graded'?'已批改 · 仅本页预览':'已结束 · 仅本页预览'):sessionState(s.review)):`草稿 · 已答 ${s.items.filter(i=>i.state==='answered').length}/${s.items.length}`}</span>
      <small>{formatTime(s.updatedAt)}</small>
    </button>)}
    {!visibleSessions.some(s=>s.status==='draft')&&<p className="muted">暂无未完成练习。</p>}
    <div className="practice-history-heading"><h3>最近 3 轮</h3></div>
    {visibleSessions.filter(s=>s.status!=='draft').slice(0,3).map(s=><button className="saved-session" key={s.id} disabled={busy||grading} onClick={()=>resume(s)}>
      <div className="session-title-line">
        <span className={'session-mode-tag '+(s.mode==='drill'?'session-mode-drill':s.mode==='mastery'?'session-mode-mastery':'session-mode-legacy')}>
          {s.mode==='drill'?'精细追问':s.mode==='mastery'?'掌握检测':'旧版练习'}
        </span>
        <strong>{s.label}</strong>
      </div>
      <span>{s.status==='awaiting-review'?(preview?(s.review?.status==='graded'?'已批改 · 仅本页预览':'已结束 · 仅本页预览'):sessionState(s.review)):`草稿 · 已答 ${s.items.filter(i=>i.state==='answered').length}/${s.items.length}`}</span>
      <small>{formatTime(s.updatedAt)}</small>
    </button>)}
    {!visibleSessions.some(s=>s.status!=='draft')&&<p className="muted">{preview?'本页练习在刷新或退出后清空。':'完成一轮练习后，可在这里查看。'}</p>}
    {!preview&&onHistory&&<Button variant="outline" className="history-all-button" onClick={()=>onHistory()}>查看全部练习记录<ArrowLeft size={14} className="rotate-180"/></Button>}
    <div className="practice-rule">
      <h3>{preview?'预览模式':'保留真实学习记录'}</h3>
      <p>{session?.drillFlow==='guided-v1'||isDrill?'每次提交后显示当前要点，答对后再进入下一问。原答与补答都保留；补练不改变独立掌握度或复习日期。':preview?'可以完整体验一题一答、跳过、不会、保存草稿、结束本轮和模型批改；回答只在请求批改时发给模型，结果只显示在本页，不保存，也不改变正式记录。':cloud?'结束本轮后由云端按批改规则逐题判定，掌握度和下次复习日期立即在网站生效；学习助手随后把原文和结果写入正式记录、错题和 Notion。':'练习草稿单独保存。批改确认后，学习助手再更新正式作答、错题和 Notion 摘要。'}</p>
    </div>
  </aside>
 </div>;
}

export function SyncView({data,onChanged}:{data:Data;onChanged:()=>void}) {
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function refresh(){setBusy(true);setError('');try{const r=await fetch('/api/local/notion-refresh',{method:'POST'});const d=await r.json() as {error:string};if(!r.ok)throw new Error(d.error);onChanged();}catch(e){setError(e instanceof Error?e.message:'读取失败');}finally{setBusy(false);}}
 return <div className="sync-layout"><section className="sync-panel"><div className="section-heading"><h2>Notion 任务</h2><span className="status-badge">{data.sync.liveConfigured?'实时连接已配置':'快照模式'}</span></div><div className="sync-facts"><div><span>最近任务读取</span><strong>{formatTime(data.sync.notionReadAt)}</strong></div><div><span>任务记录</span><strong>{data.sync.notionTotal} 条 · {data.tasks.filter(t=>!t.completed).length} 条未完成</strong></div><div><span>本地任务对齐</span><strong>{data.sync.localAlignedAt||'尚未记录'}</strong></div><div><span>待对齐差异</span><strong>{data.sync.differences} 条</strong></div></div><p>手机端继续在 Notion 查看和勾选任务。工作台展示最近读取的状态；{data.storageMode==='cloud'?'刷新不会获取电脑上的新文件。':'本地刷新只重新读取学习目录。'}</p><div className="session-actions"><a href="https://app.notion.com/p/3efd47655ea381209e2df7c45395aa58" target="_blank" rel="noreferrer" className="notion-link">打开 Notion 今天<ExternalLink size={15}/></a><Button variant="outline" disabled={!data.sync.liveConfigured||busy} onClick={refresh}><RefreshCw size={15}/>读取最新 Notion 任务</Button></div>{!data.sync.liveConfigured&&<p className="muted">工作台持续读取 Notion 的连接尚未接入。当前任务快照由学习助手读取。</p>}{error&&<p role="alert" className="danger">{error}</p>}</section><section className="sync-panel"><div className="section-heading"><h2>课后反馈摘要</h2><Link2 size={18}/></div>{data.feedback.map(f=><div className="feedback-row" key={f.path}><strong>{f.course}</strong><span className="status-badge">{f.status==='synced'?'最近记录：已同步':f.status==='pending'?'待同步':'尚未记录'}</span><small>{f.updatedAt?.replace(' Asia/Shanghai','')}</small></div>)}<p className="muted">状态来自本地摘要记录，表示最近一次同步结果。</p></section><section className="sync-panel"><h2>数据分工</h2><div className="ownership-grid"><div><BookOpen/><h3>本地学习目录</h3><p>原始资料、正式笔记、题目掌握度和错题。</p></div><div><Link2/><h3>Notion</h3><p>任务完成状态、移动端入口和学习摘要。</p></div><div><Brain/><h3>桌面工作台</h3><p>资料阅读与练习草稿，逐步接入学习流程。</p></div></div></section></div>;
}
