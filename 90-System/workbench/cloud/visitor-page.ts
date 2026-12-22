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
:root{--bg:#f7f6f2;--rail:#edf0f4;--surface:#fdfdfb;--tint:#eff2f6;--ink:#1a2230;--muted:#5b687c;--subtle:#828ea0;--accent:#254e7e;--accent-hover:#1b3c63;--forest:#2d5c57;--border:#dde2ea;--border-strong:#c8d1de;--ring:#254e7e;--serif:"Songti SC","STSong","Noto Serif SC","Source Han Serif SC","Georgia","Times New Roman",serif;--sans:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif}
body{margin:0;min-height:100svh;background:var(--bg);color:var(--ink);font:16px/1.68 var(--sans);-webkit-font-smoothing:antialiased}
a{color:var(--forest);text-underline-offset:4px;transition:color 140ms ease,background-color 140ms ease,border-color 140ms ease}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:4px}
header,main,footer{width:min(1140px,calc(100% - 48px));margin:auto}
header{padding:22px 0;display:flex;justify-content:space-between;gap:20px;align-items:center;border-bottom:1px solid var(--border)}
header strong{display:inline-flex;align-items:center;gap:10px;font-family:var(--serif);font-size:19px;font-weight:700;letter-spacing:-0.01em;color:var(--ink)}
header strong::before{content:"U";display:inline-grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--accent);color:#fdfdfb;font-family:var(--serif);font-size:14px;font-weight:700}
nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
nav a{font-size:14px;font-weight:500;color:var(--muted);text-decoration:none;padding:7px 12px;border-radius:8px}
nav a:hover{color:var(--ink);background:rgba(36,31,27,0.05)}
nav a.nav-login{padding:7px 16px;border-radius:8px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-weight:550}
nav a.nav-login:hover{border-color:var(--ink);background:var(--tint)}
main{padding:clamp(28px,5vh,60px) 0 56px}
.hero{display:grid;align-items:center}
.hero-intro{min-width:0}
h1,h2,h3{font-family:var(--serif);font-weight:700;letter-spacing:-0.015em;color:var(--ink)}
h1{margin:0 0 22px}
.hero-lead{max-width:44ch;margin:0;font-size:clamp(15.5px,1.35vw,17px);line-height:1.78;color:var(--muted)}
.actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:28px 0 16px}
.primary{display:inline-flex;align-items:center;justify-content:center;min-height:46px;background:var(--accent);color:#fffdf9;padding:0 26px;border-radius:8px;font-size:14.5px;font-weight:600;text-decoration:none;border:1px solid var(--accent);box-shadow:0 2px 6px rgba(184,80,50,0.2)}
.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover);color:#fffdf9}
.secondary-link{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 20px;border-radius:8px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-size:14.5px;font-weight:500;text-decoration:none}
.secondary-link:hover{border-color:var(--ink);background:var(--tint);color:var(--ink)}
.note{font-size:13px;color:var(--subtle);margin:0;max-width:46ch;line-height:1.65}
.sample{position:relative;overflow:hidden;width:100%;min-width:0;padding:clamp(24px,2.5vw,30px);background:var(--surface);border:1px solid var(--border);border-top:3px solid var(--accent);border-radius:12px;box-shadow:0 2px 6px rgba(36,31,27,0.04),0 14px 32px -16px rgba(36,31,27,0.12)}
.study-method{border-top:1px solid var(--border)}
.study-method h2{font-size:clamp(23px,2.6vw,29px);margin:0 0 24px}
ol{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(36,31,27,0.04)}
ol li{padding:26px 28px;border-right:1px solid var(--border);border-bottom:1px solid var(--border);display:grid;grid-template-columns:36px minmax(0,1fr);gap:0 16px;align-items:start}
ol li:nth-child(2n){border-right:none}
ol li:nth-last-child(-n+2){border-bottom:none}
.step-index{grid-row:1 / span 2;font-family:var(--serif);color:var(--accent);font-size:24px;line-height:1.1;font-weight:700}
ol li h3{margin:0 0 6px;font-size:17.5px}
ol li p{margin:0;font-size:14px;line-height:1.72;color:var(--muted)}
details{margin-top:24px;padding:16px 20px;background:var(--surface);border:1px solid var(--border);border-radius:10px}
summary{cursor:pointer;font-size:14.5px;font-weight:600;color:var(--ink);padding:2px 0}
details p{margin:10px 0 0;max-width:68ch;font-size:14px;line-height:1.75;color:var(--muted)}
footer{padding:26px 0 42px;border-top:1px solid var(--border);font-size:13px;color:var(--subtle)}
@media(max-width:680px){header{padding:16px 0}main{padding-top:28px}.hero{grid-template-columns:1fr;gap:28px}ol{grid-template-columns:1fr}ol li{border-right:none;border-bottom:1px solid var(--border);padding:20px}ol li:last-child{border-bottom:none}header,main,footer{width:calc(100% - 32px)}}
@media(prefers-reduced-motion:reduce){a{transition:none}}
${visitorDemoStyles}
body{background:#fafbfc;color:#172438}
header strong::before{display:none}
header strong{font-size:24px;letter-spacing:-.045em}
.hero{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6%;align-items:start}
.hero-intro{padding-top:clamp(20px,6vh,72px)}
.hero-intro::before{content:"个人学习工作台";display:block;color:#385778;font-size:14px;font-weight:600;letter-spacing:.14em;margin-bottom:24px}
h1{font-size:clamp(28px,3.65vw,48px);line-height:1.35;letter-spacing:-.035em}
h1 span{color:#254e7e}
.hero-lead{max-width:26em}
.primary,.secondary-link,nav a.nav-login{border-radius:5px}
.note{color:#586574;max-width:34em}
.sample{border:1px solid #d2dae3;border-top:3px solid #234c76;box-shadow:none;background:white;border-radius:5px;padding:24px}
.visitor-demo h3{display:flex;align-items:center;justify-content:space-between}
.visitor-demo h3::after{content:"练习示例";font:500 12px var(--sans);color:#486078}
.visitor-demo .demo-points,.visitor-demo .demo-feedback{border:0;border-left:2px solid #b5c5d7;border-radius:0;background:#f4f7fa}
.study-method{margin-top:56px;padding-top:32px}
.steps-label{color:#526882;font-size:13px}
.study-method ol{grid-template-columns:repeat(4,1fr);border-radius:0;background:none;border-inline:0}
.study-method li{display:block;padding:20px;border:0;border-left:1px solid var(--border)}
.study-method li:first-child{border:0}
.step-index{display:block;margin-bottom:14px;font-size:16px}
@media(max-width:900px){.actions{gap:8px}.actions a{padding:0 12px;font-size:14px}.study-method ol{grid-template-columns:1fr 1fr}}
@media(max-width:680px){
header,main,footer{width:calc(100% - 32px)}
header{gap:10px;flex-wrap:wrap}
header strong{font-size:18px}
nav{gap:4px}nav a,nav a.nav-login{font-size:12px;padding:11px 5px;min-width:44px;text-align:center}
.hero{grid-template-columns:1fr;gap:32px}
.hero-intro{padding:0}
h1{font-size:clamp(28px,8.9vw,40px)}
.sample{padding:18px}
.study-method ol{grid-template-columns:1fr}
.study-method li{border-left:0;border-top:1px solid var(--border);padding:16px 0}
}
</style></head><body><header><strong>UNNCStudy</strong><nav aria-label="访客导航"><a href="#how-it-works">如何使用</a><a class="nav-login" href="/auth/login">登录</a><a href="/hub">UNNC 工具箱</a></nav></header><main><section class="hero" aria-labelledby="welcome-title"><div class="hero-intro"><h1 id="welcome-title">从一份课件开始，<br><span>合上讲义，试着讲一遍。</span></h1><p class="hero-lead">按课程整理资料，用自己的话回答课件里的问题。对照批改报告，找出下次要复习的知识点。</p><div class="actions"><a class="primary" href="/auth/register">内测注册</a><a class="secondary-link" href="/auth/login">登录继续</a></div><p class="note">内测注册需先验证 @nottingham.edu.cn 学校邮箱，再凭内测注册密码完成开通。</p></div>${visitorDemoMarkup}</section><section class="study-method" aria-labelledby="steps-title"><div id="how-it-works"><span class="steps-label">学习方法</span><h2 id="steps-title">从整理讲义到查漏补缺</h2><ol><li><span class="step-index" aria-hidden="true">一</span><h3>建一门课</h3><p>登录后打开“课程与资料”，填写课程名称与代码。</p></li><li><span class="step-index" aria-hidden="true">二</span><h3>上传并归档</h3><p>选择课件并核对归属；归档后可随时找回原件与原文。</p></li><li><span class="step-index" aria-hidden="true">三</span><h3>开始回忆练习</h3><p>从课件进入回忆练习，按提示生成题目并独立作答。</p></li><li><span class="step-index" aria-hidden="true">四</span><h3>查看同轮报告</h3><p>保存作答后发起 AI 批改，完整保留原答、遗漏要点与复习建议。</p></li></ol><details><summary>资料与练习如何保存？</summary><p>课程、资料和练习按账号独立保存。上传内容、题目和作答会按操作交给 ${provider ?? "AI 服务"} 用于识别、出题和检查。内容仅本人可见，管理员查看会留记录。未收到保存确认时，不要把等待中的内容视为已保存。</p></details></div></section></main><footer>UNNCStudy · 登录后只展示你的课程与学习记录。</footer><script nonce="${nonce}">${visitorDemoScript}</script></body></html>`;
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
