import {
  visitorDemoMarkup,
  visitorDemoScript,
  visitorDemoStyles,
} from "./visitor-demo";

// Public introduction only. Never reads account data or creates a form token.
export function visitorPage(
  head = false,
  provider: "DeepSeek" | "OpenAI" | null = "DeepSeek",
) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UNNCStudy · 从课件到理解</title><style>
*{box-sizing:border-box}
:root{--bg:#f4f7fd;--surface:rgba(255,255,255,0.74);--surface-strong:rgba(255,255,255,0.88);--ink:#0f172a;--muted:#475569;--subtle:#64748b;--primary:#1e3a8a;--primary-hover:#172554;--interactive:#2563eb;--border:rgba(148,163,184,0.22);--ring:#3b82f6;--glass-shadow:0 20px 50px -18px rgba(15,23,42,0.14),0 4px 14px -4px rgba(15,23,42,0.05),inset 0 1px 0 rgba(255,255,255,0.92)}
body{margin:0;min-height:100svh;background:radial-gradient(ellipse 75% 48% at 12% -6%,rgba(56,189,248,0.18),transparent 62%),radial-gradient(ellipse 68% 46% at 88% 2%,rgba(99,102,241,0.16),transparent 64%),radial-gradient(ellipse 55% 42% at 74% 96%,rgba(20,184,166,0.10),transparent 66%),linear-gradient(180deg,#f4f7fd 0%,#f7f9fe 52%,#f1f5fb 100%);color:var(--ink);font:16px/1.65 ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--primary);text-underline-offset:4px;transition:color 160ms ease,background-color 160ms ease,border-color 160ms ease,transform 160ms ease,box-shadow 180ms ease}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:6px}
header,main,footer{width:min(1160px,calc(100% - 40px));margin:auto}
header{margin-top:16px;padding:12px 20px;display:flex;justify-content:space-between;gap:20px;align-items:center;border-radius:18px;background:var(--surface);backdrop-filter:blur(22px) saturate(175%);-webkit-backdrop-filter:blur(22px) saturate(175%);border:1px solid var(--border);box-shadow:var(--glass-shadow)}
header strong{display:inline-flex;align-items:center;gap:10px;font-size:18px;font-weight:750;letter-spacing:-0.025em;color:var(--ink)}
header strong::before{content:"U";display:inline-grid;place-items:center;width:32px;height:32px;border-radius:10px;background:linear-gradient(135deg,#1e3a8a 0%,#2563eb 100%);color:#fff;font-size:14px;font-weight:700;box-shadow:0 6px 16px -4px rgba(30,58,138,0.42),inset 0 1px 0 rgba(255,255,255,0.35)}
nav{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
nav a{font-size:14px;font-weight:550;color:var(--muted);text-decoration:none;padding:8px 10px;border-radius:10px}
nav a:hover{color:var(--ink);background:rgba(255,255,255,0.7)}
nav a.nav-login{padding:8px 16px;border-radius:9999px;border:1px solid var(--border);background:var(--surface-strong);color:var(--ink);box-shadow:0 2px 8px -4px rgba(15,23,42,0.08)}
nav a.nav-login:hover{border-color:rgba(37,99,235,0.35);color:var(--primary)}
main{padding:clamp(34px,6vh,68px) 0 48px}
.hero{display:grid;grid-template-columns:1.06fr 1fr;gap:clamp(32px,5vw,56px);align-items:center}
.hero-intro{min-width:0}
h1,h2,h3{font-family:inherit;font-weight:750;letter-spacing:-0.03em;color:var(--ink)}
h1{font-size:clamp(36px,4.5vw,56px);line-height:1.14;margin:0 0 20px}
.hero-lead{max-width:46ch;margin:0;font-size:clamp(16px,1.4vw,17.5px);line-height:1.72;color:var(--muted)}
.actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:28px 0 14px}
.primary{display:inline-flex;align-items:center;justify-content:center;min-height:48px;background:linear-gradient(135deg,#1e3a8a 0%,#2563eb 100%);color:#fff;padding:0 28px;border-radius:12px;font-size:15px;font-weight:600;text-decoration:none;box-shadow:0 12px 26px -8px rgba(30,58,138,0.48),inset 0 1px 0 rgba(255,255,255,0.28)}
.primary:hover{background:linear-gradient(135deg,#172554 0%,#1d4ed8 100%);transform:translateY(-1px)}
.secondary-link{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 20px;border-radius:12px;border:1px solid var(--border);background:var(--surface-strong);backdrop-filter:blur(14px);color:var(--ink);font-size:15px;font-weight:550;text-decoration:none;box-shadow:0 4px 12px -6px rgba(15,23,42,0.08)}
.secondary-link:hover{border-color:rgba(37,99,235,0.34);color:var(--primary);transform:translateY(-1px)}
.note{font-size:13px;color:var(--subtle);margin:0}
.sample{position:relative;overflow:hidden;width:100%;min-width:0;padding:clamp(22px,2.5vw,30px);background:var(--surface-strong);backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);border:1px solid var(--border);border-radius:22px;box-shadow:var(--glass-shadow)}
.sample::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:linear-gradient(90deg,#1e3a8a 0%,#3b82f6 55%,#06b6d4 100%)}
#how-it-works{margin-top:clamp(56px,8vh,84px);padding-top:16px}
#how-it-works h2{font-size:clamp(24px,3vw,30px);margin:0 0 22px}
ol{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
li{padding:22px;background:var(--surface);backdrop-filter:blur(18px) saturate(170%);-webkit-backdrop-filter:blur(18px) saturate(170%);border:1px solid var(--border);border-radius:18px;box-shadow:var(--glass-shadow)}
.step-index{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:10px;background:rgba(239,246,255,0.92);border:1px solid rgba(37,99,235,0.18);color:var(--primary);font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;margin-bottom:14px}
li h3{margin:0 0 8px;font-size:16px;letter-spacing:-0.015em}
li p{margin:0;font-size:14px;line-height:1.65;color:var(--muted)}
details{margin-top:24px;padding:16px 20px;background:var(--surface);backdrop-filter:blur(16px);border:1px solid var(--border);border-radius:16px;box-shadow:0 8px 24px -14px rgba(15,23,42,0.08)}
summary{cursor:pointer;font-size:15px;font-weight:600;color:var(--primary);padding:4px 0}
details p{margin:10px 0 0;max-width:68ch;font-size:14px;line-height:1.75;color:var(--muted)}
footer{padding:28px 0 40px;font-size:13px;color:var(--subtle)}
@media(max-width:900px){ol{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:680px){header{margin-top:10px;padding:10px 14px}main{padding-top:24px}.hero{grid-template-columns:1fr;gap:28px}ol{grid-template-columns:1fr;gap:14px}header,main,footer{width:calc(100% - 32px)}}
@media(prefers-reduced-motion:reduce){a{transition:none}a:hover{transform:none}}
${visitorDemoStyles}</style></head><body><header><strong>UNNCStudy</strong><nav aria-label="访客导航"><a href="#how-it-works">如何使用</a><a class="nav-login" href="/auth/login">登录</a></nav></header><main><section class="hero" aria-labelledby="welcome-title"><div class="hero-intro"><h1 id="welcome-title">从一份课件开始，<br>把学过的变成会的。</h1><p class="hero-lead">按课程归档课件并随时找回原件；准备好后用主动回忆检验理解，从批改报告里精准补全遗漏。</p><div class="actions"><a class="primary" href="/auth/register">内测注册</a><a class="secondary-link" href="/auth/login">已有账号，登录继续</a></div><p class="note">内测注册需先验证 @nottingham.edu.cn 学校邮箱，再凭内测注册密码完成开通。</p></div>${visitorDemoMarkup}</section><section id="how-it-works" aria-labelledby="steps-title"><h2 id="steps-title">四步跑通一轮课程学习</h2><ol><li><span class="step-index" aria-hidden="true">1</span><h3>建一门课</h3><p>登录后打开“课程与资料”，填写课程名称与代码。</p></li><li><span class="step-index" aria-hidden="true">2</span><h3>上传并归档</h3><p>选择课件并核对归属；归档后可随时找回原件与原文。</p></li><li><span class="step-index" aria-hidden="true">3</span><h3>开始回忆练习</h3><p>从课件进入回忆练习，按提示生成题目并独立作答。</p></li><li><span class="step-index" aria-hidden="true">4</span><h3>查看同轮报告</h3><p>保存作答后发起 AI 批改，完整保留原答、遗漏要点与复习建议。</p></li></ol><details><summary>资料与练习如何保存？</summary><p>课程、资料和练习按账号独立保存。上传内容、题目和作答会按操作交给 ${provider ?? "AI 服务"} 用于识别、出题和检查。内容仅本人可见，管理员查看会留记录。未收到保存确认时，不要把等待中的内容视为已保存。</p></details></section></main><footer>UNNCStudy · 登录后只展示你的课程与学习记录。</footer><script nonce="${nonce}">${visitorDemoScript}</script></body></html>`;
  return new Response(head ? null : html, {
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
