import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const app='/workspace/unnc-year1/90-System/workbench';
const repo='/workspace/unnc-year1';
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=p=>fs.readFileSync(path.join(app,p));
const json=p=>JSON.parse(read(p));
const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
const verify=(root, rows)=>rows.map(({path:p,sha256})=>{
  if(typeof p!=='string'||p.includes('..')||!/^[-A-Za-z0-9_/.]+$/.test(p)||p.includes('.env'))throw Error('Non-review path');
  const actual=hash(fs.readFileSync(path.join(root,p)));
  if(actual!==sha256)throw Error('Evidence source drift: '+p);
  return{path:p,sha256,unchanged:true};
});
const pricing=json('docs/evidence/deepseek-cny-offline-bound/manifest.json');
const ai=json('harness/ai-acceptance/evidence/offline-result.json');
const aiProof=json('harness/ai-acceptance/evidence/verification.json');
const preflight=json('docs/evidence/stage5-release-preflight-20261013.json');
const output={schemaVersion:'unnc-stage6-reuse-review-v1',observedAt:new Date().toISOString(),sourceRevision:git('rev-parse','HEAD'),status:git('status','--porcelain'),runtimeTestsExecuted:false,productionObserved:false,liveModelDispatch:false,
pricing:{executionSha:pricing.executionSha,deliverySha:'6ff5d9ddc8312c4700accd470819a55a56c5e84b',historicalChecks:pricing.targetedTests,sourceChecks:verify(repo,Object.entries(pricing.sourceSha256).map(([path,sha256])=>({path,sha256}))),scope:'Original offline counted-token arithmetic and still-closed request gate only; not current live fee proof'},
ai:{executionSha:ai.runtimeCommit,deliverySha:'139b2ab6dc43d0f5acb80c40e416f92db397cf71',historicalChecks:aiProof.checks.offline,productionSourceChecks:verify(app,ai.productionSources),harnessSourceChecks:verify(path.join(app,'harness/ai-acceptance'),ai.harnessSources),logs:verify(path.join(app,'harness/ai-acceptance/evidence'),Object.entries(aiProof.logsSha256).map(([path,sha256])=>({path,sha256}))),scope:'Original 138 offline checks; source byte reuse, no 138 rerun, no new real-model acceptance; original proof has no complete installed dependency binary snapshot'},
preflight:{pinnedSource:preflight.sourceRevision,deliverySha:'a3b32505b1c523bdddcdddebca83d60f007ed733',sourceChecks:verify(repo,preflight.sources),releaseReady:preflight.releaseReady,productionExecution:preflight.productionExecution,scope:'Original pinned historical 40-file review, not a refreshed production observation or new release permit'}
};
if(output.status!=='')throw Error('Reuse review requires frozen clean source');
fs.writeFileSync('/tmp/stage6-final-reuse-review.json',JSON.stringify(output,null,2)+'\n');
process.stdout.write(JSON.stringify({sourceRevision:output.sourceRevision,clean:true,pricingFiles:output.pricing.sourceChecks.length,aiProductionFiles:output.ai.productionSourceChecks.length,aiHarnessFiles:output.ai.harnessSourceChecks.length,preflightFiles:output.preflight.sourceChecks.length,repeatedRuntimeTests:0,releaseReady:false},null,2)+'\n');
