import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readLocation,locationSearch,locationHref,locationDefaults,clampPage} from '../lib/workbench-state.mjs';

test('independent page paths preserve legacy query links and canonicalize practice modes',()=>{
 for(const [path,view,mode] of [['/tasks','tasks','mastery'],['/courses','courses','mastery'],['/history','history','mastery'],['/sync','sync','mastery'],['/practice/mastery','practice','mastery'],['/practice/drill','practice','drill']]){
  const state=readLocation('?view=today',path);assert.equal(state.view,view);assert.equal(state.mode,mode);assert.equal(locationHref(state),path);
 }
 assert.equal(locationHref(readLocation('?view=practice&mode=drill')),'/practice/drill');
 assert.equal(readLocation('?view=history').view,'history');
});
test('each list retains its own pagination while PDF links keep page independently',()=>{
 const state=readLocation('?course=CALC&ctab=materials&week=Week03&type=lecture&q=intro&fpage=2&page=7&tpage=3&hpage=4&file=synthetic%2Fintro.pdf','/courses');
 assert.equal(state.page,7);assert.equal(state.fpage,2);assert.equal(state.tpage,3);assert.equal(state.hpage,4);
 assert.deepEqual(readLocation(locationSearch(state)),state);
 const [path,query]=locationHref(state).split('?');assert.deepEqual(readLocation(query,path),state);
 assert.equal(clampPage(state.fpage,1),1);assert.equal(state.page,7);
});
test('task and history reading state survives a shareable link without retaining sensitive inputs',()=>{
 const query='?tcourse=ECON&tq=seminar&tshow=done&tview=calendar&month=2026-10&tpage=2&hcourse=CALC&hweek=Week03&hmode=mastery&hstatus=no-answer&hq=concept&hfrom=2026-10-01&hto=2026-10-10&htab=questions&trash=1&hpage=3&hsid=synthetic-round-123&hquestion=CALC-W03-RQ01&hfull=1&htpage=2&answer=PRIVATE&token=PRIVATE&password=PRIVATE';
 const state=readLocation(query,'/history'),link=locationHref(state);
 assert.equal(state.tshow,'done');assert.equal(state.month,'2026-10');assert.equal(state.hstatus,'no-answer');assert.equal(state.htab,'questions');assert.equal(state.trash,true);assert.equal(state.hpage,3);assert.equal(state.hsid,'synthetic-round-123');assert.equal(state.htpage,2);
 assert.ok(!/PRIVATE|answer=|token=|password=/.test(link));assert.deepEqual(readLocation(link.slice(link.indexOf('?')),'/history'),state);
});
test('untrusted URL values cannot activate an invalid mode, date, detail or page',()=>{
 const state=readLocation('?tshow=evil&tview=evil&ctab=evil&month=2026-13&hfrom=2026-02-30&hsid=%3Cscript%3E&hquestion=bad%2Fid&tdetail=secret&fpage=-1&tpage=Infinity&hpage=1.2&htpage=10001');
 for(const key of ['tshow','tview','ctab','month','hfrom','hsid','hquestion','tdetail','fpage','tpage','hpage','htpage'])assert.equal(state[key],locationDefaults[key]);
});
