const root = "/public/inscpvp";
const versionFormat = /^[vV]?[0-9][a-zA-Z0-9._+-]{0,31}$/;
const limit = 25 * 1024 * 1024;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; frame-ancestors 'none'; sandbox",
};
const reply = (message, status = 200) =>
  new Response(message, { status, headers });
async function ownerHash(request) {
  const secret = request.headers.get("X-Device") || "";
  if (!/^[a-f0-9-]{36}$/.test(secret)) return null;
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
async function handle(request, bucket, uploads, password) {
  const url = new URL(request.url),
    path = url.pathname;
  if (request.method === "GET" && [root, root + "/"].includes(path)) {
    const nonce = crypto.randomUUID();
    return new Response(page.replace("NONCE", nonce), {
      headers: {
        ...headers,
        "Content-Type": "text/html;charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'nonce-" +
          nonce +
          "'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    });
  }
  const id = path.slice(root.length + 1);
  if (
    ["GET", "DELETE"].includes(request.method) &&
    path === root + "/" + id &&
    /^[0-9]{4}$/.test(id)
  ) {
    const marker = "removed/" + id;
    if (request.method === "DELETE") {
      if (request.headers.get("Origin") !== url.origin)
        return reply("来源不允许", 403);
      const owner = await ownerHash(request);
      if (!owner || (await bucket.head(id))?.customMetadata.owner !== owner)
        return reply("仅上传者可删除", 403);
      await bucket.put(marker, "", { onlyIf: { etagDoesNotMatch: "*" } });
      return reply("已删除");
    }
    if (await bucket.head(marker)) return reply("文件不存在", 404);
    const file = await bucket.get(id);
    if (!file) return reply("文件不存在", 404);
    return new Response(file.body, {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Disposition":
          "attachment; filename*=UTF-8''" + file.customMetadata.name,
        "Content-Length": String(file.size),
      },
    });
  }
  const verify = path === root + "/verify" && request.method === "POST";
  if (!verify && path !== root + "/files") return reply("未找到", 404);
  if (request.method === "POST") {
    if (request.headers.get("Origin") !== url.origin)
      return reply("来源不允许", 403);
    if (
      !(
        await uploads.limit({
          key: request.headers.get("CF-Connecting-IP") || "unknown",
        })
      ).success
    )
      return reply("上传过于频繁，请稍后重试", 429);
    if (!password) return reply("上传暂不可用", 503);
    if (
      request.headers.get("X-Upload-Password") !== encodeURIComponent(password)
    )
      return reply("上传密码错误", 403);
    if (verify) return reply("通过");
    const size = Number(request.headers.get("Content-Length"));
    if (
      !request.body ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > limit
    )
      return reply("请选择非空且不超过 25 MB 的文件", 413);
    let name;
    try {
      name = decodeURIComponent(request.headers.get("X-Name") || "").normalize(
        "NFC",
      );
    } catch {
      return reply("文件名无效", 400);
    }
    if (
      !name.trim() ||
      name === "." ||
      name === ".." ||
      /[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) ||
      encodeURIComponent(name).length > 750
    )
      return reply("请缩短或更改文件名", 400);
    const key = request.headers.get("X-Slot") || "";
    const op = request.headers.get("X-Operation") || "";
    if (!/^\d{4}$/.test(key) || !/^[-a-f0-9]{36}$/.test(op))
      return reply("参数错误", 400);
    if (+key >= 400) return reply("共享空间已满", 507);
    // One immutable slot commits both bytes and metadata. A stale client must refresh.
    if (+key && !(await bucket.head(String(+key - 1).padStart(4, "0"))))
      return reply("请刷新后重试", 409);
    const owner = await ownerHash(request);
    if (!owner) return reply("请刷新页面后上传", 400);
    const label = (request.headers.get("X-Version") || "").trim();
    if (label && !versionFormat.test(label))
      return reply("版本号格式无效", 400);
    const metadata = {
      ...(label ? { label: label.replace(/^[vV]/, "") } : {}),
      owner,
      name: encodeURIComponent(name).replace(
        /['()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16),
      ),
      op,
    };
    if (metadata.name.length > 750) return reply("请缩短文件名", 400);
    const saved = await bucket.put(key, request.body, {
      onlyIf: { etagDoesNotMatch: "*" },
      customMetadata: metadata,
    });
    const prior = saved ? metadata : (await bucket.head(key))?.customMetadata;
    if (prior?.op !== op || prior.owner !== owner)
      return reply("有新上传，请检查最新版本后再上传", 409);
    return reply("上传成功");
  }
  if (request.method !== "GET") return reply("请求方法不允许", 405);
  const owner = await ownerHash(request);
  const removed = new Set();
  const versions = new Map(),
    files = [];
  let cursor;
  do {
    const batch = await bucket.list({ cursor, include: ["customMetadata"] });
    for (const item of batch.objects) {
      if (item.key.startsWith("removed/")) {
        removed.add(item.key.slice(8));
        continue;
      }
      const name = decodeURIComponent(item.customMetadata.name),
        version = (versions.get(name) || 0) + 1;
      versions.set(name, version);
      files.push({
        name,
        version,
        label: item.customMetadata.label || String(version),
        id: item.key,
        canDelete: !!owner && owner === item.customMetadata.owner,
        time: item.uploaded,
        size: item.size,
      });
    }
    cursor = batch.truncated ? batch.cursor : undefined;
  } while (cursor);
  return Response.json(
    files.reverse().filter((f) => !removed.has(f.id)),
    { headers: { ...headers, "X-Next-Slot": String(files.length) } },
  );
}
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env.FILES, env.UPLOADS, env.UPLOAD_PASSWORD);
    } catch {
      return reply("存储服务暂不可用，请刷新确认", 503);
    }
  },
};
const title = "《邪恶冥刻》pvp模组同步表";
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse at 50% 0,#30352b,transparent 68%),#101412;color:#f1e3c6;font:15px/1.6 system-ui,sans-serif}
main{max-width:810px;margin:auto;padding:clamp(36px,9vh,100px) 16px}
header{text-align:center;margin-bottom:36px}
svg{width:210px;color:#d9af69}
h1{font:600 clamp(20px,5.7vw,36px)/1.45 Georgia,serif;letter-spacing:.035em;margin:10px 0 4px}
i{font:italic 17px Georgia,serif;color:#ccba96}
section{background:#1b201d;border:1px solid #62553c;border-radius:14px;box-shadow:0 20px 60px #0004;overflow:hidden}
nav,article,aside{display:flex;align-items:center;justify-content:space-between;gap:12px}
nav{padding:17px 22px;border-bottom:1px solid #ffffff17;background:#ffffff04}
nav span{color:#dac8a4;letter-spacing:.08em}
button,a{display:inline-block;font:600 14px/1.5 system-ui;color:#ebc689;text-decoration:none;white-space:nowrap;cursor:pointer;border:1px solid #75613e;border-radius:7px;background:transparent;padding:9px 14px}
nav button{background:#e6bc78;color:#251e13;border-color:#f5d598}
button:disabled{opacity:.5}aside button{color:#e7a191;border-color:#704c42}
button:hover,a:hover{box-shadow:0 0 0 2px #f6d39355;filter:brightness(1.15)}
article{padding:21px 0}#list>div{margin:0 22px}#list>div+div,details article{border-top:1px solid #ffffff17}
b{overflow-wrap:anywhere;font-size:17px}em{font:600 12px system-ui;color:#f3ce8a;background:#493b25;padding:3px 8px;border-radius:5px;white-space:nowrap}
summary,small,p{color:#b4bbad;font-size:13px}summary{cursor:pointer;padding-bottom:15px}small{display:block;margin-top:7px;font-variant-numeric:tabular-nums}
p{text-align:center;padding:36px}output:not(:empty){display:block;text-align:center;padding:12px;color:#ecc690}
@media(max-width:540px){article{align-items:flex-start;flex-direction:column}aside{width:100%;justify-content:flex-end}aside>*{flex:1;text-align:center}nav{padding:14px}#list>div{margin:0 14px}}
dialog{width:min(390px,92vw);background:#1b201d;color:inherit;border:1px solid #75613e;border-radius:14px;padding:24px}
dialog::backdrop{background:#050805bb}
dialog b{display:block;margin-bottom:20px}
dialog input{display:block;width:100%;padding:11px;background:#101412;color:inherit;border:1px solid #75613e;border-radius:7px;font-size:16px;margin:6px 0 22px}
dialog input:focus{outline:1px solid #e6bc78}
dialog aside{justify-content:flex-end}
dialog button:last-child{background:#e6bc78;color:#251e13}
article>span{min-width:0;overflow-wrap:anywhere}em{white-space:normal;overflow-wrap:anywhere}
</style>
<main><header>
<svg viewBox="0 0 240 68" fill="none" stroke="currentColor" aria-hidden="true">
<path d="M0 40h68m104 0h68M29 40l6-5 6 5-6 5zM199 40l6-5 6 5-6 5z"/>
<g fill="#242921"><rect x="99" y="9" width="42" height="54" rx="4" transform="rotate(-22 120 86)"/><rect x="99" y="9" width="42" height="54" rx="4" transform="rotate(22 120 86)"/><rect x="98" y="3" width="44" height="59" rx="4"/></g>
<path d="M102 7h36v51h-36zM105 32q15-18 30 0-15 18-30 0zM120 12v8m-7-5 2 5m12-5-2 5m-5 24v9m-7-4 2-5m12 5-2-5"/>
<circle cx="120" cy="32" r="5" fill="currentColor"/></svg>
<h1>${title}</h1><i>Contributed by 迟暮</i></header>
<section><small>删除文件需使用上传时的浏览器和网址。旧站上传的文件请回到 <a href="https://unncstudy.online/public/inscpvp" rel="noreferrer" style="color:inherit">原文件页</a> 管理。</small><nav><span>文件</span><button disabled>＋ 上传文件</button><input type=file hidden></nav><output role=status></output><div id="list"><p>正在读取…</p></div></section></main>
<dialog aria-label="上传文件"><form method="dialog">
<b></b>
<label>版本号（选填）<input id="version" autocomplete="off" placeholder="留空自动编号" maxlength="33" autofocus></label>
<label>上传密码<input type="password" id="password" required autocomplete="off" maxlength="128"></label>
<output role="alert"></output>
<aside><button type="button" id="cancel">取消</button><button value="upload">确认上传</button></aside>
</form></dialog>
<script nonce="NONCE">
const endpoint='/public/inscpvp/',pick=document.querySelector('input'),button=document.querySelector('button'),list=document.querySelector('#list'),message=document.querySelector('output')
let device='',snapshot=''
try{
 const key='inscpvp-device'
 if(!localStorage.getItem(key))localStorage.setItem(key,crypto.randomUUID())
 device=localStorage.getItem(key)
}catch{}
const auth={'X-Device':device}
async function removeVersion(f){
 if(busy||!confirm('删除 '+f.name+' v'+f.label+'？'))return
 busy=button.disabled=true
 try{const r=await fetch(endpoint+f.id,{method:'DELETE',headers:auth})
 message.textContent=r.ok?'':await r.text()}catch{message.textContent='未确认删除结果，请检查列表'}
 finally{busy=false;await refresh()}
}
let count=-1,busy=false,loading=false,pending=false,slot
const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hour12:false})
function add(parent,tag,text=''){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el}
function render(files){
 list.replaceChildren()
 if(!files.length)add(list,'p','暂无文件')
 const groups=new Map()
 for(const f of files){
 let group=groups.get(f.name),latest=!group
 if(latest){group=add(list,'div');groups.set(f.name,group)}
 else if(group.children.length===1)add(add(group,'details'),'summary','历史版本')
 const row=add(latest?group:group.lastChild,'article'),info=add(row,'span')
 if(latest)add(info,'b',f.name+'  ')
 add(info,'em',(latest?'最新 ':'')+'v'+f.label)
 add(info,'small',date.format(new Date(f.time))+' · '+(f.size>=1048576?(f.size/1048576).toFixed(2)+' MB':Math.ceil(f.size/1024)+' KB'))
 const actions=add(row,'aside'),link=add(actions,'a','下载 ↓');link.href=endpoint+f.id;link.download=f.name
 if(f.canDelete)add(actions,'button','删除').onclick=()=>removeVersion(f)
 }
}
async function refresh(){
 if(loading){pending=true;return}
 loading=true
 try{const r=await fetch(endpoint+'files',{headers:auth});if(!r.ok)throw Error()
 const files=await r.json()
 count=Number(r.headers.get('X-Next-Slot'))
 const state=JSON.stringify(files)
 if(state!==snapshot){render(files);snapshot=state}
 if(message.textContent==='同步失败')message.textContent=''
 if(!device)message.textContent='请允许浏览器本地存储后上传'
 if(count>=400)message.textContent='共享空间已满'
 button.disabled=busy||count>=400||!device
 }catch{message.textContent='同步失败';button.disabled=true}finally{loading=false;if(pending){pending=false;await refresh()}}}
const modal=document.querySelector('dialog'),version=document.querySelector('#version')
document.querySelector('#cancel').onclick=()=>modal.close('cancel')
version.oninput=()=>version.setCustomValidity('')
const password=document.querySelector('#password'),feedback=modal.querySelector('output'),submit=modal.querySelector('[value=upload]')
let checking=false
modal.querySelector('form').onsubmit=async e=>{
 e.preventDefault()
 if(checking)return
 const label=version.value.trim()
 if(label&&!${versionFormat}.test(label)){
   e.preventDefault()
   version.setCustomValidity('请输入版本号，例如 1.2.0 或 v2.0-beta')
   return version.reportValidity()
 }
 checking=submit.disabled=true
 password.readOnly=version.readOnly=true
 feedback.textContent=''
 try{
  const r=await fetch(endpoint+'verify',{method:'POST',headers:{'X-Upload-Password':encodeURIComponent(password.value)},redirect:'error'})
  if(!modal.open)return
  if(r.ok)modal.close('upload')
  else{feedback.textContent=await r.text();password.select()}
 }catch{feedback.textContent='验证失败，请重试'}
 finally{checking=submit.disabled=password.readOnly=version.readOnly=false}

}
button.onclick=()=>{if(checking)return;slot=String(count).padStart(4,'0');pick.click()}
pick.onchange=async()=>{
 const file=pick.files[0];if(!file)return
 pick.value=''
 if(!file.size||file.size>26214400){message.textContent='请选择非空且不超过 25 MB 的文件';return}
 feedback.textContent=password.value=version.value=''
 version.setCustomValidity('')
 modal.querySelector('b').textContent=file.name
 modal.returnValue=''
 await new Promise(resolve=>{
  modal.addEventListener('close',resolve,{once:true})
  modal.showModal()
 })
 const credential=encodeURIComponent(password.value)
 password.value=''
 if(modal.returnValue!=='upload')return
 busy=button.disabled=true;message.textContent='正在上传…'
 const options={method:'POST',body:file,redirect:'error',headers:{...auth,'X-Upload-Password':credential,'X-Version':version.value.trim(),'X-Name':encodeURIComponent(file.name),'X-Slot':slot,'X-Operation':crypto.randomUUID()}}
 try{const send=()=>fetch(endpoint+'files',options);let r=await send().catch(send);if(r.status===503)r=await send()
 message.textContent=r.ok?'':await r.text()}catch{message.textContent='未确认上传结果，请检查列表'}
 finally{busy=false;await refresh()}
}
refresh();setInterval(()=>{if(!document.hidden&&!busy)refresh()},15000)
document.onvisibilitychange=()=>{if(!document.hidden&&!busy)refresh()}
</script></html>`;
