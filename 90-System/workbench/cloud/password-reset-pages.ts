import { PROTECTED_RESET_USERNAMES } from "./password-reset.mjs";
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });

const scriptString = (value: string) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const styles = `
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f1f5f2;color:#203b35;font:16px system-ui}
main{width:min(440px,calc(100% - 32px));margin:24px auto;background:#fff;padding:clamp(24px,6vw,40px);border:1px solid #dce6df;border-radius:22px;box-shadow:0 16px 55px #284c3510}
main.wide{width:min(600px,calc(100% - 32px))}small{font-size:11px;letter-spacing:2px;color:#74857d}
h1{font-size:28px;line-height:1.3;margin:20px 0 12px}h2{font-size:18px;line-height:1.5;margin-top:0}
p{line-height:1.7;color:#63776e;font-size:14px}.notice{padding:12px 14px;background:#f2f7f4;border-radius:10px;font-size:13px}
fieldset{padding:0;margin:0;border:0;min-width:0}label{display:block;margin:22px 0 8px;font-size:14px}
input,select,button{width:100%;padding:13px 12px;border-radius:9px;font:inherit}input,select{border:1px solid #cbd8ce;background:#fff;color:#203b35;min-height:48px}
input:focus,select:focus,button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid #477e65;outline-offset:3px}
button,.primary-link{margin-top:24px;border:0;background:#203b35;color:#fff;cursor:pointer;min-height:48px}
button:disabled{cursor:default;opacity:.6}input:disabled,select:disabled{background:#f4f7f5}a{color:#315f49}footer{margin-top:22px;text-align:center;font-size:14px}
.hint{font-size:12px;margin:8px 0 0}.status{min-height:1.7em;margin:16px 0 0;overflow-wrap:anywhere}.status.error{color:#9d332e}
.check{display:flex;align-items:flex-start;gap:10px;line-height:1.6}.check input{width:20px;height:20px;min-height:0;flex:none;margin:2px 0 0;accent-color:#315f49}
.target{padding:14px;background:#f2f7f4;border-radius:10px;margin-top:16px}dl{margin:0;font-size:13px;line-height:1.7}dt{color:#63776e;margin-top:8px}dt:first-child{margin-top:0}dd{margin:0;overflow-wrap:anywhere}
.account-name{font-size:20px;font-weight:600}.identifier{margin-top:14px;border-top:1px solid #dce6df}.identifier summary{padding:12px 0;min-height:44px;font-size:13px;cursor:pointer}.identifier p{margin:0;font-size:12px;color:#63776e;overflow-wrap:anywhere}
.result{border-top:1px solid #dce6df;margin-top:24px;padding-top:24px}.result input{font-size:13px}.result button{margin-top:12px}
.primary-link{display:block;padding:14px;text-align:center;text-decoration:none;border-radius:9px}
`;

