import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {migrateTaskSchema} from '../scripts/migrate-cloud.mjs';
function fixture(){const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE cloud_sessions(id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE cloud_reviews(id TEXT PRIMARY KEY,result TEXT);INSERT INTO cloud_sessions VALUES('synthetic','retained original');INSERT INTO cloud_reviews VALUES('synthetic','retained imported review');");const query=async(sql)=>/^SELECT|^PRAGMA/.test(sql)?{results:db.prepare(sql).all()}:(db.exec(sql),{results:[]});return {db,query};}
test('approved migration is additive and replay preserves sessions, reviews, queues and trash',async()=>{
 const {db,query}=fixture();let assertions=0;const assertLease=async()=>{assertions++;};try{
 const result=await migrateTaskSchema({query,assertLease});assert.equal(result.createdTables.length,6);assert.equal(result.createdIndexes.length,3);assert.equal(result.countsBefore.cloud_sessions,1);assert.equal(db.prepare('SELECT payload FROM cloud_sessions').get().payload,'retained original');
 db.exec("INSERT INTO practice_archives VALUES('synthetic','retained archive',NULL,'v1','op1');INSERT INTO task_operations(op_id,entity_id,kind,base,patch,request_hash,status,created_at,updated_at) VALUES('synthetic','page','update','{}','{}','hash','pending','time','time');");const second=await migrateTaskSchema({query,assertLease});assert.deepEqual(second.createdTables,[]);assert.deepEqual(second.createdIndexes,[]);assert.equal(second.countsAfter.practice_archives,1);assert.equal(second.countsAfter.task_operations,1);assert.equal(db.prepare('SELECT result FROM cloud_reviews').get().result,'retained imported review');assert.ok(assertions>=20);
 }finally{db.close();}
});
test('changed migration is rejected before any query; lease loss stops before DDL',async()=>{
 let calls=0;await assert.rejects(migrateTaskSchema({sql:'DROP TABLE cloud_sessions;',query:async()=>{calls++;},assertLease:async()=>{calls++;}}),/评审/);assert.equal(calls,0);
 const {db,query}=fixture();let assertions=0;try{await assert.rejects(migrateTaskSchema({query,assertLease:async()=>{if(++assertions>1)throw new Error('synthetic lease lost');}}),/lease lost/);assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='task_cache'").get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM cloud_sessions').get().n,1);}finally{db.close();}
});
test('publishing schema has no destructive statements and migration stays the reviewed file',()=>{const schema=fs.readFileSync(new URL('../cloud/schema.sql',import.meta.url),'utf8');assert.doesNotMatch(schema,/\b(?:DROP|DELETE|TRUNCATE|ALTER)\b/i);assert.match(fs.readFileSync(new URL('../scripts/publish-cloud.mjs',import.meta.url),'utf8'),/migrateBeforeDeploy\(\);\s*wrangler\('deploy'/);});
test('incompatible existing trash is preserved and stops deployment instead of modifying it',async()=>{const {db,query}=fixture();try{db.exec("CREATE TABLE practice_archives(session_id TEXT PRIMARY KEY);INSERT INTO practice_archives VALUES('retained');");await assert.rejects(migrateTaskSchema({query,assertLease:async()=>{}}),/不兼容/);assert.equal(db.prepare('SELECT session_id FROM practice_archives').get().session_id,'retained');}finally{db.close();}});
