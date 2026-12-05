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
:root{--bg:#f5f5f2;--surface:#ffffff;--surface-subtle:#f3f3ef;--ink:#111315;--muted:#525860;--subtle:#717780;--accent:#0f4c3a;--accent-hover:#0a3629;--border:#e4e4de;--border-strong:#d4d4cc;--ring:#0f4c3a}
body{margin:0;min-height:100svh;background:var(--bg);color:var(--ink);font:16px/1.65 ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-underline-offset:4px;transition:color 140ms ease,background-color 140ms ease,border-color 140ms ease}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:4px}
header,main,footer{width:min(1160px,calc(100% - 48px));margin:auto}
header{padding:20px 0;display:flex;justify-content:space-between;gap:20px;align-items:center;border-bottom:1px solid var(--border)}
header strong{display:inline-flex;align-items:center;gap:10px;font-size:17px;font-weight:700;letter-spacing:-0.02em;color:var(--ink)}
header strong::before{content:"U";display:inline-grid;place-items:center;width:26px;height:26px;border-radius:5px;background:var(--ink);color:#fff;font-size:13px;font-weight:700;letter-spacing:0}
nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
nav a{font-size:14px;font-weight:500;color:var(--muted);text-decoration:none;padding:7px 12px;border-radius:6px}
nav a:hover{color:var(--ink);background:rgba(17,19,21,0.04)}
nav a.nav-login{padding:7px 16px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-weight:550}
nav a.nav-login:hover{border-color:var(--ink);background:var(--surface)}
main{padding:clamp(40px,7vh,76px) 0 56px}
.hero{display:grid;grid-template-columns:1.06fr 1fr;gap:clamp(36px,5.5vw,64px);align-items:center}
.hero-intro{min-width:0}
h1,h2,h3{font-family:inherit;font-weight:700;letter-spacing:-0.03em;color:var(--ink)}
h1{font-size:clamp(36px,4.4vw,54px);line-height:1.14;margin:0 0 20px}
.hero-lead{max-width:44ch;margin:0;font-size:clamp(15.5px,1.35vw,17px);line-height:1.72;color:var(--muted)}
.actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:28px 0 16px}
.primary{display:inline-flex;align-items:center;justify-content:center;min-height:46px;background:var(--ink);color:#fff;padding:0 24px;border-radius:6px;font-size:14.5px;font-weight:600;text-decoration:none;border:1px solid var(--ink)}
.primary:hover{background:#26292d;border-color:#26292d;color:#fff}
.secondary-link{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 20px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-size:14.5px;font-weight:500;text-decoration:none}
.secondary-link:hover{border-color:var(--ink);color:var(--ink)}
.note{font-size:13px;color:var(--subtle);margin:0;max-width:46ch}
.sample{position:relative;overflow:hidden;width:100%;min-width:0;padding:clamp(22px,2.4vw,28px);background:var(--surface);border:1px solid var(--border-strong);border-radius:8px;box-shadow:0 1px 2px rgba(17,19,21,0.04)}
#how-it-works{margin-top:clamp(60px,8vh,88px);padding-top:36px;border-top:1px solid var(--border)}
#how-it-works h2{font-size:clamp(22px,2.6vw,28px);margin:0 0 24px;letter-spacing:-0.025em}
ol{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));background:var(--surface);border:1px solid var(--border);border-radius:8px;overflow:hidden}
li{padding:22px 20px;border-right:1px solid var(--border)}
li:last-child{border-right:none}
.step-index{display:block;color:var(--accent);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:0.06em;margin-bottom:10px}
li h3{margin:0 0 8px;font-size:15.5px;letter-spacing:-0.015em}
li p{margin:0;font-size:13.5px;line-height:1.65;color:var(--muted)}
details{margin-top:24px;padding:16px 20px;background:var(--surface);border:1px solid var(--border);border-radius:8px}
summary{cursor:pointer;font-size:14.5px;font-weight:600;color:var(--ink);padding:2px 0}
details p{margin:10px 0 0;max-width:68ch;font-size:14px;line-height:1.75;color:var(--muted)}
footer{padding:24px 0 40px;border-top:1px solid var(--border);font-size:13px;color:var(--subtle)}
@media(max-width:900px){ol{grid-template-columns:repeat(2,minmax(0,1fr))}li{border-bottom:1px solid var(--border)}li:nth-child(2n){border-right:none}li:nth-last-child(-n+2){border-bottom:none}}
@media(max-width:680px){header{padding:14px 0}main{padding-top:28px}.hero{grid-template-columns:1fr;gap:28px}ol{grid-template-columns:1fr}li{border-right:none;border-bottom:1px solid var(--border)}li:last-child{border-bottom:none}header,main,footer{width:calc(100% - 32px)}}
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