function page(
  title: string,
  content: string,
  script = "",
  nonce = "",
  wide = false,
) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)} · SaliStudy</title>${script ? `<script nonce="${escapeHtml(nonce)}">${script}</script>` : ""}<style>${styles}</style></head>
<body><main${wide ? ' class="wide"' : ""}><small>SaliStudy · YOUR STUDY SPACE</small>${content}</main></body></html>`;
}

export function renderResetPage({
  csrfToken,
  nonce,
}: {
  csrfToken: string;
  nonce: string;
}): string {
  const script = `(()=>{
    const takeFragment=()=>{
      let value='';
      try {
        const fragment=new URLSearchParams(window.location.hash.slice(1)),values=fragment.getAll('token');
        if([...fragment.keys()].length===1&&values.length===1&&/^[a-f0-9]{64}$/.test(values[0]))value=values[0];
        window.history.replaceState(null,'',window.location.pathname);
      } catch { value=''; }
      return value;
    };
    let token=takeFragment(),refreshForm=()=>{};
    window.addEventListener('hashchange',()=>{const next=takeFragment();refreshForm(next);});
    let csrfToken=${scriptString(csrfToken)};
    document.addEventListener('DOMContentLoaded',()=>{
      const form=document.getElementById('resetForm'),fields=document.getElementById('resetFields'),button=document.getElementById('resetSubmit'),status=document.getElementById('resetStatus'),password=document.getElementById('password'),confirmation=document.getElementById('confirmPassword'),missing=document.getElementById('missingLink');
      let pending=false;
      const announce=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);};
      const refreshCsrf=async()=>{
        csrfToken='';
        const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
        try {
          const response=await fetch('/auth/reset',{credentials:'same-origin',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Accept':'application/json'},signal:controller.signal});
          const data=await response.json().catch(()=>null);
          if(response.ok&&typeof data?.csrfToken==='string'&&/^[a-f0-9]{64}$/.test(data.csrfToken)){csrfToken=data.csrfToken;return true;}
        } catch {} finally {clearTimeout(timeout);}
        return false;
      };
      const validate=()=>{
        password.setCustomValidity(password.value&&!/^[\\x20-\\x7e]{8,128}$/.test(password.value)?'密码须为 8–128 个英文、数字或半角符号':'' );
        confirmation.setCustomValidity(confirmation.value&&confirmation.value!==password.value?'两次输入的密码须一致':'');
      };
      refreshForm=async next=>{
        if(pending)return;
        token=next;form.reset();validate();announce('');form.hidden=!token;missing.hidden=!!token;fields.disabled=!token||!csrfToken;
        if(token&&!csrfToken){pending=true;announce('正在验证页面，请稍候。');const ready=await refreshCsrf();pending=false;fields.disabled=!ready;if(ready){button.textContent='设置新密码';announce('');}else announce('请重新打开管理员发给你的链接后再试。',true);}
      };
      refreshForm(token);
      [password,confirmation].forEach(input=>input.addEventListener('input',validate));
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if(pending||!token)return;
        validate();
        if(!form.reportValidity())return;
        pending=true;fields.disabled=true;form.setAttribute('aria-busy','true');button.setAttribute('data-action-pending','true');button.textContent='正在设置…';announce('正在保存新密码，请稍候。');
        const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
        let complete=false;
        try {
          const body=new URLSearchParams({token,password:password.value,confirmPassword:confirmation.value,csrfToken});
          const response=await fetch('/auth/reset',{method:'POST',credentials:'same-origin',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},body,signal:controller.signal});
          const result=await response.json().catch(()=>null);
          if(response.ok&&result?.ok===true){complete=true;token='';form.reset();window.location.replace('/auth/reset/success');return;}
          announce(response.status===429?'操作过于频繁，请稍后再试。':'暂时无法重置密码。链接可能已过期或已使用，请联系管理员重新获取。',true);
        } catch { announce('请求未完成，请稍后再试。若已完成改密，请直接返回登录。',true); }
        finally {
          clearTimeout(timeout);password.value='';confirmation.value='';
          const ready=complete?false:await refreshCsrf();
          pending=false;form.removeAttribute('aria-busy');button.removeAttribute('data-action-pending');fields.disabled=complete||!ready;button.textContent=ready?'设置新密码':'请重新打开链接';
          if(!complete&&!ready)announce(status.textContent+' 请重新打开管理员发给你的链接后再试。',true);
        }
      });
      window.addEventListener('pagehide',()=>{token='';form.reset();fields.disabled=true;});
      window.addEventListener('pageshow',event=>{if(event.persisted)window.location.reload();});
    },{once:true});
  })();`;
  return page(
    "设置新密码",
    `<h1>设置新密码</h1><p>请由账号本人输入并确认。保存后，原来的登录会话将全部退出。</p>
