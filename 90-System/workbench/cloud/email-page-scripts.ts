import {
  primaryOrigin,
  legacyOrigin,
  legacyPortalOrigin,
} from "../lib/study-sites.mjs";
// Static scripts for the nonce-protected, server-rendered account pages.
// Read credentials from the form, never interpolate them into script source.
export const inviteCopyScript = String.raw`(() => {
  const link = document.getElementById('inviteLink');
  const status = document.getElementById('copyStatus');
  const fit = () => {
    link.style.height = 'auto';
    link.style.height = (link.scrollHeight + 2) + 'px';
  };
  fit();
  addEventListener('resize', fit);
  const copy = async (codeOnly) => {
    const name = codeOnly ? '邀请码' : '邀请链接';
    const marker = '#invite=';
    const start = codeOnly ? link.value.indexOf(marker) + marker.length : 0;
    const value = link.value.slice(start);
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = name + '已复制，请私发给受邀人。';
    } catch {
      link.focus();
      link.setSelectionRange(start, link.value.length);
      status.textContent = '请手动复制已选中的' + name + '。';
    }
  };
  document.getElementById('copyLink').onclick = () => copy(false);
  document.getElementById('copyToken').onclick = () => copy(true);
})();`;

export const emailIssueScript = String.raw`(() => {
  const form = document.querySelector('form');
  const status = document.querySelector('[role=status]');
  const action = new URL(form.getAttribute('action') || location.pathname, location.href);
  const preauth = ['/auth/email-recovery','/auth/registration-verification','/auth/invitation'].includes(action.pathname);
  const issue = form.querySelector('button[value=issue]');
  const label = issue.textContent;
  const invitation = form.querySelector('[name=invitation]');
  const recovery = form.querySelector('[name=verificationRecoveryKey]');
  const hex = bytes => [...bytes].map(x => x.toString(16).padStart(2, '0')).join('');
  if (recovery) {
    try {
      const key = 'unnc-registration-recovery-v1';
      let value = sessionStorage.getItem(key);
      if (!/^[a-f0-9]{64}$/.test(value || '')) {
        value = hex(crypto.getRandomValues(new Uint8Array(32)));
        sessionStorage.setItem(key,value);
      }
      recovery.value = value;
    } catch { recovery.remove(); }
  }

  const announce = (text, state = '') => {
    status.dataset.state = state;
    status.textContent = text;
  };
  const timerPrefix = 'unnc-email-cooldown:' + action.pathname;
  let timerKey = invitation ? '' : timerPrefix;
  let busy = false, uncertain = false, until = 0, tickId = 0;
  const readDeadline = () => {
    try { return Math.min(Number(sessionStorage.getItem(timerKey)) || 0, Date.now()+60000); }
    catch { return 0; }
  };
  const renderCooldown = () => {
    clearTimeout(tickId);
    const seconds = Math.max(0, Math.ceil((until-Date.now())/1000));
    issue.disabled = busy || seconds > 0;
    issue.textContent = seconds ? seconds + ' 秒后可重发' : label;
    if (seconds) tickId = setTimeout(renderCooldown, 250);
    else if (timerKey) {
      try { sessionStorage.removeItem(timerKey); } catch {}
    }
  };
  const startCooldown = (seconds = 60) => {
    until = Date.now() + Math.min(60, seconds) * 1000;
    if (timerKey) {
      try { sessionStorage.setItem(timerKey, String(until)); } catch {}
    }
    renderCooldown();
  };

  // Keep cooldowns across a wrong-code POST without saving the invitation
  // itself or letting an unrelated link inherit a previous countdown.
  const showInvite = async token => {
    invitation.value = token;
    document.getElementById('inviteRecovery').hidden = !!token;
    document.getElementById('inviteActions').hidden = !token;
    form.elements.code.value = '';
    timerKey = '';
    until = 0;
    renderCooldown();
    if (!token) return;
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
      if (invitation.value !== token) return;
      timerKey = timerPrefix + ':' + hex(new Uint8Array(digest));
      until = Math.max(until, readDeadline());
      if (until > Date.now() && status.dataset.state === 'ready')
        announce('刚刚已请求过验证码，请先检查指定邮箱。', 'cooldown');
      renderCooldown();
    } catch { /* The server always enforces the resend window. */ }
  };
  if (invitation) {
    const valid = value => /^[a-f0-9]{64}$/.test(value || '');
    const fromHash = hash => {
      const values = new URLSearchParams(hash.slice(1)).getAll('invite');
      return values.length === 1 && valid(values[0]) ? values[0] : '';
    };
    const pastedToken = text => {
      if (valid(text)) return text;
      try {
        const url = new URL(text);
        // Accept an old complete link pasted into the new site's recovery form.
        // Extract only the fragment locally. No request is sent to its origin.
        const legacy = action.origin === ${JSON.stringify(primaryOrigin)}
          && ${JSON.stringify([legacyOrigin, legacyPortalOrigin])}.includes(url.origin)
          && !url.search;
        if ((url.origin === action.origin || legacy) && url.pathname === action.pathname && !url.username && !url.password)
          return fromHash(url.hash);
      } catch {}
      return '';
    };
    const missing = '邀请链接不完整。请粘贴完整链接或 64 位邀请码。';
    const token = location.hash ? fromHash(location.hash) : invitation.value;
    showInvite(token);
    if (token && Number(status.dataset.retryAfter) > 0) startCooldown(Number(status.dataset.retryAfter));
    // A blocked history API must never prevent the form from receiving the token.
    if (location.hash || location.search) {
      try { history.replaceState(null, '', location.pathname); } catch {}
    }
    if (!token && status.dataset.state === 'ready') announce(missing, 'incomplete');
    const paste = document.getElementById('invitePaste');
    paste.addEventListener('input', () => {
      const value = pastedToken(paste.value.trim());
      if (!value) {
        announce(missing, 'incomplete');
        return;
      }
      paste.value = '';
      showInvite(value);
      announce('验证码将发送到邀请人指定的邮箱。', 'ready');
      issue.focus();
    });
    // Force a GET for another link in the same webview. Reloading a page
    // returned by a code verification POST would resubmit the old form.
    addEventListener('hashchange', () => {
      showInvite('');
      location.replace(action.pathname + (location.search ? '' : '?open=1') + location.hash);
    });
    form.elements.code.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        form.querySelector('button[value=verify]').click();
      }
    });
  } else {
    until = readDeadline();
    renderCooldown();
  }

  const timed = async options => {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 15000);
    try {
      const response = await fetch(action.href, {credentials:'same-origin', ...options, signal:controller.signal});
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      return {response, message:doc.querySelector('[role=status]'), csrf:doc.querySelector('[name=csrfToken]')};
    } finally { clearTimeout(timer); }
  };
  const refresh = async () => {
    const {response, csrf} = await timed({cache:'no-store'});
    if (!response.ok || response.redirected || !csrf) throw new Error();
    form.elements.csrfToken.value = csrf.value;
    uncertain = false;
  };
  form.addEventListener('submit', async event => {
    if (action.origin !== location.origin) {
      event.preventDefault();
      announce('请求地址不可用，请重新打开页面。');
      return;
    }
    if ((invitation && !invitation.value) || busy) {
      event.preventDefault();
      return;
    }
    const submitter = event.submitter;
    if (submitter?.value !== 'issue') {
      if (!uncertain || !preauth) return;
      event.preventDefault();
      busy = true;
      announce('正在恢复页面验证，请稍候。');
      try {
        await refresh();
        busy = false;
        if (submitter) form.requestSubmit(submitter);
        else form.requestSubmit();
      } catch {
        announce('暂时无法恢复页面验证，填写内容仍保留，请稍后重试。');
      } finally { busy = false; }
      return;
    }
    event.preventDefault();
    if (Date.now() < until) return;
    busy = true;
    let dispatched = false;
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach(button => button.disabled = true);
    issue.setAttribute('data-action-pending', '');
    announce('正在请求验证码，请稍候。');
    try {
      if (uncertain && preauth) await refresh();
      uncertain = false;
      const body = new URLSearchParams(new FormData(form));
      body.set('action','issue');
      dispatched = true;
      const {response, message, csrf} = await timed({method:'POST', body});
      if (invitation && !response.redirected && response.status >= 400 && response.status < 500) {
        uncertain = true;
        announce(response.status === 429 ? '尝试次数较多，请稍后再试。' : '本次未发送验证码，请重新点击发送。', 'unavailable');
      } else if (response.redirected || !response.ok || !message?.textContent?.trim()) {
        uncertain = true;
        startCooldown();
        announce('请求未完成或结果未确认，请先检查邮箱，稍后再试。', 'unknown');
      } else {
        if (csrf) form.elements.csrfToken.value = csrf.value;
        const text = message.textContent.trim();
        if (invitation) {
          const {state, retryAfter} = message.dataset;
          if (state === 'inactive' || state === 'incomplete') showInvite('');
          if (Number(retryAfter) > 0) startCooldown(Number(retryAfter));
          announce(text, state);
        } else {
          if (!/^(验证码请求未完成|发送失败|请填写)/.test(text)) startCooldown();
          announce(text);
        }
      }
    } catch {
      uncertain = true;
      if (dispatched) startCooldown();
      announce(dispatched ? '网络异常，发送结果未确认，请先检查邮箱，稍后再试。' : '暂时无法恢复页面验证，请稍后重试。', 'unknown');
    } finally {
      busy = false;
      issue.removeAttribute('data-action-pending');
      buttons.forEach(button => button.disabled = false);
      renderCooldown();
    }
  });
})();`;
