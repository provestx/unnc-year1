export type RoutineDiagnostic = {
 status:number;
 errorType?:string;
 requestId?:string;
 ray?:string;
};

export class RoutineFireError extends Error {
 readonly diagnostic:RoutineDiagnostic;
 constructor(message:string,diagnostic:RoutineDiagnostic){
  super(message);
  this.name='RoutineFireError';
  this.diagnostic=diagnostic;
 }
}

const identifier=(value:unknown)=>typeof value==='string'&&/^[\w.-]{1,150}$/.test(value)?value:undefined;
const detail=(value:unknown)=>typeof value==='string'?value.replace(/sk-ant-[\w-]+/g,'[令牌已隐藏]').replace(/[\r\n\t]/g,' ').slice(0,120):'';

// Only retain diagnostic identifiers; never log request headers, tokens or raw bodies.
export async function routineFireError(response:Response):Promise<RoutineFireError>{
 const body=await response.json().catch(()=>null) as {request_id?:unknown;error?:{type?:unknown;message?:unknown}}|null;
 const diagnostic:RoutineDiagnostic={
  status:response.status,
  errorType:identifier(body?.error?.type),
  requestId:identifier(response.headers.get('request-id'))||identifier(body?.request_id),
  ray:identifier(response.headers.get('cf-ray')),
 };
 const summary=response.status===401?'同步令牌未通过验证，请核对是否为当前任务的令牌'
  :response.status===403?'Claude 拒绝了同步请求，请检查 API 权限或请求来源；可暂到 Claude 的云端同步任务点 Run now'
  :response.status===429?'唤起次数已达每小时上限，请稍后再试'
  :'唤起学习助手失败，请稍后再试';
 const reason=detail(body?.error?.message);
 return new RoutineFireError(summary+`（${response.status}${reason?'：'+reason:''}）`+(diagnostic.requestId?`；请求编号：${diagnostic.requestId}`:''),diagnostic);
}