<p class="notice" id="missingLink" hidden role="status">请联系管理员核实身份，获取新的重置链接。</p>
<form id="resetForm" method="post" action="/auth/reset" autocomplete="off"><fieldset id="resetFields" disabled>
<label for="password">新密码</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required aria-describedby="passwordHint resetStatus"><p class="hint" id="passwordHint">8–128 个英文、数字或半角符号。请使用与旧密码不同的新密码。</p>
<label for="confirmPassword">确认新密码</label><input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128" required aria-describedby="resetStatus">
<button id="resetSubmit" type="submit">设置新密码</button></fieldset><p class="status" id="resetStatus" role="status" aria-live="polite" aria-atomic="true"></p></form>
<noscript><p class="notice">请开启 JavaScript 后，重新打开管理员发给你的链接。</p></noscript><footer><a href="/auth/login">返回登录</a></footer>`,
    script,
    nonce,
  );
}

export function renderAdminResetPage({ nonce }: { nonce: string }): string {
  const script = `(()=>{document.addEventListener('DOMContentLoaded',()=>{
    const form=document.getElementById('adminResetForm'),fields=document.getElementById('adminResetFields'),select=document.getElementById('accountId'),details=document.getElementById('accountDetails'),identifier=document.getElementById('accountIdentifier'),targetId=document.getElementById('targetId'),targetUsername=document.getElementById('targetUsername'),targetEmail=document.getElementById('targetEmail'),verified=document.getElementById('identityVerified'),confirmation=document.getElementById('confirmUsername'),button=document.getElementById('generateLink'),status=document.getElementById('adminStatus'),result=document.getElementById('resetResult'),link=document.getElementById('resetLink'),expires=document.getElementById('linkExpires'),copy=document.getElementById('copyLink');
    let accounts=[],csrfToken='',sessionId='',pending=false,allowed=false,ended=false,validating=false,suspended=document.visibilityState==='hidden',version=0,checkSequence=0,validationController=null,mutationController=null,channel=null;
    const announce=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);};
    const clearResult=()=>{link.value='';result.hidden=true;copy.disabled=true;expires.textContent='';};
    const selected=()=>accounts.find(account=>account.id===select.value);
    const locked=()=>!allowed||ended||pending||validating||suspended||document.visibilityState==='hidden';
    const update=()=>{const account=selected();form.hidden=ended||validating||suspended||document.visibilityState==='hidden';fields.disabled=locked()||!accounts.length;copy.disabled=locked()||!link.value;button.disabled=locked()||!account||!verified.checked||confirmation.value!==account.username;confirmation.setCustomValidity(confirmation.value&&account&&confirmation.value!==account.username?'请输入所选账号的完整用户名':'');};
    const deny=message=>{version++;checkSequence++;ended=true;allowed=false;validating=false;csrfToken='';sessionId='';accounts=[];validationController?.abort();mutationController?.abort();fields.disabled=true;details.hidden=true;identifier.open=false;select.replaceChildren();targetId.textContent='';targetUsername.textContent='';targetEmail.textContent='';verified.checked=false;confirmation.value='';confirmation.setCustomValidity('');clearResult();update();announce(message,true);};
    const read=async(path,signal)=>{
      const response=await fetch(path,{credentials:'same-origin',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Accept':'application/json'},signal});
      if(!response.ok)throw new Error('unavailable');
      return response.json();
    };
    const suspend=()=>{version++;suspended=true;clearResult();update();};
    const validateSession=async()=>{
      if(ended||!sessionId||!csrfToken||document.visibilityState==='hidden')return;
      version++;validating=true;suspended=true;clearResult();update();
      validationController?.abort();const controller=new AbortController(),sequence=++checkSequence,expectedVersion=version,expectedId=sessionId,expectedCsrf=csrfToken;
      validationController=controller;const timeout=setTimeout(()=>controller.abort(),15000);
      try {
        const me=await read('/auth/me',controller.signal);
        if(ended||sequence!==checkSequence||version!==expectedVersion)return;
        if(me?.account?.canResetPasswords!==true||me.account.id!==expectedId||me.csrfToken!==expectedCsrf){deny('登录或权限已变化，请重新以 provest 登录。');return;}
        validating=false;suspended=false;update();
      } catch {if(!ended&&sequence===checkSequence)deny('无法确认 provest 登录，请重新打开页面。');}
      finally {clearTimeout(timeout);if(validationController===controller)validationController=null;}
    };
    try {
      if(typeof BroadcastChannel!=='undefined'){
        channel=new BroadcastChannel('unnc-workbench-session-v1');
        channel.onmessage=event=>{const message=event.data;if(!message||typeof message!=='object')return;if(message.type==='session-ended'||(message.type==='account-changed'&&typeof message.id==='string'&&message.id&&message.id!==sessionId))deny('登录或权限已变化，请重新以 provest 登录。');};
      }
    } catch {}
    window.addEventListener('blur',suspend);
    window.addEventListener('focus',()=>{void validateSession();});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')suspend();else void validateSession();});
    select.addEventListener('change',()=>{
      clearResult();verified.checked=false;confirmation.value='';confirmation.setCustomValidity('');announce('');
      const account=selected();details.hidden=!account;identifier.open=false;
      targetId.textContent=account?.id||'';targetUsername.textContent=account?.username||'';targetEmail.textContent=account?.studentEmail||'未填写';update();
    });
    [verified,confirmation].forEach(input=>input.addEventListener('input',update));
    form.addEventListener('submit',async event=>{
      event.preventDefault();update();const account=selected();
      if(locked()||!account||button.disabled||!form.reportValidity())return;
      pending=true;clearResult();fields.disabled=true;form.setAttribute('aria-busy','true');button.setAttribute('data-action-pending','true');button.textContent='正在生成…';announce('正在生成重置链接，请稍候。');
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000),issuedVersion=version,issuedCsrf=csrfToken;
      mutationController=controller;
      try {
        const body=new URLSearchParams({id:account.id,username:account.username});
        const response=await fetch('/auth/reset-links',{method:'POST',credentials:'same-origin',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json','X-Workbench-CSRF':csrfToken},body,signal:controller.signal});
        const data=await response.json().catch(()=>null);
        if(ended||!allowed||validating||suspended||issuedVersion!==version||csrfToken!==issuedCsrf||document.visibilityState==='hidden')return;
        if(!response.ok){
          if(response.status===401||response.status===403){deny('登录或权限已变化，请重新以 provest 登录。');return;}
          announce(response.status===429?'操作过于频繁，请稍后再试。':'暂时无法生成链接，请重新核对账号后再试。',true);return;
        }
        const current=await read('/auth/me',controller.signal);
        if(ended||!allowed||validating||suspended||issuedVersion!==version||document.visibilityState==='hidden')return;
        if(current?.account?.canResetPasswords!==true||current.account.id!==sessionId||current.csrfToken!==issuedCsrf){deny('登录或权限已变化，请重新以 provest 登录。');return;}
        const url=new URL(data?.url,window.location.origin),expiration=new Date(data?.expiresAt);
        if(url.origin!==window.location.origin||url.pathname!=='/auth/reset'||url.search||!/^#token=[a-f0-9]{64}$/.test(url.hash)||!Number.isFinite(expiration.getTime())||expiration.getTime()<=Date.now())throw new Error('invalid response');
        link.value=url.href;expires.textContent='有效期至 '+expiration.toLocaleString('zh-CN')+'，只能使用一次。';result.hidden=false;copy.disabled=false;
        announce('链接已生成。请仅私下发给已核实身份的账号本人。');
      } catch {if(!ended&&allowed&&issuedVersion===version){clearResult();announce('请求未完成，请稍后重新生成。重新生成会使之前的链接失效。',true);}}
      finally {clearTimeout(timeout);pending=false;if(mutationController===controller)mutationController=null;form.removeAttribute('aria-busy');button.removeAttribute('data-action-pending');button.textContent='生成一次性链接';if(!ended&&allowed&&issuedVersion!==version)announce('请重新核对账号后生成链接。');update();}
    });
    copy.addEventListener('click',async()=>{
      if(locked()||copy.disabled||!link.value)return;
      const issuedVersion=version;
      try {await navigator.clipboard.writeText(link.value);if(!locked()&&issuedVersion===version)announce('链接已复制。请仅私下发给账号本人。');}
      catch {if(!locked()&&issuedVersion===version){link.focus();link.select();announce('请复制已选中的链接，仅私下发给账号本人。');}}
    });
    (async()=>{
      try {
        const me=await read('/auth/me');
        if(ended)return;
        if(me?.account?.canResetPasswords!==true||typeof me.account.id!=='string'||!me.account.id||typeof me.csrfToken!=='string'||!me.csrfToken){deny('只有 provest 可以生成重置链接。请以 provest 登录。');return;}
        csrfToken=me.csrfToken;sessionId=me.account.id;
        const data=await read('/auth/reset-accounts');
        if(ended)return;
        const current=await read('/auth/me');
        if(ended)return;
        if(current?.account?.canResetPasswords!==true||current.account.id!==sessionId||current.csrfToken!==csrfToken){deny('登录或权限已变化，请重新以 provest 登录。');return;}
        if(!Array.isArray(data?.accounts))throw new Error('invalid response');
        accounts=data.accounts.filter(account=>account&&typeof account.id==='string'&&account.id&&typeof account.username==='string'&&account.username&&account.id!==me.account.id&&(!account.role||account.role==='user')&&!${JSON.stringify(PROTECTED_RESET_USERNAMES)}.includes(account.username.toLowerCase()));
        const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='请选择用户名';select.replaceChildren(placeholder);
        accounts.forEach(account=>{const option=document.createElement('option');option.value=account.id;option.textContent=account.username;select.append(option);});
        allowed=true;announce(accounts.length?'请选择账号并核对身份。':'当前没有可重置的普通账号。');update();
      } catch {if(!ended)deny('暂时无法读取账号，请确认 provest 登录后重新打开页面。');}
    })();
    window.addEventListener('pagehide',()=>{deny('请重新打开管理页面。');channel?.close();});
    window.addEventListener('pageshow',event=>{if(event.persisted)window.location.reload();});
  },{once:true});})();`;
  return page(
    "账号密码重置",
    `<h1>账号密码重置</h1><p>核实身份后，生成一次性链接，让账号本人设置新密码。</p><p class="notice">学生邮箱尚未验证，只能作为身份核对参考。请通过你已确认的联系方式核实本人。</p>
<form id="adminResetForm" method="post" action="/auth/reset-links" autocomplete="off"><fieldset id="adminResetFields" disabled>
<label for="accountId">选择要重置的用户名</label><select id="accountId" name="id" required aria-describedby="accountHint adminStatus"><option value="">正在读取账号…</option></select><p class="hint" id="accountHint">这里显示登录用户名，请让账号本人确认。管理员、平台所有者和受保护账号不在此列表中。</p>
<div class="target" id="accountDetails" hidden><dl><dt>用户名</dt><dd class="account-name" id="targetUsername"></dd><dt>学生邮箱（未验证）</dt><dd id="targetEmail"></dd></dl><details class="identifier" id="accountIdentifier"><summary>查看内部账号编号</summary><p id="targetId"></p></details></div>
<label class="check" for="identityVerified"><input id="identityVerified" type="checkbox" required><span>我已核实账号本人的身份，并确认要重置此账号的密码</span></label>
<label for="confirmUsername">再次输入用户名确认</label><input id="confirmUsername" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="64" required aria-describedby="confirmHint"><p class="hint" id="confirmHint">核实本人身份后，输入上方显示的完整用户名。</p>
<button id="generateLink" type="submit" disabled>生成一次性链接</button></fieldset></form>
<p class="status" id="adminStatus" role="status" aria-live="polite" aria-atomic="true">正在验证 provest 权限…</p>
<section class="result" id="resetResult" hidden aria-labelledby="resultTitle"><h2 id="resultTitle">本人重置链接</h2><p>请仅私下发给账号本人，不要转发到群聊。本人完成改密后，原来的登录会话将全部退出。</p><label for="resetLink">复制此链接</label><input id="resetLink" type="text" readonly autocomplete="off" spellcheck="false" aria-describedby="linkExpires"><p class="hint" id="linkExpires"></p><button id="copyLink" type="button" disabled>复制链接</button><p class="hint">切换标签页后会清除链接显示。为同一账号重新生成链接后，之前的链接将失效。</p></section>
<noscript><p class="notice">请开启 JavaScript 后重新打开页面。</p></noscript><footer><a href="/">返回工作台</a> · <a href="/auth/login">返回登录</a></footer>`,
    script,
    nonce,
    true,
  );
}

export function renderResetSuccessPage(): string {
  return page(
    "密码已更新",
    `<h1>密码已更新</h1><p role="status">新密码已保存，原来的登录会话已全部退出。</p><p>请使用新密码重新登录。</p><a class="primary-link" href="/auth/login">返回登录</a>`,
  );
}

export function renderResetErrorPage(message: string): string {
  return page(
    "暂时无法重置密码",
    `<h1>暂时无法重置密码</h1><p role="alert">${escapeHtml(message)}</p><p>请联系管理员核实身份，获取新的重置链接。</p><a class="primary-link" href="/auth/login">返回登录</a>`,
  );
}
