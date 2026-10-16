// Real D1 SELECT projection only. No model, recovery, update or deletion.
import fs from 'node:fs';
import path from 'node:path';
const REF='refs/heads/codex/diagnose-intake-quota-20261017';
const ENDPOINT='https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query';
const report={scope:'fixed-native-capacity-projection-20261017',status:'failed',code:'DIAGNOSTIC_UNAVAILABLE',queryCount:0,httpStatus:null};
class SafeFailure extends Error{constructor(code){super(code);this.code=code;}}
const codes=new Set(['RUNNER_SCOPE_REQUIRED','D1_REQUEST_UNAVAILABLE','D1_HTTP_ERROR','D1_RESPONSE_INVALID','D1_QUERY_REJECTED','D1_READ_ONLY_UNCONFIRMED','STRUCTURE_INVALID']);
// Copied verbatim from upload-capacity-fix-worktree repository.ts:62-74.
const activeCapacitySql=`state IN ('staged','validating','parsing','awaiting_confirmation')
  AND COALESCE(
    state='awaiting_confirmation'
    AND json_extract(payload,'$.status.state')=state
    AND json_extract(payload,'$.status.modelJob.state')='running'
    AND COALESCE(json_type(payload,'$.draft'),'null')='null'
    AND COALESCE(json_type(payload,'$.status.draft'),'null')='null'
    AND json_type(payload,'$.workDeadline')='text'
    AND length(json_extract(payload,'$.workDeadline'))=24
    AND strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.workDeadline'),'+0 seconds')=json_extract(payload,'$.workDeadline')
    AND json_extract(payload,'$.workDeadline')<=?,
    0)=0`;
const canonical=(value)=>`COALESCE(length(${value})=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',${value},'+0 seconds')=${value},0)`;
const checks={
  canonicalUtcAccepted:canonical("'2026-10-17T12:00:00.000Z'"),
  canonicalExpiredUtcAccepted:canonical("'2026-10-17T11:59:59.999Z'"),
  canonicalLiveUtcAccepted:canonical("'2026-10-17T12:00:00.001Z'"),
  invalidFebruaryDayRejected:`NOT (${canonical("'2026-02-30T00:00:00.000Z'")})`,
  hour24Rejected:`NOT (${canonical("'2026-10-17T24:00:00.000Z'")})`,
  invalidMonthRejected:`NOT (${canonical("'2026-13-01T00:00:00.000Z'")})`,
  missingMillisecondsRejected:`NOT (${canonical("'2026-10-17T11:00:00Z'")})`,
  offsetFormRejected:`NOT (${canonical("'2026-10-17T11:00:00.000+00:00'")})`,
  dateOnlyRejected:`NOT (${canonical("'2026-10-17'")})`,
  leadingSpaceRejected:`NOT (${canonical("' 2026-10-17T11:00:00.000Z'")})`,
  nullRejected:`NOT (${canonical('NULL')})`,
  emptyRejected:`NOT (${canonical("''")})`,
  malformedRejected:`NOT (${canonical("'invalid'")})`,
};
const sql=`WITH target AS (SELECT id FROM auth_users WHERE username='provestx'),
owned AS (SELECT state,payload FROM material_intakes WHERE owner_id IN (SELECT id FROM target)),
totals AS (SELECT count(CASE WHEN state IN ('staged','validating','parsing','awaiting_confirmation') THEN 1 END) AS oldActive,
  count(CASE WHEN ${activeCapacitySql} THEN 1 END) AS newActive FROM owned)
SELECT (SELECT COUNT(*) FROM target) AS accountMatchedCount,oldActive,newActive,oldActive-newActive AS excludedCount,
  ${Object.entries(checks).map(([key,value])=>`CASE WHEN (${value}) THEN 1 ELSE 0 END AS ${key}`).join(',\n  ')}
FROM totals`;
const integer=v=>Number.isSafeInteger(v)&&v>=0;
try{
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REPOSITORY!=='provestx/unnc-year1'
    ||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!==REF
    ||!process.env.RUNNER_TEMP||!process.env.CLOUDFLARE_API_TOKEN)throw new SafeFailure('RUNNER_SCOPE_REQUIRED');
  let response;report.queryCount=1;
  try{response=await fetch(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,'Content-Type':'application/json'},
    body:JSON.stringify({sql,params:[new Date().toISOString()]})});}
  catch{throw new SafeFailure('D1_REQUEST_UNAVAILABLE');}
  report.httpStatus=response.status;if(!response.ok)throw new SafeFailure('D1_HTTP_ERROR');
  let body;try{body=await response.json();}catch{throw new SafeFailure('D1_RESPONSE_INVALID');}
  if(body?.success!==true||!Array.isArray(body.result)||body.result.length!==1||body.result[0]?.success!==true)throw new SafeFailure('D1_QUERY_REJECTED');
  const result=body.result[0];
  if(result.meta?.rows_written!==0||result.meta?.changed_db!==false)throw new SafeFailure('D1_READ_ONLY_UNCONFIRMED');
  if(!Array.isArray(result.results)||result.results.length!==1)throw new SafeFailure('STRUCTURE_INVALID');
  const raw=result.results[0],counts=['accountMatchedCount','oldActive','newActive','excludedCount'],assertions=Object.keys(checks);
  if(!raw||Object.keys(raw).length!==counts.length+assertions.length||!counts.every(key=>integer(raw[key]))
    ||!assertions.every(key=>raw[key]===0||raw[key]===1))throw new SafeFailure('STRUCTURE_INVALID');
  const dates=Object.fromEntries(assertions.map(key=>[key,raw[key]===1]));
  const projectionMonotone=raw.newActive<=raw.oldActive&&raw.excludedCount===raw.oldActive-raw.newActive;
  Object.assign(report,{status:'success',code:'CAPACITY_PROJECTION_READ',
    readOnly:{rowsWritten:0,changedDb:false,rowsRead:integer(result.meta.rows_read)?result.meta.rows_read:null},
    counts:Object.fromEntries(counts.map(key=>[key,raw[key]])),dateAssertions:dates,
    dateAssertionsAllExpected:Object.values(dates).every(Boolean),projectionMonotone,
    projectionVerified:raw.accountMatchedCount===1&&projectionMonotone&&Object.values(dates).every(Boolean),
    semantics:{samePredicateAsReadAndBatchGuards:true,serverIsoNowParameter:true,sqlDateRuntime:'target-real-D1',mutationPerformed:false}});
}catch(error){report.code=error instanceof SafeFailure&&codes.has(error.code)?error.code:'DIAGNOSTIC_UNAVAILABLE';process.exitCode=1;}
finally{
  const output=JSON.stringify(report,null,2)+'\n';
  try{
    if(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_TEMP){const file=path.join(process.env.RUNNER_TEMP,'capacity-projection-20261017','structure.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,output);}
    console.log(output);
  }catch{console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');process.exitCode=1;}
}
