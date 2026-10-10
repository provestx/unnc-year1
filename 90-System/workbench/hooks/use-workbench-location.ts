"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {locationDefaults,locationSearch,locationHref,readLocation,restoreLocation} from '@/lib/workbench-state.mjs';
export type WorkbenchLocation=typeof locationDefaults;
export function useWorkbenchLocation(protectedInput:()=>boolean){
 const [location,setLocation]=useState<WorkbenchLocation>(locationDefaults);
 const current=useRef(locationDefaults),index=useRef(0),undoing=useRef(false),guard=useRef(protectedInput);
 useEffect(()=>{guard.current=protectedInput;},[protectedInput]);
 useEffect(()=>{
  const initial=restoreLocation(window.location.search,window.location.pathname,window.history.state?.workbenchLocation);current.current=initial;
  // Hydrate the browser URL after SSR; this is an external browser state source.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  setLocation(initial);
  index.current=Number(window.history.state?.workbenchIndex)||0;
  window.history.replaceState({...window.history.state,workbenchIndex:index.current,workbenchLocation:initial},'',locationHref(initial));
  function pop(event:PopStateEvent){
   if(undoing.current){undoing.current=false;return;}
   const nextIndex=Number(event.state?.workbenchIndex)||0;
   if(guard.current()&&!window.confirm('当前有未保存的内容或正在处理的操作。继续离开吗？')){
    const delta=index.current-nextIndex;
    if(delta){undoing.current=true;window.history.go(delta);}else window.history.replaceState({...event.state,workbenchIndex:index.current,workbenchLocation:current.current},'',locationHref(current.current));
    return;
   }
   index.current=nextIndex;current.current=restoreLocation(window.location.search,window.location.pathname,event.state?.workbenchLocation);setLocation(current.current);
  }
  function unload(event:BeforeUnloadEvent){if(guard.current()){event.preventDefault();event.returnValue='';}}
  window.addEventListener('popstate',pop);window.addEventListener('beforeunload',unload);
  return ()=>{window.removeEventListener('popstate',pop);window.removeEventListener('beforeunload',unload);};
 },[]);
 const navigate=useCallback((patch:Partial<WorkbenchLocation>,replace=false,check=true)=>{
  const next=readLocation(locationSearch({...current.current,...patch}));
  if(locationSearch(next)===locationSearch(current.current))return true;
  if(check&&guard.current()&&!window.confirm('当前有未保存的内容或正在处理的操作。继续离开吗？'))return false;
  if(!replace)index.current++;
  window.history[replace?'replaceState':'pushState']({...window.history.state,workbenchIndex:index.current,workbenchLocation:next},'',locationHref(next));
  current.current=next;setLocation(next);return true;
 },[]);
 return {location,navigate};
}
