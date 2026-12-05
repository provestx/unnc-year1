// Preset illustration only. No account, storage, form or network access.
export const visitorDemoStyles = `
.visitor-demo h3{margin:0 0 16px;font-family:"Songti SC","STSong","Noto Serif SC","Georgia",serif;font-size:19px;font-weight:700;letter-spacing:-0.01em;color:#1a2230}
.visitor-demo h4{font:600 12.5px/1.45 ui-sans-serif,system-ui,-apple-system,sans-serif;margin:0 0 8px;color:#1a2230;letter-spacing:0.02em}
.visitor-demo h5{font:500 12px/1.45 ui-sans-serif,system-ui,-apple-system,sans-serif;margin:10px 0 4px;color:#5b687c}
.visitor-demo p{margin:0;font-size:14px;line-height:1.72;color:#384457}
.visitor-demo section+section{margin-top:16px;padding-top:14px;border-top:1px solid #e6ebf2}
.visitor-demo .demo-answer{border-left:2.5px solid #254e7e;padding:2px 0 2px 14px;border-top:0;padding-top:2px}
.visitor-demo .demo-points{background:#f5f3ed;border:1px solid #e3dfd5;border-radius:8px;padding:12px 14px}
.visitor-demo .demo-points p{color:#1a2230}
.visitor-demo .demo-points p+p,.visitor-demo .demo-feedback p+p{margin-top:8px}
.visitor-demo .demo-feedback{background:#edf3fa;border:1px solid #c8d8ec;border-radius:8px;padding:12px 14px}
.visitor-demo .demo-source{margin:0 0 10px;font-size:13px;color:#5b687c;overflow-wrap:anywhere}
.visitor-demo .demo-source strong{font-size:14.5px;font-weight:650;color:#254e7e}
.visitor-demo .demo-reserve{display:grid;position:relative}.visitor-demo .demo-reserve>span{grid-area:1/1;overflow-wrap:anywhere}
.visitor-demo .demo-copy{color:#828ea0}.visitor-demo .demo-ink{color:#1a2230;pointer-events:none}
.visitor-demo[data-animating] .demo-copy{opacity:0}
@media(prefers-reduced-motion:reduce){.visitor-demo[data-animating] .demo-copy{opacity:1}}
.visitor-demo [data-typing="true"]:after{content:"";position:absolute;display:inline-block;width:2px;height:1em;margin:5px 0 0 2px;background:#254e7e}
`;

// Complete copy reserves layout and remains available without the animation.
function animatedCopy(text: string, mode: "answer" | "feedback") {
  return `<span class="demo-reserve"><span class="demo-copy">${text}</span><span class="demo-ink" data-demo-${mode} aria-hidden="true"></span></span>`;
}

export const visitorDemoMarkup = `<aside class="sample visitor-demo" aria-label="学习示例">
<h3>微积分 · 导数</h3>
<section class="demo-question" aria-labelledby="demo-question-title"><p class="demo-source">示例课件：<strong>导数与变化率</strong></p><h4 id="demo-question-title">回忆题</h4><p>用自己的话解释：导数描述了什么？<br>试着举一个简单例子。</p></section>
<section class="demo-answer" aria-labelledby="demo-answer-title"><h4 id="demo-answer-title">示例作答</h4>
<h5>概念理解</h5><p>${animatedCopy("导数描述函数在某一点的瞬时变化率，也可以理解为曲线在该点的切线斜率。", "answer")}</p>
<h5>简短例子</h5><p>${animatedCopy("例如 f(x) = x²，在 x = 2 处，导数是 4：x 增加很小的一点时，函数值约增加它的 4 倍。", "answer")}</p></section>
<section class="demo-points" aria-labelledby="demo-points-title"><h4 id="demo-points-title">要点提示</h4><p>先比较两点间的平均变化率，再让这两点无限接近。</p><p>极限存在时，它就是该点的导数；正负表示变化方向，绝对值表示快慢。</p></section>
<section class="demo-feedback" aria-labelledby="demo-feedback-title"><h4 id="demo-feedback-title">示例反馈</h4>
<p>${animatedCopy("你把变化快慢和切线斜率联系起来了，例子也说明了导数的局部含义。", "feedback")}</p>
<p>${animatedCopy("还可以补充：导数是平均变化率在区间趋近于零时的极限，这个极限需要存在。", "feedback")}</p></section>
</aside>`;

// Embedded under the visitor page's CSP nonce. One finite animation per visit.
export const visitorDemoScript = String.raw`(() => {
  const root = document.querySelector('.visitor-demo');
  if (!root) return;
  const overlays = [...root.querySelectorAll('.demo-ink')];
  overlays.forEach((target) => { target.textContent = ''; target.dataset.typing = 'false'; });
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const steps = [];
  overlays.forEach((target) => {
    const text = target.previousElementSibling.textContent;
    const size = target.hasAttribute('data-demo-answer') ? 1 : 10;
    for (let n = size; n < text.length + size; n += size) {
      steps.push({ target, text: text.slice(0, n), delay: size === 1 ? (n % 10 === 0 ? 115 : 35) : 160 });
    }
  });
  let timer = null, index = 0, inView = false, disposed = false, pagePaused = false;
  const stopTimer = () => { clearTimeout(timer); timer = null; };
  const complete = () => {
    stopTimer(); index = steps.length;
    overlays.forEach((target) => {
      target.textContent = target.previousElementSibling.textContent;
      target.dataset.typing = 'false';
    });
  };
  const schedule = () => {
    if (disposed || pagePaused || timer !== null || document.hidden || !inView || index === steps.length) return;
    const step = steps[index];
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !root.isConnected) { cleanup(); return; }
      overlays.forEach((target) => { target.dataset.typing = 'false'; });
      step.target.textContent = step.text;
      step.target.dataset.typing = 'true';
      index++;
      if (index === steps.length) { complete(); cleanup(); }
      else schedule();
    }, step.delay);
  };
  const visibility = () => { stopTimer(); schedule(); };
  const changedMotion = () => { if (motion.matches) { complete(); cleanup(); } };
  const pageHide = (event) => { pagePaused = true; if (event.persisted) stopTimer(); else cleanup(); };
  const pageShow = () => { pagePaused = false; schedule(); };
  const observer = new IntersectionObserver((entries) => {
    inView = entries[0].isIntersecting;
    stopTimer(); schedule();
  });
  const removed = new MutationObserver(() => { if (!root.isConnected) cleanup(); });
  function cleanup() {
    if (disposed) return;
    disposed = true; stopTimer(); observer.disconnect(); removed.disconnect();
    root.removeAttribute('data-animating');
    overlays.forEach((target) => { target.dataset.typing = 'false'; });
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', pageHide); window.removeEventListener('pageshow', pageShow);
    motion.removeEventListener('change', changedMotion);
  }
  if (motion.matches) { complete(); cleanup(); return; }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', pageHide); window.addEventListener('pageshow', pageShow);
  motion.addEventListener('change', changedMotion);
  observer.observe(root); removed.observe(document.body, { childList: true, subtree: true });
  root.setAttribute('data-animating', '');
})();`;
