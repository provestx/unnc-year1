// Fixed runner-only investigation of one existing PDF; SELECT only, no replay.
import fs from 'node:fs';
import path from 'node:path';
const REF='refs/heads/codex/diagnose-intake-quota-20261017';
const ENDPOINT='https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query';
const report={scope:'fixed-foreground-retention-acceptance-20261017',status:'failed',code:'DIAGNOSTIC_UNAVAILABLE',queryCount:0,httpStatus:null};
class SafeFailure extends Error { constructor(code){super(code);this.code=code;} }
const codes=new Set(['RUNNER_SCOPE_REQUIRED','D1_REQUEST_UNAVAILABLE','D1_HTTP_ERROR','D1_RESPONSE_INVALID','D1_QUERY_REJECTED','D1_READ_ONLY_UNCONFIRMED','STRUCTURE_INVALID']);
const intakeStates=['staged','validating','parsing','awaiting_confirmation','committed','failed','cancelled','reclaim_pending','reclaimed'];
const jobStates=['queued','running','complete','failed','unknown','cancelled'];
const failureCodes=['AUTH_REQUIRED','FORBIDDEN','NOT_FOUND','INVALID_INPUT','REVISION_CONFLICT','IDEMPOTENCY_CONFLICT','UPLOAD_REQUIRED','UNSAFE_OUTPUT','MODEL_DISABLED','USAGE_LIMIT','RECLAIMED','UNAVAILABLE','SOURCE_UNAVAILABLE','GRADE_UNCERTAIN'];
const phases=['send_authorization','identity_revalidation','image_policy','transport','response_read','response_validation','capture_persist','ledger_finish','receipt_identity'];
const executionStates=['claimed','reserved','dispatch_intent','captured','complete','not_sent','unknown'];
const enumSQL=(expr,values)=>`CASE WHEN ${expr} IS NULL THEN 'none' WHEN ${expr} IN (${values.map(v=>`'${v}'`).join(',')}) THEN ${expr} ELSE 'unrecognized' END`;
const flag=(payload,key)=>`CASE WHEN json_type(${payload},'${key}')='object' THEN 1 ELSE 0 END`;
const delta=(expr)=>`CASE WHEN julianday(${expr}) IS NOT NULL THEN CAST(ROUND((julianday(${expr})-julianday(json_extract(s.payload,'$.uploadedAt')))*86400000) AS INTEGER) ELSE NULL END`;
const http=(payload,key)=>`CASE WHEN json_type(${payload},'${key}')='integer' AND json_extract(${payload},'${key}') BETWEEN 100 AND 599 THEN json_extract(${payload},'${key}') ELSE NULL END`;
// No raw payload, identifier, hash, username, provider ID or response body is
// projected. Multiple matches produce only their count; details use sample.
const sql=`WITH matched AS (
  SELECT i.* FROM material_intakes i JOIN auth_users u ON u.id=i.owner_id
  WHERE u.username='provestx'
    AND json_extract(i.payload,'$.status.retentionUntil')='2026-10-23T20:05:00.930Z'
), sample AS (
  SELECT * FROM matched WHERE (SELECT COUNT(*) FROM matched)=1
), operations AS (
  SELECT o.* FROM material_intake_operations o JOIN sample s ON o.intake_id=s.intake_id AND o.actor_id=s.owner_id
), calls AS (
  SELECT c.* FROM material_model_calls c JOIN sample s ON c.intake_id=s.intake_id
), executions AS (
  SELECT e.payload FROM workbench_snapshot e JOIN sample s
    ON e.id='stage2-budget:execution.'||s.owner_id||'.'||json_extract(s.payload,'$.status.modelJob.operationId')
), usage AS (
  SELECT a.* FROM ai_daily_usage a JOIN sample s ON a.principal_key='native:'||s.owner_id
  WHERE json_extract(a.budget_binding,'$.request.intakeId')=s.intake_id
    OR EXISTS(SELECT 1 FROM calls c WHERE c.attempt_id=a.attempt_id)
    OR EXISTS(SELECT 1 FROM executions e WHERE json_extract(e.payload,'$.attemptId')=a.attempt_id)
)
SELECT (SELECT COUNT(*) FROM matched) AS matchedCount,
  (SELECT json_object(
    'state',${enumSQL('s.state',intakeStates)},
    'modelJobState',${enumSQL("json_extract(s.payload,'$.status.modelJob.state')",jobStates)},
    'failureCode',${enumSQL("json_extract(s.payload,'$.status.failure.code')",failureCodes)},
    'attempt',s.attempt,'jobAttempt',json_extract(s.payload,'$.status.modelJob.attempt'),
    'parseAttempts',json_extract(s.payload,'$.parseAttempts'),
    'parsedRevisionPresent',CASE WHEN json_type(s.payload,'$.parsedRevision')='text' THEN 1 ELSE 0 END,
    'pageCount',CASE WHEN json_type(s.payload,'$.pages')='array' THEN json_array_length(s.payload,'$.pages') ELSE NULL END,
    'unitCount',json_extract(s.payload,'$.status.document.unitCount'),
    'draftPresent',${flag('s.payload','$.draft')},'statusDraftPresent',${flag('s.payload','$.status.draft')},
    'draftCompletionPresent',${flag('s.payload','$.draftCompletion')},
    'draftRecallCount',CASE WHEN json_type(s.payload,'$.draft.value.recallQuestions')='array' THEN json_array_length(s.payload,'$.draft.value.recallQuestions') ELSE NULL END,
    'statusDraftRecallCount',CASE WHEN json_type(s.payload,'$.status.draft.value.recallQuestions')='array' THEN json_array_length(s.payload,'$.status.draft.value.recallQuestions') ELSE NULL END,
    'draftCompletionMatches',CASE WHEN json_extract(s.payload,'$.draftCompletion.operationId')=json_extract(s.payload,'$.status.modelJob.operationId')
      AND json_extract(s.payload,'$.draftCompletion.attempt')=json_extract(s.payload,'$.status.modelJob.attempt')
      AND json_extract(s.payload,'$.draftCompletion.draftRevision')=json_extract(s.payload,'$.draft.revision')
      AND json_extract(s.payload,'$.draft.revision')=json_extract(s.payload,'$.status.draft.revision') THEN 1 ELSE 0 END,
    'deadlinePresent',CASE WHEN json_extract(s.payload,'$.workDeadline') IS NULL THEN 0 ELSE 1 END,
    'deadlineValid',CASE WHEN julianday(json_extract(s.payload,'$.workDeadline')) IS NOT NULL THEN 1 ELSE 0 END,
    'deadlineExpired',CASE WHEN julianday(json_extract(s.payload,'$.workDeadline')) IS NOT NULL
      THEN CASE WHEN julianday(json_extract(s.payload,'$.workDeadline'))<=julianday('now') THEN 1 ELSE 0 END ELSE NULL END,
    'touchedAfterUploadMs',${delta("json_extract(s.payload,'$.touchedAt')")},
    'retentionBaseAfterUploadMs',CAST(ROUND((julianday(json_extract(s.payload,'$.status.retentionUntil'))-7-julianday(json_extract(s.payload,'$.uploadedAt')))*86400000) AS INTEGER),
    'deadlineAfterUploadMs',${delta("json_extract(s.payload,'$.workDeadline')")},
    'snapshotAfterUploadMs',${delta("strftime('%Y-%m-%dT%H:%M:%fZ','now')")}
  ) FROM sample s) AS intake,
  (SELECT json_group_array(json_object('route',route,'state',state,'receiptState',receiptState,
    'receiptJobState',receiptJobState,'count',n)) FROM (
      SELECT ${enumSQL('o.route',['/intake/upload','/intake/draft','/intake/confirm','/intake/cancel','/intake/resume','/intake/regenerate'])} AS route,
        ${enumSQL('o.state',['pending','complete'])} AS state,
        ${enumSQL("json_extract(o.receipt,'$.state')",intakeStates)} AS receiptState,
        ${enumSQL("json_extract(o.receipt,'$.modelJob.state')",jobStates)} AS receiptJobState,
        COUNT(*) AS n FROM operations o GROUP BY 1,2,3,4
  )) AS operations,
  (SELECT json_group_array(json_object(
    'state',${enumSQL('c.state',['pending','complete','unknown'])},
    'outcome',${enumSQL("json_extract(c.payload,'$.outcome')",['succeeded','invalid_response','failed','timeout'])},
    'billing',${enumSQL("json_extract(c.payload,'$.billing')",['reported','unknown','not_sent'])},
    'failureCode',${enumSQL("json_extract(c.payload,'$.code')",failureCodes)},
    'httpStatus',${http('c.payload','$.providerHttpStatus')},
    'usagePresent',${flag('c.payload','$.usage')},
    'startedAfterUploadMs',${delta("json_extract(c.payload,'$.startedAt')")},
    'finishedAfterUploadMs',${delta("json_extract(c.payload,'$.finishedAt')")},
    'durationMs',json_extract(c.payload,'$.durationMs')
  )) FROM calls c JOIN sample s) AS modelCalls,
  (SELECT json_group_array(json_object(
    'state',${enumSQL("json_extract(e.payload,'$.state')",executionStates)},
    'failurePhase',${enumSQL("json_extract(e.payload,'$.failurePhase')",phases)},
    'outcome',${enumSQL("json_extract(e.payload,'$.result.outcome')",['succeeded','invalid_response','failed','timeout'])},
    'billing',${enumSQL("json_extract(e.payload,'$.result.billing')",['reported','unknown','not_sent'])},
    'failureCode',${enumSQL("json_extract(e.payload,'$.result.code')",failureCodes)},
    'httpStatus',${http('e.payload','$.result.providerHttpStatus')},
    'startPresent',${flag('e.payload','$.start')},'resultPresent',${flag('e.payload','$.result')},
    'receiptPresent',${flag('e.payload','$.receipt')},'capturePresent',${flag('e.payload','$.receipt.capture')},
    'usagePresent',${flag('e.payload','$.result.usage')},
    'captureKnownChargeMicros',json_extract(e.payload,'$.receipt.capture.chargedCostMicros'),
    'startedAfterUploadMs',${delta("COALESCE(json_extract(e.payload,'$.start.startedAt'),json_extract(e.payload,'$.result.startedAt'))")},
    'finishedAfterUploadMs',${delta("json_extract(e.payload,'$.result.finishedAt')")},
    'durationMs',json_extract(e.payload,'$.result.durationMs')
  )) FROM executions e JOIN sample s) AS executions,
  (SELECT json_group_array(json_object(
    'state',${enumSQL('a.state',['prepared','reserved','sent','settled','unknown','not_sent','imported'])},
    'purpose',${enumSQL('a.purpose',['practice','upload'])},
    'reservedMicros',a.reserved_cost_micros,'knownChargeMicros',a.charged_cost_micros,
    'reservedAfterUploadMs',${delta('a.reserved_at')},'sentAfterUploadMs',${delta('a.sent_at')},
    'settledAfterUploadMs',${delta('a.settled_at')}
  )) FROM usage a JOIN sample s) AS usage`;

