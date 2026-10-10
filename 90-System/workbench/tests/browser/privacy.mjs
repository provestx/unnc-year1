import assert from 'node:assert/strict';
import {testWorker} from './fixture.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const worker=await testWorker(),browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox']});
const errors=[];
// Exercise the signed browser session with the same transport as the website.
// A separate APIRequestContext stalled after the three denied POSTs on CI;
// every response below still has to arrive and satisfy its privacy assertion.
async function browserRequest(page,path,method='GET',body){
 return page.evaluate(async({path,method,body})=>{
  const response=await fetch(path,{method,credentials:'same-origin',signal:AbortSignal.timeout(15000),...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  return {status:response.status,text:await response.text()};
 },{path,method,body});
}
try{
 const ctx=await browser.newContext({viewport:{width:375,height:812}}),page=await ctx.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(worker.url);await page.getByLabel('用户名').fill('preview');await page.getByLabel('密码').fill('synthetic-preview-only');await page.getByRole('button',{name:'进入工作台'}).click();await page.waitForSelector('.page-heading');
 const response=await browserRequest(page,'/api/local/data'),data=JSON.parse(response.text);
 assert.equal(response.status,200);assert.equal(data.sessions.length,0);assert.equal(JSON.stringify(data).includes('ADMIN_PRIVATE_REVISION_MARKER'),false);
 assert.equal('fileAssets' in data,false);assert.equal('previewAssets' in data,false);
 const original='/__private/files/revision.md';assert.ok([403,404].includes((await browserRequest(page,original)).status));
 const url='/api/local/file?path='+encodeURIComponent(worker.files[1].path);
 const download=await browserRequest(page,url),body=download.text;assert.equal(download.status,200);assert.ok(body.includes('Synthetic revision'));assert.equal(body.includes('ADMIN_PRIVATE_REVISION_MARKER'),false);
 await page.goto(worker.url+'/courses?course=CALC&file='+encodeURIComponent(worker.files[1].path));await page.getByText('Synthetic revision',{exact:true}).waitFor();assert.equal((await page.locator('body').innerText()).includes('ADMIN_PRIVATE_REVISION_MARKER'),false);
 for(const path of ['/api/local/tasks/pull','/api/local/tasks/sync','/api/local/history/archive'])assert.equal((await browserRequest(page,path,'POST',{id:'synthetic-only'})).status,403);
 assert.equal((await browserRequest(page,'/api/local/history/session?id=synthetic-only')).status,403);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);await ctx.close();
 console.log(JSON.stringify({passed:4,isolated:true,pageErrors:errors.length,checks:['role-safe data','private direct asset denied','approved knowledge download and reader','writes and private detail denied']}));
}finally{await browser.close();await worker.close();}
