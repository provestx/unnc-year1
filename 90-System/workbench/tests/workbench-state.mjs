import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readLocation,locationSearch,studyFileType,filterStudyFiles,clampPage,convergeSync,syncState,deadlineFocus,SYNC_TIMEOUT_MS} from '../lib/workbench-state.mjs';

test('URL round-trip restores only whitelisted navigation state',()=>{
 const state=readLocation('?view=courses&mode=drill&course=CALC&week=Week03&type=lecture&q=intro&file=synthetic%2FWeek03%2Fa.pdf&page=5&pcourse=ECON');
 assert.deepEqual(readLocation(locationSearch(state)),state);
 const clean=locationSearch(readLocation('?view=invalid&course=admin&week=Week99&file=..%2Fsecret&answer=private&password=private&token=private&owner=admin&page=-3'));
 assert.ok(!/answer|password|token|owner|secret|admin/.test(clean));assert.equal(readLocation(clean).view,'today');assert.equal(readLocation(clean).page,1);
});
test('filename types use existing naming conventions and filters compose',()=>{
 const files=['week03-lecture-01-intro.pdf','revision.md','week03-transcript-01-class.md','coursework-brief-essay.pdf','formula-sheet-main.pdf','mystery.pdf'].map((name,i)=>({name,path:String(i),week:i===1?'Week04':'Week03'}));
 assert.deepEqual(files.map(f=>studyFileType(f.name)),['lecture','revision','transcript','coursework-brief','formula-sheet','other']);
 assert.equal(filterStudyFiles(files,{week:'Week03',type:'lecture',q:'INTRO lecture'}).length,1);
 assert.equal(filterStudyFiles(files,{week:'Week04',type:'lecture',q:''}).length,0);
 assert.equal(filterStudyFiles(files,{q:'  '}).length,6);
});
test('PDF page clamping accepts links and rejects invalid/out-of-range page values',()=>{
 assert.equal(clampPage(100,3),3);assert.equal(clampPage(-1,3),1);assert.equal(clampPage(NaN,3),1);assert.equal(clampPage(2.3,4),1);assert.equal(clampPage(2,4),2);
});
test('server completion/newer runs converge and stale reads do not erase a fresh trigger',()=>{
 const run={firedAt:'2026-10-10T01:00:00Z',url:null,finishedAt:null},done={...run,finishedAt:'2026-10-10T01:05:00Z'},older={...run,firedAt:'2026-10-09T01:00:00Z'},newer={...run,firedAt:'2026-10-10T02:00:00Z'};
 assert.equal(convergeSync(done,run),done);assert.equal(convergeSync(older,run),run);assert.equal(convergeSync(newer,run),newer);assert.equal(convergeSync(null,run),run);
 const start=Date.parse(run.firedAt);assert.equal(syncState(run,start+100),'running');assert.equal(syncState(run,start+SYNC_TIMEOUT_MS),'timeout');assert.equal(syncState(done,start+SYNC_TIMEOUT_MS),'done');assert.equal(syncState({firedAt:'invalid'}),'idle');
});
test('day 3–7 tasks produce the nearest deadline; optional/checked/completed do not',()=>{
 const now=Date.parse('2026-10-10T00:00:00+08:00'),tasks=[{title:'day 6',due:'2026-10-15 12:00'},{title:'day 3',due:'2026-10-12 12:00'},{title:'optional',due:'2026-10-10',optional:true},{title:'checked',due:'2026-10-10',webChecked:true},{title:'done',due:'2026-10-10',completed:true}];
 const result=deadlineFocus(tasks,'2026-10-16',now);assert.equal(result.nearest.title,'day 3');assert.equal(result.within48h,false);assert.equal(result.week.length,2);assert.equal(result.overdue,undefined);
 const overdue=deadlineFocus([{title:'late',due:'2026-10-09 12:00'},...tasks],'2026-10-16',now);assert.equal(overdue.overdue.title,'late');
 assert.equal(deadlineFocus([{due:'2026-10-17'}],'2026-10-16',now).week.length,0);
});
