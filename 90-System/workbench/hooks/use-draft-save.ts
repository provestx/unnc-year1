"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import type {Session} from '@/lib/workbench-types';

type WriteInput=Session & {finish?:boolean;advanceDrill?:boolean};
export function useDraftSave(session:Session|null,answer:string,enabled:boolean,onSaved:(s:Session)=>void){
 const latest=useRef(session),queue=useRef<Promise<unknown>>(Promise.resolve()),pending=useRef<WriteInput & {requestId:string}|null>(null);
 const onSavedRef=useRef(onSaved);
 const [saving,setSaving]=useState(false),[failureState,setFailure]=useState<{id?:string;message:string}|null>(null),[retry,setRetry]=useState(0);
 const failure=failureState?.id===session?.id?failureState?.message||'':'';
 useEffect(()=>{latest.current=session;onSavedRef.current=onSaved;},[session,onSaved]);
 const write=useCallback((input:WriteInput)=>{
  // Serialize autosave, manual save and advancement. A retry keeps the original
  // request ID/body, including after the server saved but its response was lost.
  setSaving(true);setFailure(null);
  async function send(body:WriteInput & {requestId:string}){
   pending.current=body;
   const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
   try{
    const r=await fetch('/api/local/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
    const result=await r.json() as Session & {error?:string};
    if(!r.ok){pending.current=null;throw new Error(result.error||'保存失败');}
    pending.current=null;latest.current=result;onSavedRef.current(result);return result;
   }finally{clearTimeout(timeout);}
  }
  const operation=queue.current.catch(()=>{}).then(async()=>{
   const oldPending=pending.current;
   if(oldPending){
    if(oldPending.id===input.id)await send(oldPending);
    else pending.current=null; // A confirmed session switch discards the prior editor.
   }
   const previous=latest.current?.id===input.id?latest.current:null;
   if(previous?.status==='awaiting-review')return previous;
   return send({...input,updatedAt:previous?.updatedAt||input.updatedAt,requestId:crypto.randomUUID()});
  });
  queue.current=operation;
  void operation.catch(e=>setFailure({id:input.id,message:e instanceof Error&&e.name!=='AbortError'?e.message:'保存连接中断，回答仍在本页，请重试。'})).finally(()=>setSaving(false));
  return operation;
 },[]);
 const dirty=!!session&&session.status!=='awaiting-review'&&answer!==(session.items[session.index]?.answer||'');
 useEffect(()=>{
  if(!enabled||!session||!dirty||saving||failure)return;
  const timer=setTimeout(()=>{
   const items=session.items.map((i,n)=>n===session.index?{...i,answer}:i);
   void write({...session,items:items.map(i=>{const copy={...i};delete copy.drillAttempts;return copy;})}).catch(()=>{});
  },900);
  return ()=>clearTimeout(timer);
 },[session,answer,enabled,dirty,saving,failure,retry,write]);
 return {write,saving,dirty,failure,retry:()=>{setFailure(null);setRetry(n=>n+1);}};
}
