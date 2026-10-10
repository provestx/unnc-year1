"use client";
import {useEffect,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {BookOpen,FileText,ExternalLink,FolderOpen,ArrowLeft} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogHeader} from '@/components/ui/dialog';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@/components/ui/select';
import type {Data,StudyFile} from '@/lib/workbench-types';
import type {WorkbenchLocation} from '@/hooks/use-workbench-location';
import {filterStudyFiles,studyFileType} from '@/lib/workbench-state.mjs';
import {TasksView} from './tasks-view';
import {PdfReader} from './pdf-reader';

const typeNames:Record<string,string>={lecture:'课件',revision:'复习整理',transcript:'课堂转录',seminar:'Seminar',tutorial:'Tutorial',reading:'阅读', 'course-guide':'课程指南','coursework-brief':'作业要求',rubric:'评分标准','my-notes':'我的笔记',recall:'回忆题',quiz:'Quiz',draft:'草稿',feedback:'反馈',exam:'考试','formula-sheet':'公式表',other:'其他'};
const fileUrl=(path:string)=>'/api/local/file?path='+encodeURIComponent(path);
export function CoursesView({data,onHistory,location,navigate,onChanged}:{data:Data;onChanged?:()=>void;onHistory?:(course:string)=>void;location:WorkbenchLocation;navigate:(patch:Partial<WorkbenchLocation>,replace?:boolean,check?:boolean)=>boolean}){
 const selected=data.courses.find(c=>c.id===location.course)||data.courses.find(c=>c.files.some(f=>f.path===location.file));
 const preview=selected?.files.find(f=>f.path===location.file);
 const weeks=[...new Set(selected?.files.map(f=>f.week)||[])].sort();
 const types=[...new Set(selected?.files.map(f=>studyFileType(f.name))||[])].sort();
 const week=weeks.includes(location.week)?location.week:'all',type=types.includes(location.type)?location.type:'all';
 const filtered:StudyFile[]=filterStudyFiles(selected?.files||[],{week,type,q:location.q});
 const [feedbackDetail,setFeedbackDetail]=useState<Data['feedback'][number]|null>(null);
 const [content,setContent]=useState<{path:string;text?:string;error?:string}>({path:''}),[retry,setRetry]=useState(0);
 useEffect(()=>{
  if(!preview||!preview.name.toLowerCase().endsWith('.md'))return;
  const controller=new AbortController(),path=preview.path;
  void (async()=>{try{const r=await fetch(fileUrl(path),{signal:controller.signal});if(!r.ok)throw new Error('资料读取失败，请重试。');const text=await r.text();if(!controller.signal.aborted)setContent({path,text});}catch(e){if(!controller.signal.aborted)setContent({path,error:e instanceof Error?e.message:'资料读取失败'});}})();
  return ()=>controller.abort();
 },[preview,retry]);
 const markdown=!!preview?.name.toLowerCase().endsWith('.md');
 return <>
  <div className="course-layout"><div className="course-grid">{data.courses.map(c=><button key={c.id} onClick={()=>navigate({course:c.id,week:'all',file:'',page:1,type:'all',q:''})} className={'course-card'+(selected?.id===c.id?' selected':'')}><div className="course-card-head"><span>{c.id}</span><BookOpen size={20}/></div><h2>{c.name}</h2><p>{c.code==='未知'?'课程已登记':c.code}</p><div className="course-counts"><span>{c.files.length} 份资料</span><span>{c.due?`${c.due} 题待复习`:c.questions?'本轮无到期题':'尚未出回忆题'}</span></div><div className="mastery-track" aria-label={`${c.id} 题目状态`}>{Object.entries(c.mastery).filter(([,n])=>n>0).map(([m,n])=><span key={m} className={'mastery-'+m} style={{width:`${n/c.questions*100}%`}} title={`${m} ${n}题`}/>)}</div></button>)}</div><div className="mastery-legend">{['未作答','未掌握','模糊','掌握'].map(m=><span key={m}><i className={'mastery-'+m}/>{m}</span>)}</div></div>
  {location.file&&!preview&&<p role="alert" className="danger">定位的资料不存在或当前账号无权读取。请选择现有资料。</p>}
  {selected?<section className="files-panel"><div className="section-heading"><div><div className="eyebrow">{selected.id}</div><h2>{selected.name}</h2></div><div className="course-history-actions">{onHistory&&<Button variant="outline" size="sm" onClick={()=>onHistory(selected.id)}>练习记录<ArrowLeft size={14} className="rotate-180"/></Button>}{selected.notion&&<a className="notion-link" href={selected.notion} target="_blank" rel="noreferrer">Notion 课程页<ExternalLink size={15}/></a>}</div></div>
   <div className="course-overview"><div><h3>课后反馈</h3>{data.feedback.filter(f=>f.course===selected.id).map(f=><div key={f.path}><p>{f.path.split('/').pop()} · {f.status==='synced'?'已同步':'待同步'} · {f.updatedAt||'时间未登记'}</p>{f.summary&&<button onClick={()=>setFeedbackDetail(f)}>阅读课后反馈摘要 →</button>}</div>)}{!data.feedback.some(f=>f.course===selected.id)&&<p>尚无反馈摘要</p>}</div><div><h3>弱项与复习</h3><p>{data.questions.filter(q=>q.course===selected.id&&q.active&&['未掌握','模糊'].includes(q.mastery)).length} 道题需要巩固 · {selected.due} 道到期</p>{selected.files.filter(f=>f.name==='mistakes.md'||f.name==='recall-tracker.md').map(f=><button key={f.path} onClick={()=>navigate({file:f.path,page:1})}>{f.name==='mistakes.md'?'查看正式错题与弱项':'查看题目状态'}</button>)}</div><div><h3>最近练习</h3>{data.sessions.filter(s=>s.items.some(i=>i.course===selected.id)).slice(0,3).map(s=><p key={s.id}>{s.updatedAt?new Date(s.updatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):''} · {s.mode==='drill'?'精细追问':'掌握检测'} · {s.review?.importedAt?'已入账':s.status==='draft'?'草稿':'待入账'}</p>)}{data.userRole==='preview'?<p>个人练习详情仅向 admin 开放</p>:onHistory&&<button onClick={()=>onHistory(selected.id)}>查看全部课程练习 →</button>}</div></div>
   <TasksView key={selected.id} data={data} course={selected.id} compact onChanged={()=>onChanged?.()}/>
   <div className="files-toolbar"><span>{filtered.length} / {selected.files.length} 份资料</span><Input aria-label="搜索文件名" placeholder="搜索文件名关键词…" value={location.q} maxLength={100} onChange={e=>navigate({q:e.target.value},true,false)}/><Select value={week} onValueChange={week=>navigate({week})}><SelectTrigger aria-label="按教学周查看"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">全部教学周</SelectItem>{weeks.map(w=><SelectItem value={w} key={w}>{w==='长期资料'?w:w.replace('Week','官方 Week ')}</SelectItem>)}</SelectContent></Select><Select value={type} onValueChange={type=>navigate({type})}><SelectTrigger aria-label="按资料类型查看"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="all">全部资料类型</SelectItem>{types.map(t=><SelectItem key={t} value={t}>{typeNames[t]} · {t}</SelectItem>)}</SelectContent></Select></div>
   {filtered.length?<div className="file-list">{filtered.map(f=><button className="file-row" key={f.path} onClick={()=>navigate({file:f.path,page:1})}><FileText size={19}/><div><strong>{f.name}</strong><span>{f.week} · {typeNames[studyFileType(f.name)]} · {f.size<1024?`${f.size} B`:`${Math.round(f.size/1024)} KB`}</span></div><span className="file-action">阅读</span></button>)}</div>:<div className="empty-state"><FolderOpen/><h3>{selected.files.length?'没有匹配的资料':'课程已登记，等待资料'}</h3><p>{selected.files.length?'调整文件名关键词、周次或资料类型。':'收到课程资料后，这里会显示对应文件。'}</p>{selected.files.length>0&&<Button variant="outline" onClick={()=>navigate({q:'',week:'all',type:'all'})}>清除筛选</Button>}</div>}
  </section>:<div className="empty-state"><BookOpen/><h3>选择一门课程，打开资料</h3><p>课件、整理笔记和原始转录均可按文件名、周次和类型查找。</p></div>}
  <Dialog open={!!feedbackDetail} onOpenChange={v=>{if(!v)setFeedbackDetail(null);}}><DialogContent><DialogHeader><DialogTitle>{feedbackDetail?.course} · 课后反馈</DialogTitle><DialogDescription>来自 Git 同步摘要，最近记录：{feedbackDetail?.updatedAt||'未登记'}</DialogDescription></DialogHeader><div className="markdown-reader"><ReactMarkdown remarkPlugins={[remarkGfm]}>{feedbackDetail?.summary||''}</ReactMarkdown>{feedbackDetail?.summaryTruncated&&<p>摘要较长，更多内容请在 Notion 课程页查看。</p>}</div></DialogContent></Dialog>
  <Dialog open={!!preview} onOpenChange={open=>{if(!open)navigate({file:'',page:1});}}><DialogContent className="reader-dialog"><DialogHeader><DialogTitle>{preview?.name}</DialogTitle><DialogDescription>{preview?.week} · 原始资料按原文件展示</DialogDescription></DialogHeader>
   {markdown?(content.path!==preview?.path?<p>正在读取…</p>:content.error?<div><p role="alert">{content.error}</p><Button onClick={()=>{setContent({path:''});setRetry(n=>n+1);}}>重试读取</Button></div>:<div className="markdown-reader"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{a:({href,children})=>{let url=href||'';if(url&&!/^https?:/.test(url)&&!url.startsWith('#')){const resolved:string[]=[];for(const part of (preview!.path.split('/').slice(0,-1).join('/')+'/'+url).split('/')){if(part==='..')resolved.pop();else if(part!=='.')resolved.push(part);}url=fileUrl(resolved.join('/'));}return <a href={url} target="_blank" rel="noreferrer">{children}</a>;}}}>{content.text||''}</ReactMarkdown></div>):preview?.name.toLowerCase().endsWith('.pdf')?<PdfReader key={preview.path} url={fileUrl(preview.path)} name={preview.name} page={location.page} onPageChange={(page,replace)=>navigate({page},replace)}/>:preview&&/\.(png|jpe?g)$/i.test(preview.name)?<img className="image-reader" src={fileUrl(preview.path)} alt={preview.name}/>:<p>此格式可以下载后用对应应用打开。</p>}
   {preview&&<a className="reader-open" href={fileUrl(preview.path)} target="_blank" rel="noreferrer">在新标签页打开原文件<ExternalLink size={15}/></a>}
  </DialogContent></Dialog>
 </>;
}