const integer=(v)=>Number.isSafeInteger(v)&&v>=0;
const nullable=(check)=>(v)=>v===null||check(v);
const timing=nullable(v=>Number.isSafeInteger(v)&&v>=-86_400_000&&v<=31_536_000_000);
const count=nullable(integer);
const bit=v=>v===0||v===1;
const enumeration=values=>v=>[...values,'none','unrecognized'].includes(v);
const common={state:enumeration(executionStates),outcome:enumeration(['succeeded','invalid_response','failed','timeout']),
  billing:enumeration(['reported','unknown','not_sent']),failureCode:enumeration(failureCodes),
  httpStatus:nullable(v=>integer(v)&&v>=100&&v<=599)};
function clean(value,spec){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==Object.keys(spec).length
    ||!Object.entries(spec).every(([key,check])=>Object.hasOwn(value,key)&&check(value[key]))) throw new SafeFailure('STRUCTURE_INVALID');
  return Object.fromEntries(Object.keys(spec).map(key=>[key,value[key]]));
}
function list(raw,spec){
  let value;try{value=JSON.parse(raw);}catch{throw new SafeFailure('STRUCTURE_INVALID');}
  if(!Array.isArray(value)||value.length>100) throw new SafeFailure('STRUCTURE_INVALID');
  return value.map(item=>clean(item,spec));
}
try{
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REPOSITORY!=='provestx/unnc-year1'
    ||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!==REF
    ||!process.env.RUNNER_TEMP||!process.env.CLOUDFLARE_API_TOKEN) throw new SafeFailure('RUNNER_SCOPE_REQUIRED');
  let response;report.queryCount=1;
  try{response=await fetch(ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({sql})});}
  catch{throw new SafeFailure('D1_REQUEST_UNAVAILABLE');}
  report.httpStatus=response.status;if(!response.ok)throw new SafeFailure('D1_HTTP_ERROR');
  let body;try{body=await response.json();}catch{throw new SafeFailure('D1_RESPONSE_INVALID');}
  if(body?.success!==true||!Array.isArray(body.result)||body.result.length!==1||body.result[0]?.success!==true)throw new SafeFailure('D1_QUERY_REJECTED');
  const result=body.result[0];
  if(result.meta?.rows_written!==0||result.meta?.changed_db!==false)throw new SafeFailure('D1_READ_ONLY_UNCONFIRMED');
  if(!Array.isArray(result.results)||result.results.length!==1)throw new SafeFailure('STRUCTURE_INVALID');
  const raw=result.results[0];
  if(!raw||Object.keys(raw).length!==6||!['matchedCount','intake','operations','modelCalls','executions','usage'].every(key=>Object.hasOwn(raw,key))||!integer(raw.matchedCount))throw new SafeFailure('STRUCTURE_INVALID');
  Object.assign(report,{readOnly:{rowsWritten:0,changedDb:false,rowsRead:integer(result.meta.rows_read)?result.meta.rows_read:null},matchedCount:raw.matchedCount});
  if(raw.matchedCount!==1){Object.assign(report,{status:'success',code:'TARGET_NOT_UNIQUE_DETAILS_SKIPPED'});}
  else{
    let intake;try{intake=JSON.parse(raw.intake);}catch{throw new SafeFailure('STRUCTURE_INVALID');}
    intake=clean(intake,{state:enumeration(intakeStates),modelJobState:enumeration(jobStates),failureCode:enumeration(failureCodes),
      attempt:integer,jobAttempt:count,parseAttempts:count,parsedRevisionPresent:bit,pageCount:count,unitCount:count,
      draftPresent:bit,statusDraftPresent:bit,draftCompletionPresent:bit,draftRecallCount:count,statusDraftRecallCount:count,draftCompletionMatches:bit,deadlinePresent:bit,deadlineValid:bit,deadlineExpired:nullable(bit),
      touchedAfterUploadMs:timing,retentionBaseAfterUploadMs:timing,deadlineAfterUploadMs:timing,snapshotAfterUploadMs:timing});
    const operations=list(raw.operations,{route:enumeration(['/intake/upload','/intake/draft','/intake/confirm','/intake/cancel','/intake/resume','/intake/regenerate']),
      state:enumeration(['pending','complete']),receiptState:enumeration(intakeStates),receiptJobState:enumeration(jobStates),count:integer});
    const modelCalls=list(raw.modelCalls,{...common,state:enumeration(['pending','complete','unknown']),usagePresent:bit,
      startedAfterUploadMs:timing,finishedAfterUploadMs:timing,durationMs:count});
    const executions=list(raw.executions,{...common,failurePhase:enumeration(phases),startPresent:bit,resultPresent:bit,
      receiptPresent:bit,capturePresent:bit,usagePresent:bit,captureKnownChargeMicros:count,
      startedAfterUploadMs:timing,finishedAfterUploadMs:timing,durationMs:count});
    const usage=list(raw.usage,{state:enumeration(['prepared','reserved','sent','settled','unknown','not_sent','imported']),purpose:enumeration(['practice','upload']),
      reservedMicros:integer,knownChargeMicros:count,reservedAfterUploadMs:timing,sentAfterUploadMs:timing,settledAfterUploadMs:timing});
    Object.assign(report,{status:'success',code:'FIXED_SAMPLE_STRUCTURE_READ',intake,operations,modelCalls,executions,usage,
      counts:{modelCallCount:modelCalls.length,currentJobExecutionEntryCount:executions.length,usageRecordCount:usage.length,
        sentUsageCount:usage.filter(row=>row.sentAfterUploadMs!==null).length,
        succeededCallCount:modelCalls.filter(row=>row.outcome==='succeeded').length},
      semantics:{timingsAreMillisecondsAfterUpload:true,sentAtIsLocalMarkerNotProviderReceipt:true,
        nullChargeIsUnknownNotZero:true,missingFailurePhaseDoesNotExcludeLaterReceiptOrPersistenceFailure:true}});
  }
}catch(error){report.code=error instanceof SafeFailure&&codes.has(error.code)?error.code:'DIAGNOSTIC_UNAVAILABLE';process.exitCode=1;}
finally{
  // No exceptions, stacks, raw SQL/API objects, source content or environment.
  const output=JSON.stringify(report,null,2)+'\n';
  try{
    if(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_TEMP){const file=path.join(process.env.RUNNER_TEMP,'foreground-acceptance-20261017','structure.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,output);}
    console.log(output);
  }catch{console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');process.exitCode=1;}
}
