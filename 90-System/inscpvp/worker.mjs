const root = "/public/inscpvp";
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
async function handle(request, bucket, uploads) {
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
    request.method === "GET" &&
    path === root + "/" + id &&
    /^[0-9]{4}$/.test(id)
  ) {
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
  if (path !== root + "/files") return reply("未找到", 404);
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
    const metadata = {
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
    if (!saved && (await bucket.head(key))?.customMetadata.op !== op)
      return reply("有新上传，请检查最新版本后再上传", 409);
    return reply("上传成功");
  }
  if (request.method !== "GET") return reply("请求方法不允许", 405);
  const versions = new Map(),
    files = [];
  let cursor;
  do {
    const batch = await bucket.list({ cursor, include: ["customMetadata"] });
    for (const item of batch.objects) {
      const name = decodeURIComponent(item.customMetadata.name),
        version = (versions.get(name) || 0) + 1;
      versions.set(name, version);
      files.push({
        name,
        version,
        id: item.key,
        time: item.uploaded,
        size: item.size,
      });
    }
    cursor = batch.truncated ? batch.cursor : undefined;
  } while (cursor);
  return Response.json(files.reverse(), { headers });
}
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env.FILES, env.UPLOADS);
    } catch {
      return reply("存储服务暂不可用，请刷新确认", 503);
    }
  },
};
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>INSCPVP · 共享文件</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f8f7;color:#163632;font:15px/1.6 system-ui,sans-serif}main{max-width:820px;margin:8vh auto;padding:20px}
header,article{display:flex;align-items:center;justify-content:space-between;gap:14px}
small,p,summary{font-size:13px;color:#536963}strong{color:#087561;letter-spacing:2px;font-size:13px}h1{margin:4px 0;font-size:30px}
button,a{font:inherit;font-weight:600;color:#087561;text-decoration:none;white-space:nowrap;cursor:pointer}button{background:#086653;color:white;border:0;border-radius:10px;padding:12px 18px}button:disabled{opacity:.5}a:hover{text-decoration:underline}
section{background:white;border:1px solid #dce6e1;border-radius:16px;padding:0 20px;margin-top:20px}div+div{border-top:1px solid #e4ebe8}article{padding:18px 0}b{overflow-wrap:anywhere}em{font:600 12px system-ui;color:#086653;background:#dcf6eb;padding:3px 8px;border-radius:6px;white-space:nowrap}summary{cursor:pointer;padding-bottom:14px}details article{border-top:1px dashed #dde7e3}output{color:#875418}small{display:block;margin-top:6px;font-variant-numeric:tabular-nums}
</style>
<main><header><div><strong>INSCPVP</strong><h1>共享文件</h1></div><button disabled>＋ 上传文件</button><input type=file hidden></header>
<p>持链接者均可上传和下载，请勿上传隐私资料。单个文件 ≤ 25 MB。<br>同名上传保留旧版，最新版本按上传顺序确定。下载前请确认来源。</p>
<output role=status></output><section><p>正在读取…</p></section><small id=sync></small></main>
<script nonce="NONCE">
const endpoint='/public/inscpvp/',pick=document.querySelector('input'),button=document.querySelector('button'),list=document.querySelector('section'),message=document.querySelector('output'),sync=document.querySelector('#sync')
let count=-1,busy=false,loading=false,pending=false,slot
const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium',hour12:false})
function add(parent,tag,text=''){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el}
function render(files){
 list.replaceChildren()
 if(!files.length)add(list,'p','还没有文件，上传第一份文件开始同步。')
 const groups=new Map()
 for(const f of files){
 let group=groups.get(f.name),latest=!group
 if(latest){group=add(list,'div');groups.set(f.name,group)}
 else if(group.children.length===1)add(add(group,'details'),'summary','历史版本 · '+f.version)
 const row=add(latest?group:group.lastChild,'article'),info=add(row,'span')
 if(latest)add(info,'b',f.name+'  ')
 add(info,'em',(latest?'最新 ':'')+'v'+f.version)
 add(info,'small',date.format(new Date(f.time))+' · '+(f.size>=1048576?(f.size/1048576).toFixed(2)+' MB':Math.ceil(f.size/1024)+' KB'))
 const link=add(row,'a','下载 ↓');link.href=endpoint+f.id;link.download=f.name
 }
}
async function refresh(){
 if(loading){pending=true;return}
 loading=true
 try{const r=await fetch(endpoint+'files');if(!r.ok)throw Error()
 const files=await r.json()
 if(files.length!==count){render(files);count=files.length}
 sync.textContent='北京时间 · 每 15 秒刷新 · 已用 '+count+' / 400 个版本'
 button.disabled=busy||count>=400
 }catch{sync.textContent='同步失败，稍后自动重试';button.disabled=true}finally{loading=false;if(pending){pending=false;await refresh()}}}
button.onclick=()=>{slot=String(count).padStart(4,'0');pick.click()}
pick.onchange=async()=>{
 const file=pick.files[0];if(!file)return
 pick.value=''
 if(!file.size||file.size>26214400){message.textContent='请选择非空且不超过 25 MB 的文件';return}
 busy=button.disabled=true;message.textContent='正在上传…'
 const options={method:'POST',body:file,headers:{'X-Name':encodeURIComponent(file.name),'X-Slot':slot,'X-Operation':crypto.randomUUID()}}
 try{const send=()=>fetch(endpoint+'files',options);let r=await send().catch(send);if(r.status===503)r=await send()
 message.textContent=await r.text()}catch{message.textContent='未确认上传结果，请检查列表'}
 finally{busy=false;await refresh()}
}
refresh();setInterval(()=>{if(!document.hidden&&!busy)refresh()},15000)
document.onvisibilitychange=()=>{if(!document.hidden&&!busy)refresh()}
</script></html>`;
