import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
const app='/workspace/unnc-year1/90-System/workbench';
const [lane, expected]=process.argv.slice(2);
const commands={
  root_unit:['--test','--test-reporter=tap','--test-concurrency=1','tests/stage7-calendar-timezone.mjs','tests/stage7-learning-capacity.mjs','tests/leave-prompt.mjs','tests/regression-selectors.mjs'],
  draft_leave:['--test','--test-reporter=tap','--test-concurrency=1','tests/browser/stage7-draft-leave.mjs'],
  p1:['--test','--test-reporter=tap','--test-concurrency=1','tests/staged-build-provenance.mjs','tests/remote-code-release.mjs','tests/production-release-state.mjs','tests/regression-selectors.mjs','tests/preflight/stage5-release-preflight-readonly.mjs'],
  backup:['--test','--test-reporter=tap','--test-concurrency=1','--test-name-pattern=^(SQLite: backup registration|SQLite: complete backup bytes)','tests/stage5-release-maintenance.mjs'],
  backup_d1:['--test','--test-reporter=tap','--test-concurrency=1','--test-name-pattern=^D1: full real backup proof','tests/stage5-release-joint.mjs'],
  metadata:['--test','--test-reporter=tap','--test-concurrency=1','tests/stage6-production-metadata.mjs','tests/preflight/stage6-production-package.mjs'],
  browser:['--test','--test-reporter=tap','--test-concurrency=1','tests/browser/stage6-maintenance.mjs'],
  focus_scope:['--test','--test-reporter=tap','--test-concurrency=1','tests/browser/stage6-focus-scope.mjs'],
  focus_repair:['--test','--test-reporter=tap','--test-concurrency=1','--test-name-pattern=^v2 confirmation','tests/browser/stage6-focus-scope.mjs'],
  build:['scripts/run-framework.mjs','build'],
  types:['node_modules/typescript/bin/tsc','--noEmit','--incremental','false'],
  focus:['tests/browser/frontend-focus-usability.mjs'],
  lint:['node_modules/eslint/bin/eslint.js','app/page.tsx','hooks/use-stage2-access.ts','cloud/release/production-metadata.ts','tests/stage6-production-metadata.mjs','tests/fixtures/stage6-production-metadata.mjs','scripts/stage6-production-package.mjs','tests/preflight/stage6-production-package.mjs','tests/browser/stage6-focus-scope.mjs'],
  format:['node_modules/prettier/bin/prettier.cjs','--check','app/page.tsx','hooks/use-stage2-access.ts','cloud/release/production-metadata.ts','tests/stage6-production-metadata.mjs','tests/fixtures/stage6-production-metadata.mjs','scripts/stage6-production-package.mjs','tests/preflight/stage6-production-package.mjs','tests/browser/stage6-focus-scope.mjs'],
  lint_repair:['node_modules/eslint/bin/eslint.js','app/page.tsx','tests/browser/stage6-focus-scope.mjs'],
  format_repair:['node_modules/prettier/bin/prettier.cjs','--check','app/page.tsx','tests/browser/stage6-focus-scope.mjs'],
};
if (!commands[lane] || !/^[a-f0-9]{40}$/.test(expected || '')) throw new Error('Exact lane and clean source required');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const git=(...args)=>execFileSync('git',args,{cwd:app,encoding:'utf8'}).trim();
const require=createRequire(path.join(app,'package.json'));
function snapshot(){
  const paths=git('ls-files','app','components','cloud','lib','hooks','scripts','tests','build','package.json','package-lock.json','tsconfig.json','vite.config.ts','wrangler.jsonc','docs/templates/stage6-production-config.review.json').split('\n').filter(Boolean);
  const sources=Object.fromEntries(paths.map(p=>[p,sha(fs.readFileSync(path.join(app,p)))]));
  const deps=Object.fromEntries(['miniflare','workerd','wrangler','esbuild','zod','pdfjs-dist','playwright','typescript','prettier','eslint','react','vite','vinext'].map(name=>{const manifestPath=path.join(app,'node_modules',name,'package.json');const bytes=fs.readFileSync(manifestPath);return[name,{manifestPath,version:JSON.parse(bytes).version,manifestSha256:sha(bytes)}];}));
  const scoped=createRequire(require.resolve('wrangler/package.json'));
  const esbuildManifest=scoped.resolve('esbuild/package.json');
  const esbuildModule=scoped.resolve('esbuild');
  const esbuildNative=scoped.resolve('@esbuild/linux-x64/bin/esbuild');
  const nativeWorkerd=require.resolve('@cloudflare/workerd-linux-64/bin/workerd');
  return {
    head:git('rev-parse','HEAD'),status:git('status','--porcelain'),time:new Date().toISOString(),
    node:process.version,npm:execFileSync('npm',['--version'],{cwd:app,encoding:'utf8'}).trim(),
    sources,sourceSha256:sha(JSON.stringify(sources)),deps,
    scopedEsbuild:{manifestPath:esbuildManifest,version:JSON.parse(fs.readFileSync(esbuildManifest)).version,manifestSha256:sha(fs.readFileSync(esbuildManifest)),modulePath:esbuildModule,moduleSha256:sha(fs.readFileSync(esbuildModule)),binaryPath:esbuildNative,binarySha256:sha(fs.readFileSync(esbuildNative)),binaryVersion:execFileSync(esbuildNative,['--version'],{encoding:'utf8'}).trim()},
    workerd:{path:nativeWorkerd,sha256:sha(fs.readFileSync(nativeWorkerd)),version:execFileSync(nativeWorkerd,['--version'],{encoding:'utf8'}).trim()},
    chromium:fs.existsSync('/usr/bin/chromium')?{path:'/usr/bin/chromium',sha256:sha(fs.readFileSync('/usr/bin/chromium')),version:execFileSync('/usr/bin/chromium',['--version'],{encoding:'utf8'}).trim()}:null,
    lockSha256:sha(fs.readFileSync(path.join(app,'package-lock.json'))),installedLockSha256:sha(fs.readFileSync(path.join(app,'node_modules/.package-lock.json'))),
  };
}
const prefix='/tmp/stage7-root-final-'+lane;
if(lane==='lint') commands[lane]=['node_modules/eslint/bin/eslint.js',...git('diff','--relative','--name-only','b599459','HEAD','scripts','tests','cloud').split('\n').filter(p=>/\.(mjs|ts)$/.test(p))];
if(lane==='format') commands[lane]=['node_modules/prettier/bin/prettier.cjs','--check','{app,build,cloud,components,db,hooks,lib,scripts,tests}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,css}','*.{js,mjs,cjs,ts,json}'];
const before=snapshot();
fs.writeFileSync(prefix+'-before.json',JSON.stringify(before,null,2)+'\n');
if(before.head!==expected || before.status!=='') throw new Error('Source is not the exact clean checkpoint');
const startedAt=new Date().toISOString();
const child=spawnSync(process.execPath,commands[lane],{cwd:app,encoding:null,timeout:lane==='focus'?240000:300000,maxBuffer:64*1024*1024,env:{...process.env,STAGE6_EXPECTED_SOURCE_SHA:expected,STAGE7_EXPECTED_SOURCE_SHA:expected,FRONTEND_EVIDENCE_DIR:'/tmp/stage6-focus-artifacts',FRONTEND_RUN_LABEL:'integrated',...(lane==='build'?{CLOUDFLARE_DEPLOY:'1',STUDY_ROOT:'/tmp/unnc-stage6-empty-study'}:{})}});
const log=Buffer.concat([child.stdout||Buffer.alloc(0),child.stderr||Buffer.alloc(0)]);
fs.writeFileSync(prefix+'.log',log);
const direct={pid:child.pid,status:child.status,signal:child.signal,spawnError:child.error?{code:child.error.code||null,message:child.error.message}:null};
const after=snapshot();
fs.writeFileSync(prefix+'-after.json',JSON.stringify(after,null,2)+'\n');
const changedSources=[...new Set([...Object.keys(before.sources),...Object.keys(after.sources)])].filter(p=>before.sources[p]!==after.sources[p]);
const dependenciesStable=['deps','scopedEsbuild','workerd','chromium','node','npm','lockSha256','installedLockSha256'].every(p=>JSON.stringify(before[p])===JSON.stringify(after[p]));
const raw=log.toString('utf8');
const metric=name=>{const matches=[...raw.matchAll(new RegExp('^# '+name+' (\\d+)\\r?$','gm'))];return matches.length?Number(matches.at(-1)[1]):null;};
const result={checkpoint:expected,startedAt,finishedAt:new Date().toISOString(),command:[process.execPath,...commands[lane]],child:direct,tests:metric('tests'),pass:metric('pass'),fail:metric('fail'),skipped:metric('skipped'),cancelled:metric('cancelled'),headBefore:before.head,headAfter:after.head,cleanBefore:before.status==='',cleanAfter:after.status==='',changedSources,dependenciesStable,log:{path:prefix+'.log',sha256:sha(log),capture:'raw stdout then raw stderr; stream order not interleaved'},before:{path:prefix+'-before.json',sha256:sha(fs.readFileSync(prefix+'-before.json'))},after:{path:prefix+'-after.json',sha256:sha(fs.readFileSync(prefix+'-after.json'))},productionConnected:false,realModelCalls:0};
fs.writeFileSync(prefix+'-result.json',JSON.stringify(result,null,2)+'\n');
process.stdout.write(JSON.stringify(result,null,2)+'\n');
process.exitCode=child.status===0 && !child.signal && !child.error && before.head===after.head && after.status==='' && changedSources.length===0 && dependenciesStable?0:1;
