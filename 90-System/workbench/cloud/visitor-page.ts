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
:root{--bg:#f8fafc;--surface:#ffffff;--ink:#0f172a;--muted:#475569;--subtle:#64748b;--primary:#1e3a8a;--primary-hover:#172554;--interactive:#2563eb;--border:#e2e8f0;--ring:#3b82f6}
body{margin:0;min-height:100svh;background:radial-gradient(ellipse 90% 45% at 50% -10%,rgba(37,99,235,0.09),transparent 68%),var(--bg);color:var(--ink);font:16px/1.65 ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--primary);text-underline-offset:4px;transition:color 160ms ease,background-color 160ms ease,border-color 160ms ease}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:4px}
header,main,footer{width:min(1120px,calc(100% - 40px));margin:auto}
header{padding:20px 0;display:flex;justify-content:space-between;gap:20px;align-items:center}
header strong{display:inline-flex;align-items:center;gap:10px;font-size:18px;font-weight:750;letter-spacing:-0.02em;color:var(--ink)}
header strong::before{content:"U";display:inline-grid;place-items:center;width:30px;height:30px;border-radius:8px;background:var(--primary);color:#fff;font-size:14px;font-weight:700;box-shadow:0 2px 6px rgba(30,58,138,0.22)}
nav{display:flex;gap:20px;align-items:center;flex-wrap:wrap}
nav a{font-size:14px;font-weight:500;color:var(--muted);text-decoration:none;padding:8px 4px}
nav a:hover{color:var(--ink)}
nav a.nav-login{padding:8px 14px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--ink)}
nav a.nav-login:hover{border-color:var(--primary);color:var(--primary)}
main{padding:clamp(32px,6vh,68px) 0 48px}
.hero{display:grid;grid-template-columns:1.08fr 1fr;gap:clamp(32px,5vw,56px);align-items:center}
.hero-intro{min-width:0}
h1,h2,h3{font-family:inherit;font-weight:700;letter-spacing:-0.03em;color:var(--ink)}
h1{font-size:clamp(34px,4.4vw,52px);line-height:1.15;margin:0 0 20px}
.hero-lead{max-width:48ch;margin:0;font-size:clamp(16px,1.4vw,17px);line-height:1.7;color:var(--muted)}
.actions{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:28px 0 14px}
.primary{display:inline-flex;align-items:center;justify-content:center;min-height:46px;background:var(--primary);color:#fff;padding:0 26px;border-radius:10px;font-size:15px;font-weight:600;text-decoration:none;box-shadow:0 6px 18px -4px rgba(30,58,138,0.35)}
.primary:hover{background:var(--primary-hover)}
.secondary-link{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 18px;border-radius:10px;border:1px solid var(--border);background:var(--surface);color:var(--ink);font-size:15px;font-weight:550;text-decoration:none}
.secondary-link:hover{border-color:var(--primary);color:var(--primary)}
.note{font-size:13px;color:var(--subtle);margin:0}
.sample{width:100%;min-width:0;padding:clamp(22px,2.5vw,30px);background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:0 16px 40px -12px rgba(15,23,42,0.09),0 2px 6px rgba(15,23,42,0.04)}
#how-it-works{margin-top:clamp(56px,8vh,84px);border-top:1px solid var(--border);padding-top:40px}
#how-it-works h2{font-size:clamp(24px,3vw,30px);margin:0 0 24px}
ol{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}
li{padding:20px;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,0.03)}
.step-index{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:8px;background:#eff6ff;color:var(--primary);font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;margin-bottom:12px}
li h3{margin:0 0 8px;font-size:16px;letter-spacing:-0.015em}
li p{margin:0;font-size:14px;line-height:1.65;color:var(--muted)}
details{border-top:1px solid var(--border);padding-top:20px;margin-top:32px}
summary{cursor:pointer;font-size:15px;font-weight:600;color:var(--primary);padding:6px 0}
details p{margin:10px 0 0;max-width:68ch;font-size:14px;line-height:1.75;color:var(--muted)}
footer{padding:28px 0 40px;border-top:1px solid var(--border);font-size:13px;color:var(--subtle)}
@media(max-width:900px){ol{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:680px){main{padding-top:24px}.hero{grid-template-columns:1fr;gap:28px}ol{grid-template-columns:1fr;gap:14px}header,main,footer{width:calc(100% - 32px)}}
@media(prefers-reduced-motion:reduce){a{transition:none}}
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
