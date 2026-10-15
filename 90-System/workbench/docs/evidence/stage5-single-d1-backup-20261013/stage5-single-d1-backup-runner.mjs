import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync, execFileSync } from 'node:child_process';

const prefix = '/tmp/stage5-single-d1-backup-20261013';
const runtimeCommit = 'd8afec5f2d18b82110b5493171b3b5184192889f';
const expectedHead = 'c4625e59ca42919c3bc2bae2cc72c50fe98f8cda';
const testName = 'D1: complete backup bytes and actual independent restore issue an immutable read-only proof';
const args = ['--test','--test-reporter=tap',`--test-name-pattern=^${testName}$`,'tests/stage5-release-maintenance.mjs'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...a) => execFileSync('git',a,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const rootRequire = createRequire(path.join(process.cwd(),'package.json'));
const fixtureRequire = createRequire(rootRequire.resolve('wrangler/package.json'));
const dependency = (req,name) => { const file=req.resolve(`${name}/package.json`), bytes=fs.readFileSync(file); return {path:file,version:JSON.parse(bytes).version,sha256:sha(bytes)}; };
const resolved = () => {
  const esbuild=dependency(fixtureRequire,'esbuild');
  const binary=createRequire(esbuild.path).resolve('@esbuild/linux-x64/bin/esbuild');
  const workerd=rootRequire.resolve('@cloudflare/workerd-linux-64/bin/workerd');
  return {fixtureEsbuild:esbuild,fixtureEsbuildEntry:{path:fixtureRequire.resolve('esbuild'),sha256:sha(fs.readFileSync(fixtureRequire.resolve('esbuild')))},esbuildBinary:{path:binary,sha256:sha(fs.readFileSync(binary)),version:execFileSync(binary,['--version'],{encoding:'utf8'}).trim()},workerdBinary:{path:workerd,sha256:sha(fs.readFileSync(workerd)),version:execFileSync(workerd,['--version'],{encoding:'utf8'}).trim()}};
};
const tempDirs = () => fs.readdirSync('/tmp').filter(n=>n.startsWith('unnc-stage5-maintenance-')).sort();
const proofProducer = 'docs/evidence/stage5-release-preparation/stage5-source-proof.mjs';
const snapshot = label => {
  execFileSync(process.execPath,[proofProducer,`${prefix}-${label}.json`],{stdio:['ignore','pipe','pipe']});
  const j=read(`${prefix}-${label}.json`); j.resolvedDependencies=resolved();j.stage5ModuleTempDirectories=tempDirs();
  fs.writeFileSync(`${prefix}-${label}.json`,JSON.stringify(j,null,2)+'\n');return j;
};
if(git('rev-parse','HEAD')!==expectedHead||git('status','--porcelain'))throw Error('Require expected clean source head');
const runtimeDifference=git('diff','--name-only',runtimeCommit,'HEAD','--','app','components','cloud','lib','hooks','scripts','build','package.json','package-lock.json','tsconfig.json','vite.config.ts','tests/fixtures','tests/stage5-release-maintenance.mjs');
if(runtimeDifference)throw Error('Runtime or selected case differs from fixed runtime commit');
const before=snapshot('before');
const start=new Date().toISOString(), startNs=process.hrtime.bigint();
// Capture the exact test child status before any after-recorder command runs.
const child=spawnSync(process.execPath,args,{cwd:process.cwd(),timeout:120000,maxBuffer:16*1024*1024});
const elapsedSeconds=Number(process.hrtime.bigint()-startNs)/1e9;
const stdout=child.stdout??Buffer.alloc(0), stderr=child.stderr??Buffer.alloc(0);
fs.writeFileSync(`${prefix}-stdout.log`,stdout);fs.writeFileSync(`${prefix}-stderr.log`,stderr);
fs.writeFileSync(`${prefix}.log`,Buffer.concat([stdout,stderr]));
let after=null, afterError=null;
try{after=snapshot('after');}catch(error){afterError=String(error.message);}
const counts={};for(const name of ['tests','suites','pass','fail','cancelled','skipped','todo']){const m=stdout.toString('utf8').match(new RegExp(`^# ${name} (\\d+)$`,'m'));counts[name]=m?Number(m[1]):null;}
const checks={sameHead:after?.head===before.head,cleanBefore:before.status==='',cleanAfter:after?.status==='',sourcesUnchanged:JSON.stringify(after?.sources)===JSON.stringify(before.sources),dependenciesUnchanged:JSON.stringify(after?.deps)===JSON.stringify(before.deps),resolvedDependenciesUnchanged:JSON.stringify(after?.resolvedDependencies)===JSON.stringify(before.resolvedDependencies),locksUnchanged:after?.lockSha256===before.lockSha256&&after?.installedLockSha256===before.installedLockSha256};
const childSuccess=child.status===0&&child.signal===null&&!child.error;
const passed=childSuccess&&counts.tests===1&&counts.pass===1&&['fail','cancelled','skipped','todo'].every(n=>counts[n]===0)&&Object.values(checks).every(Boolean)&&!afterError;
const artifacts=Object.fromEntries([['before',`${prefix}-before.json`],['after',`${prefix}-after.json`],['stdout',`${prefix}-stdout.log`],['stderr',`${prefix}-stderr.log`],['log',`${prefix}.log`]].filter(([,file])=>fs.existsSync(file)).map(([name,file])=>[name,{path:file,bytes:fs.statSync(file).size,sha256:sha(fs.readFileSync(file))}]));
const result={schemaVersion:'stage5-single-d1-backup-proof-v1',expectedHead,testedHead:before.head,runtimeCommit,runtimeSourceDifference:runtimeDifference,selectedCase:testName,command:{executable:process.execPath,args,cwd:process.cwd()},startedAtUtc:start,finishedAtUtc:new Date().toISOString(),elapsedSeconds,actualNodeTestChild:{status:child.status,signal:child.signal,spawnError:child.error?{name:child.error.name,message:child.error.message,code:child.error.code}:null},counts,checks,passed,afterCaptureError:afterError,newStage5ModuleTemporaryDirectories:after?.stage5ModuleTempDirectories.filter(n=>!before.stage5ModuleTempDirectories.includes(n))??null,artifacts,combinedLogOrder:'Raw stdout followed by raw stderr; separate streams also saved.',fingerprintProducer:{path:proofProducer,sha256:sha(fs.readFileSync(proofProducer))},parentRecorder:{path:import.meta.filename,sha256:sha(fs.readFileSync(import.meta.filename)),testStatusCapturedBeforeAfterRecorder:true},scope:{singleCase:true,actualDisposableLocalD1:true,independentSecondLocalD1Restore:true,syntheticAccountsOnly:true,externalWorkerService:'forbidden',modelsCalled:false,productionReadOrWrite:false,resourcesOrCredentialsConfigured:false,previewStarted:false,wholeMaintenanceSuiteReexecuted:false},historicalEvidence:'Original14 result/child-status gap unchanged; this is one new source-bound test execution only.'};
fs.writeFileSync(`${prefix}-result.json`,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({passed,testedHead:before.head,runtimeCommit,actualNodeTestChild:result.actualNodeTestChild,counts,elapsedSeconds,checks,logSha256:artifacts.log.sha256,resultPath:`${prefix}-result.json`}));
process.exitCode=passed?0:(child.status??1)||1;
