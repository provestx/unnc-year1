// Self-contained preset illustration. No account, storage, form or network access.
export const visitorDemoStyles = `
.visitor-demo button{font:inherit;cursor:pointer;border:1px solid #cbd2df;border-radius:6px;background:#fff;color:#30529c;padding:2px 6px;font-size:12px;line-height:1.4}
.visitor-demo button:hover{background:#f0f3f9}.visitor-demo button:focus-visible{outline:3px solid #4166b0;outline-offset:3px}
.visitor-demo .demo-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.visitor-demo .demo-heading h3{margin:20px 0 12px}.visitor-demo .demo-state{font-size:12px;color:#61707c}
.visitor-demo .demo-body{display:grid;margin:14px 0}.visitor-demo .demo-body>div{grid-area:1/1}.visitor-demo .demo-answer{border-left:3px solid #30529c;padding-left:16px}
.visitor-demo .demo-answer p{margin:0 0 16px}.visitor-demo .demo-answer p:last-child{margin-bottom:0}
.visitor-demo .demo-reserve{display:grid}.visitor-demo .demo-reserve>span{grid-area:1/1;overflow-wrap:anywhere}
.visitor-demo .demo-reserve .demo-measure{visibility:hidden;pointer-events:none}
.visitor-demo [data-typing="true"]:after{content:"";display:inline-block;width:2px;height:1em;margin-left:2px;vertical-align:-.1em;background:#30529c}
.visitor-demo .demo-hint{border-radius:7px;background:#f5f6fa;padding:12px 14px}
.visitor-demo .demo-hint p{margin:8px 0 0;font-size:13px}
.visitor-demo .demo-body>[hidden]{display:block;visibility:hidden}
.visitor-demo .demo-row{display:flex;justify-content:space-between;align-items:center;gap:6px}.visitor-demo .demo-controls{display:inline-flex;gap:6px}
.visitor-demo .demo-controls[hidden]{display:none}
.visitor-demo p.note{margin-bottom:0}
.visitor-demo .demo-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;

export const visitorDemoMarkup = `<aside class="sample visitor-demo" aria-label="学习流程演示">
<span class="sample-label">预设演示 · 非实时 AI</span>
<div class="demo-heading"><h3>微积分 · 导数</h3><span class="demo-state" role="status" aria-live="polite">完整示例</span></div>
<p><span class="demo-row"><strong>回忆题</strong><button type="button" data-demo-hint aria-expanded="false" aria-controls="visitor-demo-hint" hidden>要点提示</button></span>用自己的话解释：导数描述了什么？</p>
<div class="demo-body"><div class="demo-answer">
<p><span class="demo-row"><strong>示例作答</strong><span class="demo-controls" hidden><button type="button" data-demo-replay>重播</button><button type="button" data-demo-skip>跳过动画</button></span></span><span class="demo-sr">函数在某一点附近的变化速度。</span><span class="demo-reserve" aria-hidden="true"><span class="demo-measure">函数在某一点附近的变化速度。</span><span data-demo-answer>函数在某一点附近的变化速度。</span></span></p>
<p><strong>示例反馈</strong><br><span class="demo-sr">还可以补充：导数是平均变化率在区间趋近于零时的极限。</span><span class="demo-reserve" aria-hidden="true"><span class="demo-measure">还可以补充：导数是平均变化率在区间趋近于零时的极限。</span><span data-demo-feedback>还可以补充：导数是平均变化率在区间趋近于零时的极限。</span></span></p>
</div>
<div id="visitor-demo-hint" class="demo-hint" hidden><strong>追问示例 · 理解要点</strong><p>从两点间的平均变化率出发，让区间趋近于零。</p><p>看过要点后，用自己的话补答。</p></div></div>
<p class="note">仅预设内容，不提交、不上传、不调用模型。</p>
</aside>`;

// Kept as plain browser code so it can be embedded under the page's CSP nonce.
export const visitorDemoScript = String.raw`(() => {
  const root = document.querySelector('.visitor-demo');
  if (!root) return;
  const answer = root.querySelector('[data-demo-answer]');
  const feedback = root.querySelector('[data-demo-feedback]');
  const status = root.querySelector('.demo-state');
  const hint = root.querySelector('[data-demo-hint]');
  const hintCopy = root.querySelector('.demo-hint');
  const answerPanel = root.querySelector('.demo-answer');
  const replay = root.querySelector('[data-demo-replay]');
  const skip = root.querySelector('[data-demo-skip]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const answerText = answer.textContent;
  const feedbackParts = ['还可以补充：', '导数是平均变化率', '在区间趋近于零时的极限。'];
  const steps = [];
  for (let i = 1; i <= answerText.length; i++) {
    steps.push({ stage: 'answer', text: answerText.slice(0, i), delay: i % 5 === 0 ? 190 : 85 });
  }
  feedbackParts.forEach((part, i) => steps.push({ stage: 'feedback', text: feedbackParts.slice(0, i + 1).join(''), delay: i === 0 ? 650 : 420 }));
  let timer = null, index = 0, running = false, inView = false, disposed = false, hintOpen = false, pagePaused = false;
  const stopTimer = () => { clearTimeout(timer); timer = null; };
  const closeHint = () => {
    hintOpen = false; hintCopy.hidden = true; answerPanel.hidden = false;
    hint.setAttribute('aria-expanded', 'false'); hint.textContent = '要点提示';
  };
  const complete = () => {
    closeHint();
    stopTimer(); running = false; index = steps.length;
    answer.textContent = answerText; feedback.textContent = feedbackParts.join('');
    answer.dataset.typing = 'false'; feedback.dataset.typing = 'false';
    status.textContent = '演示完成';
  };
  const schedule = () => {
    if (disposed || pagePaused || !running || timer !== null || document.hidden || !inView || hintOpen) return;
    const step = steps[index];
    if (!step) { complete(); return; }
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !root.isConnected) { cleanup(); return; }
      const target = step.stage === 'answer' ? answer : feedback;
      target.textContent = step.text;
      answer.dataset.typing = String(step.stage === 'answer');
      feedback.dataset.typing = String(step.stage === 'feedback');
      if (step.stage === 'feedback' && steps[index - 1]?.stage !== 'feedback') status.textContent = '正在演示反馈';
      index++;
      schedule();
    }, step.delay);
  };
  const start = () => {
    stopTimer(); closeHint();
    if (motion.matches) { complete(); return; }
    index = 0; running = true;
    answer.textContent = ''; feedback.textContent = '';
    answer.dataset.typing = 'true'; feedback.dataset.typing = 'false';
    status.textContent = '正在演示作答';
    schedule();
  };
  const toggleHint = () => {
    hintOpen = !hintOpen; stopTimer();
    hint.setAttribute('aria-expanded', String(hintOpen)); hintCopy.hidden = !hintOpen; answerPanel.hidden = hintOpen;
    hint.textContent = hintOpen ? '返回作答' : '要点提示';
    status.textContent = hintOpen ? '要点提示' : !running ? '演示完成' : index < answerText.length ? '正在演示作答' : '正在演示反馈';
    schedule();
  };
  const visibility = () => { stopTimer(); schedule(); };
  const changedMotion = () => { if (motion.matches) complete(); };
  const pageHide = (event) => { pagePaused = true; if (event.persisted) stopTimer(); else cleanup(); };
  const pageShow = () => { pagePaused = false; schedule(); };
  const observer = new IntersectionObserver((entries) => {
    inView = entries[0].isIntersecting;
    stopTimer(); schedule();
  });
  const removed = new MutationObserver(() => { if (!root.isConnected) cleanup(); });
  function cleanup() {
    if (disposed) return;
    disposed = true; running = false; stopTimer();
    observer.disconnect(); removed.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', pageHide); window.removeEventListener('pageshow', pageShow);
    motion.removeEventListener('change', changedMotion);
    replay.removeEventListener('click', start); skip.removeEventListener('click', complete); hint.removeEventListener('click', toggleHint);
  }
  closeHint(); hint.hidden = false;
  root.querySelector('.demo-controls').hidden = false;
  replay.addEventListener('click', start); skip.addEventListener('click', complete); hint.addEventListener('click', toggleHint);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', pageHide); window.addEventListener('pageshow', pageShow);
  motion.addEventListener('change', changedMotion);
  observer.observe(root); removed.observe(document.body, { childList: true, subtree: true });
  start();
})();`;
