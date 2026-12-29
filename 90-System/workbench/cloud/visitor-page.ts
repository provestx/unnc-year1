import { primaryOrigin } from "../lib/study-sites.mjs";
import {
  visitorDemoMarkup,
  visitorDemoScript,
  visitorDemoStyles,
} from "./visitor-demo";

// Public introduction only. Never reads account data or creates a form token.
export function visitorPage(
  head = false,
  provider: "DeepSeek" | "OpenAI" | null = "DeepSeek",
  legacy = false,
) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SaliStudy · 从课件到理解</title><style>
*{box-sizing:border-box}
:root{--bg:#faf8f1;--rail:#faf8f1;--surface:#fdfdfb;--tint:#f3eee2;--ink:#152f47;--muted:#5b687c;--subtle:#828ea0;--accent:#183d5b;--accent-hover:#1b3c63;--forest:#2d5c57;--border:#d4d3c9;--border-strong:#c8d1de;--ring:#183d5b;--serif:"Songti SC","STSong","Noto Serif SC","Source Han Serif SC","Georgia","Times New Roman",serif;--sans:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif}
body{margin:0;min-height:100svh;background:var(--bg);color:var(--ink);font:16px/1.68 var(--sans);-webkit-font-smoothing:antialiased}
a{color:var(--forest);text-underline-offset:4px;transition:color 140ms ease,background-color 140ms ease,border-color 140ms ease}
a:focus-visible,summary:focus-visible{outline:2px solid var(--ring);outline-offset:3px;border-radius:4px}
header,main,footer{width:min(1140px,calc(100% - 48px));margin:auto}
header{padding:22px 0;display:flex;justify-content:space-between;gap:20px;align-items:center;border-bottom:1px solid var(--border)}
header strong{display:inline-flex;align-items:center;gap:10px;font-family:var(--serif);font-size:19px;font-weight:700;letter-spacing:-0.01em;color:var(--ink)}
header strong::before{content:"S";display:inline-grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--accent);color:#fdfdfb;font-family:var(--serif);font-size:14px;font-weight:700}
nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
nav a{font-size:14px;font-weight:500;color:var(--muted);text-decoration:none;padding:7px 12px;border-radius:8px}
nav a:hover{color:var(--ink);background:rgba(36,31,27,0.05)}
nav a.nav-login{padding:7px 16px;border-radius:8px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-weight:550}
nav a.nav-login:hover{border-color:var(--ink);background:var(--tint)}
main{padding:clamp(40px,7vh,76px) 0 56px}
.hero{display:grid;grid-template-columns:1.05fr 1fr;gap:clamp(36px,5.5vw,64px);align-items:center}
.hero-intro{min-width:0}
h1,h2,h3{font-family:var(--serif);font-weight:700;letter-spacing:-0.015em;color:var(--ink)}
h1{font-size:clamp(36px,4.3vw,52px);line-height:1.2;margin:0 0 22px}
.hero-lead{max-width:44ch;margin:0;font-size:clamp(15.5px,1.35vw,17px);line-height:1.78;color:var(--muted)}
.hero-values{list-style:none;padding:16px 0 0;margin:20px 0 0;border-top:1px solid var(--border);display:grid;gap:10px;max-width:44ch}
.hero-values li{padding:0;border:0;font-size:14px;color:var(--ink);display:flex;gap:10px;align-items:baseline}
.hero-values li b{font-family:var(--serif);color:var(--accent);font-size:13px;font-weight:700;flex-shrink:0}
.actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:28px 0 16px}
.primary{display:inline-flex;align-items:center;justify-content:center;min-height:46px;background:var(--accent);color:#fffdf9;padding:0 26px;border-radius:8px;font-size:14.5px;font-weight:600;text-decoration:none;border:1px solid var(--accent);box-shadow:0 2px 6px rgba(184,80,50,0.2)}
.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover);color:#fffdf9}
.secondary-link{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 20px;border-radius:8px;border:1px solid var(--border-strong);background:var(--surface);color:var(--ink);font-size:14.5px;font-weight:500;text-decoration:none}
.secondary-link:hover{border-color:var(--ink);background:var(--tint);color:var(--ink)}
.note{font-size:13px;color:var(--muted);margin:0;max-width:46ch;line-height:1.65}
.sample{width:100%;min-width:0;padding:clamp(18px,2.5vw,30px);background:var(--surface);border-block:3px double var(--ink)}
#how-it-works{margin-top:clamp(36px,6vh,60px);padding-top:26px;border-top:1px solid var(--border)}
#how-it-works h2{font-size:clamp(23px,2.6vw,29px);margin:0 0 16px}
ol{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:36px}
ol li{padding:20px 0;border-top:1px solid var(--border);display:grid;grid-template-columns:36px minmax(0,1fr);gap:0 12px;align-items:start}
.step-index{grid-row:1 / span 2;color:#924525;font:italic 24px/1.1 Georgia,serif}
ol li h3{margin:0 0 6px;font-size:17.5px}
ol li p{margin:0;font-size:14px;line-height:1.72;color:var(--muted)}
details{margin-top:12px;padding:16px 0;border-top:1px solid var(--border)}
summary{cursor:pointer;font-size:14.5px;font-weight:600;color:var(--ink);padding:2px 0}
details p{margin:10px 0 0;max-width:68ch;font-size:14px;line-height:1.75;color:var(--muted)}
footer{padding:26px 0 42px;border-top:1px solid var(--border);font-size:13px;color:var(--subtle)}
.mobile-shortcuts{display:none}
@media(max-width:680px){.hero-values{margin-top:8px;gap:7px}.note{max-width:100%}header{padding:10px 0;gap:12px}header nav a:not(.nav-login){display:none}nav a.nav-login{display:inline-flex;align-items:center;min-height:44px}.mobile-shortcuts{display:flex;gap:20px;flex-wrap:wrap;margin-top:12px}.mobile-shortcuts a{display:inline-flex;align-items:center;min-height:44px;padding:0;color:var(--forest);text-decoration:underline}.actions{margin:20px 0 12px;gap:10px}.secondary-link,.primary{padding-inline:14px;font-size:14px}main{padding-top:24px}.hero{grid-template-columns:1fr;gap:28px}ol{grid-template-columns:1fr}ol li{padding:16px 0}header,main,footer{width:calc(100% - 32px)}}
@media(prefers-reduced-motion:reduce){a{transition:none}}
${visitorDemoStyles}</style></head><body><header><strong>SaliStudy</strong><nav aria-label="访客导航"><a href="/hub">UNNC 工具箱</a><a href="#how-it-works">如何使用</a><a class="nav-login" href="/auth/login">登录</a></nav></header><main><section class="hero" aria-labelledby="welcome-title"><div class="hero-intro"><h1 id="welcome-title">从一份课件开始，<br>把学过的变成会的。</h1><p class="hero-lead">按课程整理课件，用自己的话回答问题，再对照批改报告补上遗漏的知识点。</p><nav class="mobile-shortcuts" aria-label="了解网站"><a href="/hub">UNNC 工具箱</a><a href="#how-it-works">如何使用</a></nav><ul class="hero-values"><li><b>01</b><span>按课程保存原件，随时回看讲义和笔记。</span></li><li><b>02</b><span>合上课件答几道题，找出还有疑问的地方。</span></li><li><b>03</b><span>对照原答和 AI 反馈，安排下一次复习。</span></li></ul><div class="actions"><a class="primary" href="/auth/register">内测注册</a><a class="secondary-link" href="/auth/login">已有账号，登录继续</a></div><p class="note">注册需验证 @nottingham.edu.cn 学校邮箱，并输入内测注册密码。</p></div>${visitorDemoMarkup}</section><section id="how-it-works" aria-labelledby="steps-title"><h2 id="steps-title">四步跑通一轮课程学习</h2><ol><li><span class="step-index" aria-hidden="true">一</span><h3>建一门课</h3><p>登录后打开“课程与资料”，填写课程名称与代码。</p></li><li><span class="step-index" aria-hidden="true">二</span><h3>上传并归档</h3><p>选择课件并核对归属；归档后可随时找回原件与原文。</p></li><li><span class="step-index" aria-hidden="true">三</span><h3>开始回忆练习</h3><p>从课件进入回忆练习，按提示生成题目并独立作答。</p></li><li><span class="step-index" aria-hidden="true">四</span><h3>查看同轮报告</h3><p>保存作答后发起 AI 批改，完整保留原答、遗漏要点与复习建议。</p></li></ol><details><summary>资料与练习如何保存？</summary><p>课程、资料和练习按账号独立保存。上传内容、题目和作答会按操作交给 ${provider ?? "AI 服务"} 用于识别、出题和检查。内容仅本人可见，管理员查看会留记录。未收到保存确认时，不要把等待中的内容视为已保存。</p></details></section></main><footer>${legacy ? `UNNCStudy 已更名为 SaliStudy。<a href="${primaryOrigin}/" rel="noreferrer">前往 salistudy.com</a> 需重新登录。原有草稿和旧链接请在本站处理。<br>` : ""}SaliStudy · 登录后只展示你的课程与学习记录。</footer><script nonce="${nonce}">${visitorDemoScript}</script></body></html>`;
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
