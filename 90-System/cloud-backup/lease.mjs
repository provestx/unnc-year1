// 所有提供方共享同一D1租约。失去租约后停止写入；lease TTL须大于runner超时。
import {d1} from './cloud-api.mjs';
import {pathToFileURL} from 'node:url';
const TTL=45*60*1000;
export async function lease(action,owner,{query=d1,now=Date.now()}={}){
 if(!/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner||''))throw new Error('租约owner无效');
 if(!['acquire','assert','renew','release'].includes(action))throw new Error('租约操作无效');
 await query('CREATE TABLE IF NOT EXISTS study_writer_lease (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)');
 if(action==='acquire')await query('INSERT INTO study_writer_lease(id,owner,expires_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=? OR study_writer_lease.owner=excluded.owner',['study',owner,now+TTL,now]);
 if(action==='renew')await query('UPDATE study_writer_lease SET expires_at=? WHERE id=? AND owner=? AND expires_at>?',[now+TTL,'study',owner,now]);
 if(action==='release'){await query('DELETE FROM study_writer_lease WHERE id=? AND owner=?',['study',owner]);return {released:true};}
 const rows=await query('SELECT owner,expires_at FROM study_writer_lease WHERE id=?',['study']);
 const row=rows.results?.[0],held=row?.owner===owner&&row.expires_at>now;
 if(action!=='acquire'&&!held)throw new Error('租约已失效，停止写入并重新拉取核对');
 return {held,expiresAt:row?.expires_at||null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{const result=await lease(process.argv[2],process.argv[3]||process.env.UNNC_LEASE_OWNER);console.log(JSON.stringify(result));if(result.held===false)process.exitCode=75;}catch(e){console.error(e.message);process.exitCode=1;}}
