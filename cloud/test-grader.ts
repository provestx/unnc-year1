import {potatoBank,potatoRevision,POTATO_COURSE,POTATO_NAME} from '../lib/potato-bank.mjs';
import type {Item,Review} from '../lib/workbench-types';
import {chinaDate,gradeItem,graderModel,unchanged,type GraderEnv} from './grader';

// 此接口只接受测试题：没有数据库、文件或正式状态写入。
export async function gradePotatoSession(input:unknown,env:GraderEnv):Promise<Review>{
 const raw=(input as {items?:unknown})?.items;
 if(!Array.isArray(raw)||!raw.length||raw.length>potatoBank.length)throw new Error('测试题目无效');
 const seen=new Set<string>();
 const items:Item[]=raw.map(item=>{
  const q=potatoBank.find(q=>q.id===item?.id);
  if(!q||seen.has(q.id))throw new Error('测试题目不存在或重复');seen.add(q.id);
  if(typeof item.answer!=='string'||item.answer.length>10000||!['answered','skipped','pending'].includes(item.state)||(item.state==='answered'&&!item.answer.trim()))throw new Error('回答格式无效');
  return {id:q.id,question:q.question,course:POTATO_COURSE,week:'题库',answer:item.answer,state:item.state};
 });
 if(!env.GRADER_API_KEY)throw new Error('批改服务尚未配置');
 const startedAt=new Date().toISOString(),today=chinaDate(new Date());
 const result=await Promise.all(items.map(async item=>{
  if(item.state!=='answered')return unchanged(item,undefined);
  const reviewed=await gradeItem(env,item,undefined,POTATO_NAME,potatoRevision,today);
  // 反馈仅展示本轮判定，不改变下一次题干或安排正式复习。
  return {...reviewed,nextStem:'',next:'',last:'',streak:0,substantive:false};
 }));
 return {status:'graded',startedAt,gradedAt:new Date().toISOString(),importedAt:null,model:graderModel(env),error:null,items:result};
}
