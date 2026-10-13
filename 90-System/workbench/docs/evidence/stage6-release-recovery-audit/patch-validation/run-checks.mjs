import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
const cwd='/workspace/release-recovery-audit/90-System/workbench';
const sha=execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
const hash=(bytes)=>createHash('sha256').update(bytes).digest('hex');
const files=['cloud/access/release-maintenance.ts','lib/access/release-maintenance.ts','tests/stage5-release-maintenance.mjs','package-lock.json'];
const hashes=()=>Object.fromEntries(files.map(p=>[p,hash(fs.readFileSync(cwd+'/'+p))]));
const before=hashes();
const checks=[
 ['race-and-stable-closed',['--test','--test-reporter=tap','--test-name-pattern=^SQLite: (backup registration|complete backup bytes and actual independent restore)','tests/stage5-release-maintenance.mjs']],
 ['types',['node_modules/typescript/bin/tsc','--noEmit','--incremental','false']],
 ['lint',['node_modules/eslint/bin/eslint.js','cloud/access/release-maintenance.ts','tests/stage5-release-maintenance.mjs']],
 ['format',['node_modules/prettier/bin/prettier.cjs','--check','cloud/access/release-maintenance.ts','tests/stage5-release-maintenance.mjs']]
];
const results=[];
for(const [name,args] of checks){
 const child=spawnSync(process.execPath,args,{cwd,encoding:'utf8',timeout:180000,maxBuffer:10*1024*1024});
 for(const stream of ['stdout','stderr'])fs.writeFileSync('/tmp/stage6-release-regression/'+name+'-'+stream+'.log',child[stream]??'');
 const result={name,argv:[process.execPath,...args],status:child.status,signal:child.signal,spawnError:child.error?String(child.error):null,stdoutSha256:hash(child.stdout??''),stderrSha256:hash(child.stderr??'')};
 results.push(result);process.stdout.write(JSON.stringify(result)+'\n');
}
const after=hashes();
const result={schemaVersion:'stage6-release-regression-v1',testedSourceRevision:sha,node:process.version,checks:results,beforeHashes:before,afterHashes:after,sourcesUnchanged:JSON.stringify(before)===JSON.stringify(after),cleanAfter:execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'})==='',productionReadOrWrite:false,realModelCalls:0,scope:'synthetic isolated SQLite and static validation only'};
fs.writeFileSync('/tmp/stage6-release-regression/result.json',JSON.stringify(result,null,2)+'\n');
process.exitCode=results.some(r=>r.status!==0||r.signal!==null||r.spawnError!==null)?1:0;
