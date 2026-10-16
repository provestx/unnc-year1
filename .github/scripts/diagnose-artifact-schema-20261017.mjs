// One fixed sqlite_schema SELECT; never attempts inserts or PRAGMA changes.
import fs from 'node:fs';
import path from 'node:path';
const REF='refs/heads/codex/diagnose-intake-quota-20261017';
const ENDPOINT='https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/d1/database/9ff1205b-a4b4-4462-8b10-1c04bdb70fe6/query';
const report={scope:'fixed-material-intake-artifacts-schema-20261017',status:'failed',code:'DIAGNOSTIC_UNAVAILABLE',queryCount:0,httpStatus:null};
class SafeFailure extends Error{constructor(code){super(code);this.code=code;}}
const codes=new Set(['RUNNER_SCOPE_REQUIRED','D1_REQUEST_UNAVAILABLE','D1_HTTP_ERROR','D1_RESPONSE_INVALID','D1_QUERY_REJECTED','D1_READ_ONLY_UNCONFIRMED','STRUCTURE_INVALID']);
// Only the named table is inspected. No DDL text leaves this SELECT.
const sql=`WITH target AS (
  SELECT lower(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),'')) AS compact
  FROM sqlite_schema WHERE type='table' AND name='material_intake_artifacts'
), declaration AS (
  SELECT compact,
    CASE WHEN instr(compact,'intake_idtext')>0
      AND instr(substr(compact,instr(compact,'intake_idtext')),',')>0
      THEN substr(compact,instr(compact,'intake_idtext'),instr(substr(compact,instr(compact,'intake_idtext')),',')-1)
      ELSE NULL END AS intake_column
  FROM target
)
SELECT COUNT(*) AS tableCount,
  COALESCE(MIN(CASE WHEN instr(compact,'referencesmaterial_intakes(intake_id)')>0 THEN 1 ELSE 0 END),0) AS referencesMaterialIntakes,
  COALESCE(MIN(CASE WHEN intake_column IS NOT NULL AND instr(intake_column,'notnull')=0
    AND instr(intake_column,'primarykey')=0 THEN 1 ELSE 0 END),0) AS intakeIdNullableStructure,
  COALESCE(MAX(CASE WHEN instr(compact,'deferrable')>0 THEN 1 ELSE 0 END),0) AS deferrableKeywordPresent
FROM declaration`;
try{
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REPOSITORY!=='provestx/unnc-year1'
    ||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!==REF
    ||!process.env.RUNNER_TEMP||!process.env.CLOUDFLARE_API_TOKEN)throw new SafeFailure('RUNNER_SCOPE_REQUIRED');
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
  const raw=result.results[0],flags=['referencesMaterialIntakes','intakeIdNullableStructure','deferrableKeywordPresent'];
  if(!raw||Object.keys(raw).length!==4||!Number.isSafeInteger(raw.tableCount)||raw.tableCount<0
    ||!flags.every(key=>raw[key]===0||raw[key]===1))throw new SafeFailure('STRUCTURE_INVALID');
  Object.assign(report,{status:'success',code:'NAMED_TABLE_STRUCTURE_READ',
    readOnly:{rowsWritten:0,changedDb:false},tableCount:raw.tableCount,
    ...Object.fromEntries(flags.map(key=>[key,raw[key]===1]))});
}catch(error){report.code=error instanceof SafeFailure&&codes.has(error.code)?error.code:'DIAGNOSTIC_UNAVAILABLE';process.exitCode=1;}
finally{
  // No DDL, raw API response, exception message/stack or credentials are logged.
  const output=JSON.stringify(report,null,2)+'\n';
  try{
    if(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_TEMP){const file=path.join(process.env.RUNNER_TEMP,'artifact-schema-20261017','structure.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,output);}
    console.log(output);
  }catch{console.log('{"status":"failed","code":"OUTPUT_UNAVAILABLE"}');process.exitCode=1;}
}
