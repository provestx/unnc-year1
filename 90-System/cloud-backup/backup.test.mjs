import test from 'node:test';
import {generateKeyPairSync,verify} from 'node:crypto';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {lease} from './lease.mjs';
import {notion,calendar,TIMETABLE} from './cloud-api.mjs';
const id='12345678-1234-1234-1234-123456789abc';
function database(){const db=new DatabaseSync(':memory:');return async(sql,params=[])=>{const statement=db.prepare(sql);if(/^SELECT/i.test(sql))return {results:statement.all(...params)};const result=statement.run(...params);return {meta:{changes:result.changes},results:[]};};}
test('两提供方竞争同一租约，只允许一个写入；他人不能释放',async()=>{
 const query=database(),opts={query,now:1000};
 const [a,b]=await Promise.all([lease('acquire','claude',opts),lease('acquire','codex',opts)]);
 assert.equal([a,b].filter(x=>x.held).length,1);
 await lease('release','codex',opts);assert.equal((await lease('assert','claude',opts)).held,true);
 await lease('release','claude',opts);assert.equal((await lease('acquire','codex',opts)).held,true);
});
test('过期接管后旧owner不能续租／断言，且不能释放新租约',async()=>{
 const query=database();await lease('acquire','old',{query,now:1});
 await lease('acquire','new',{query,now:3000000});
 await assert.rejects(lease('renew','old',{query,now:3000001}),/失效/);
 await lease('release','old',{query,now:3000002});assert.equal((await lease('assert','new',{query,now:3000003})).held,true);
});
test('续租延长有效期；owner注入被拒绝',async()=>{
 const query=database();const first=await lease('acquire','worker',{query,now:1});
 const next=await lease('renew','worker',{query,now:10001});assert.ok(next.expiresAt>first.expiresAt);
 await assert.rejects(lease('acquire',"' OR 1=1",{query,now:1}),/owner/);
});
test('Notion禁止结构变更／删除／任意URL，错误不回显令牌或响应正文',async()=>{
 const env={NOTION_API_TOKEN:'secret-test-value'},fetcher=async()=>new Response('secret-test-value',{status:403});
 for(const [method,route,body] of [['PATCH','/data_sources/'+id,{}],['DELETE','/pages/'+id,{}],['PATCH','/pages/'+id,{archived:true}],['GET','https://evil.invalid',null]])await assert.rejects(notion(method,route,body,{env,fetcher}));
 await assert.rejects(notion('GET','/pages/'+id,null,{env,fetcher}),e=>!e.message.includes('secret-test-value')&&e.message.includes('403'));
});
test('Notion正确传递查询体和固定版本，不跟随重定向',async()=>{
 let request;const result=await notion('POST','/data_sources/'+id+'/query',{page_size:100},{env:{NOTION_API_TOKEN:'test'},fetcher:async(url,options)=>{request={url,options};return Response.json({results:[],has_more:false});}});
 assert.equal(result.has_more,false);assert.equal(request.options.headers['Notion-Version'],'2026-03-11');assert.equal(request.options.redirect,'error');assert.equal(JSON.parse(request.options.body).page_size,100);
});
test('Calendar禁止改课表、陌生日历、发通知和不带来源的新事件',async()=>{
 const options={env:{GOOGLE_CALENDAR_ID:'owner@example.test'},fetcher:()=>{throw new Error('不应发起网络');}};
 for(const [method,route,body] of [['POST','/calendars/'+encodeURIComponent(TIMETABLE)+'/events',{}],['GET','/calendars/stranger/events',null],['POST','/calendars/owner%40example.test/events?sendUpdates=all',{}],['POST','/calendars/owner%40example.test/events',{summary:'普通事件'}]])await assert.rejects(calendar(method,route,body,options));
});

test('Calendar以签名服务账号令牌读取课表，并只更新有学习来源的事件',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const env={GOOGLE_CALENDAR_ID:'owner@example.test',GOOGLE_SERVICE_ACCOUNT_JSON:JSON.stringify({client_email:'study@example.test',private_key:privateKey.export({type:'pkcs8',format:'pem'})})};
 const calls=[];
 const fetcher=async(url,options)=>{
  calls.push({url,options});
  if(url==='https://oauth2.googleapis.com/token'){
   const assertion=options.body.get('assertion'),parts=assertion.split('.');
   assert.equal(verify('RSA-SHA256',Buffer.from(parts.slice(0,2).join('.')),publicKey,Buffer.from(parts[2],'base64url')),true);
   const claims=JSON.parse(Buffer.from(parts[1],'base64url'));
   assert.equal(claims.scope,'https://www.googleapis.com/auth/calendar.events');
   return Response.json({access_token:'fixture-token'});
  }
  assert.equal(options.headers.Authorization,'Bearer fixture-token');
  return Response.json({id:'event1',description:'T-098 https://app.notion.com/p/example'});
 };
 await calendar('GET','/calendars/'+encodeURIComponent(TIMETABLE)+'/events?maxResults=1',undefined,{env,fetcher});
 await calendar('PATCH','/calendars/owner%40example.test/events/event1',{summary:'✅【DDL】OCSA复习',reminders:{useDefault:false,overrides:[]}},{env,fetcher});
 assert.equal(calls.filter(c=>c.options.method==='PATCH').length,1);
 assert.equal(calls.filter(c=>c.options.method==='GET').length,2);
});
