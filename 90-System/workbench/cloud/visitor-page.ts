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
*{box-sizing:border-box}body{margin:0;background:#f7f5ef;color:#273138;font:16px/1.7 system-ui,-apple-system,sans-serif}a{color:#30529c;text-underline-offset:4px}a:focus-visible,summary:focus-visible{outline:3px solid #4166b0;outline-offset:5px}header,main,footer{width:min(1050px,calc(100% - 40px));margin:auto}header{padding:26px 0;display:flex;justify-content:space-between;gap:20px;align-items:center}header strong{letter-spacing:.04em}nav{display:flex;gap:22px;flex-wrap:wrap}main{padding:50px 0 32px}.hero{display:grid;grid-template-columns:1.15fr 1fr;gap:60px;align-items:center}h1,h2,h3{font-family:ui-serif,"Songti SC","STSong",Georgia,serif;font-weight:600;line-height:1.35}h1{font-size:clamp(34px,5vw,54px);margin:12px 0 24px}h2{font-size:26px}p{color:#61707c}.eyebrow{font-size:13px;color:#30529c}.actions{display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin:28px 0 12px}.primary{display:inline-block;background:#30529c;color:white;padding:11px 22px;border-radius:8px;text-decoration:none}.note{font-size:13px}.sample{padding:28px;background:#fff;border:1px solid #e3e1d9;border-radius:12px}.sample-label{display:block;color:#61707c;font-size:12px;border-bottom:1px solid #e3e1d9;padding-bottom:14px}.sample h3{font-size:23px;margin-bottom:12px}.sample p{font-size:14px}.sample strong{color:#273138}.sample-answer{border-left:3px solid #30529c;padding-left:16px}#how-it-works{margin-top:64px;border-top:1px solid #e3e1d9;padding-top:28px}ol{list-style:none;counter-reset:step;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:26px}li{counter-increment:step}li:before{content:"0" counter(step);font-size:13px;color:#30529c}li h3{margin:10px 0;font-size:20px}li p{font-size:14px}details{border-top:1px solid #e3e1d9;padding-top:20px;margin-top:28px}summary{cursor:pointer;color:#30529c}footer{padding:28px 0 40px;border-top:1px solid #e3e1d9;font-size:13px;color:#61707c}@media(max-width:680px){main{padding-top:24px}.hero{grid-template-columns:1fr;gap:30px}ol{grid-template-columns:1fr 1fr;gap:20px}.sample{padding:22px}header{align-items:flex-start}nav{gap:12px}#how-it-works{margin-top:38px}}@media(max-width:350px){ol{grid-template-columns:1fr}header,main,footer{width:calc(100% - 32px)}}
${visitorDemoStyles}</style></head><body><header><strong>UNNCStudy</strong><nav aria-label="访客导航"><a href="#how-it-works">如何使用</a><a href="/auth/login">登录</a></nav></header><main><section class="hero" aria-labelledby="welcome-title"><div><span class="eyebrow">你的课程学习空间</span><h1 id="welcome-title">从一份课件开始，<br>把学过的变成会的。</h1><p>归档课程资料，找回原件；准备好后，用回忆练习检查理解，再从报告里找到遗漏。</p><div class="actions"><a class="primary" href="/auth/register">内测注册</a><a href="/auth/login">已有账号，登录继续</a></div><p class="note">注册需要内测注册密码。没有密码时，请先向邀请你的人确认。</p></div>${visitorDemoMarkup}</section><section id="how-it-works" aria-labelledby="steps-title"><h2 id="steps-title">第一次使用，走这四步</h2><ol><li><h3>建一门课</h3><p>登录后打开“课程与资料”，填写课程名称。</p></li><li><h3>上传并归档</h3><p>选择课件，核对归属。出题默认可选；归档后可找回原件。</p></li><li><h3>开始回忆练习</h3><p>从这份资料进入练习。没有题目时，先按提示生成回忆题。</p></li><li><h3>查看同轮报告</h3><p>全部有效作答并确认保存后再批改，保留原答与反馈。</p></li></ol><details><summary>资料与练习如何保存？</summary><p>课程、资料和练习按账号独立保存。上传内容、题目和作答会按操作交给 ${provider ?? "未确认的 AI 服务商"} 用于识别、出题和检查。内容仅本人可见，管理员查看会留记录。未收到保存确认时，不要把等待中的内容视为已保存。</p></details></section></main><footer>UNNCStudy · 登录后只展示你的课程与学习记录。</footer><script nonce="${nonce}">${visitorDemoScript}</script></body></html>`;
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
