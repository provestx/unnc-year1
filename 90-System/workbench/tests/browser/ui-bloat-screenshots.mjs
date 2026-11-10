// Synthetic before/after screenshots for UI bloat layout copy. No Worker, D1, or model.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const out = process.env.BROWSER_EVIDENCE_DIR || "/opt/cursor/artifacts";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-ui-bloat-"));
const require = createRequire(path.join(app, "package.json"));
const { chromium } = require("playwright");

fs.mkdirSync(out, { recursive: true });
const css = [
  "app/globals.css",
  "app/practice-workspace.css",
  "app/course-workspace.css",
  "app/intake/processing-queue.css",
  "app/intake/intake.css",
  "app/intake/upload-entry.css",
  "app/materials/material-understanding.css",
  "app/material-directory.css",
]
  .map((file) => fs.readFileSync(path.join(app, file), "utf8"))
  .join("\n");

function page(title, body) {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
:root { --primary:#1e3a8a; --primary-foreground:#fff; --border:#d7dce2; --card:#fff; --muted:#f4f6f8; --muted-foreground:#556477; --foreground:#17212b; --ui-content-max:1040px; --ui-card-radius:12px; --shadow-paper:0 2px 8px #17233d0f; }
body { margin:0; font:16px/1.6 system-ui,sans-serif; background:#f7f8fa; color:var(--foreground); }
.shot { max-width:1040px; margin:0 auto; padding:20px; }
${css}
</style></head><body><div class="shot paper-workbench">${body}</div></body></html>`;
}

const pages = {
  "recall-before": page(
    "recall-before",
    `<div class="workspace practice-page"><section class="practice-material-picker">
      <label>课程<select><option>合成课程-回忆</option></select></label>
      <label>练习课件<select><option>合成课件-B.pdf</option></select></label>
      <label>搜索练习课件<input value="" placeholder="输入课件名称或文件名"></label>
      <div class="practice-preferred-source"><button>用最近可用资料开始：合成课件-A.pdf</button></div>
    </section>
    <section class="private-learning-panel"><h3>选择本轮题目</h3>
    <fieldset class="learning-question-picker"><legend>回忆练习 · 选择题目（最多 20 题）</legend>
    <div>${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<label style="display:block"><input type="checkbox" ${n <= 3 ? "checked" : ""}> 第 ${n} 题：合成题干 ${n}</label>`).join("")}</div>
    <button>开始个人练习</button></fieldset></section></div>`,
  ),
  "recall-after": page(
    "recall-after",
    `<div class="workspace practice-page"><section class="practice-material-picker">
      <p class="practice-current-course">当前课程：合成课程-回忆</p>
      <p class="practice-current-source">当前资料：合成课件-B.pdf · <button type="button">更换</button></p>
    </section>
    <section class="private-learning-panel"><h3>选择本轮题目</h3>
    <fieldset class="learning-question-picker"><legend>回忆练习 · 选择题目（最多 20 题）</legend>
    <div class="learning-round-options"><button>快速 3 题</button><button>标准 5 题</button></div>
    <button class="learning-start-practice">开始个人练习</button>
    <details class="learning-question-list"><summary>已选 3 题 · 查看题目</summary>
    <div>${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<label style="display:block"><input type="checkbox" ${n <= 3 ? "checked" : ""}> 第 ${n} 题：合成题干 ${n}</label>`).join("")}</div>
    </details></fieldset></section></div>`,
  ),
  "queue-before": page(
    "queue-before",
    `<section class="processing-queue"><div class="processing-groups">
    <section class="processing-group" data-group="attention"><header class="processing-group-heading"><h2>需要你处理 <span>1</span></h2></header>
    <ul class="processing-list"><li class="processing-item" data-state="failed"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成失败.pdf</h3><span class="processing-state">处理失败</span></div>
      <p class="processing-item-note">处理未完成。可以更新状态，或移除此条待处理记录。</p>
      <div class="processing-item-actions"><button>重新处理</button><button>查看处理状态</button></div>
      <details class="processing-item-details"><summary>处理详情</summary><small class="processing-code">状态代码：UNSAFE_OUTPUT</small></details>
    </div></li></ul></section>
    <section class="processing-group" data-group="ready"><header class="processing-group-heading"><h2>已归档，可以继续学习 <span>2</span></h2><p>查看课程资料，或进入练习页检查题目与生成选项。</p></header>
    <ul class="processing-list">
    <li class="processing-item" data-state="archived"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成归档-1.pdf</h3><span class="processing-state">已归档</span></div>
      <p class="processing-course">合成课程</p><p class="processing-item-note">资料已归档。</p>
      <p class="processing-review-reminder">原件已按提交时的课程归档，可查看详情与原件。</p>
    </div></li>
    <li class="processing-item" data-state="archived"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成归档-2.pdf</h3><span class="processing-state">已归档</span></div>
      <p class="processing-item-note">资料已归档。</p>
    </div></li>
    </ul></section></div></section>`,
  ),
  "queue-after": page(
    "queue-after",
    `<section class="processing-queue"><div class="processing-groups">
    <details class="processing-group" data-group="attention" open><summary class="processing-group-heading"><h2>需要你处理 <span>1</span></h2></summary>
    <ul class="processing-list"><li class="processing-item" data-state="failed"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成失败.pdf</h3><span class="processing-state">处理失败</span></div>
      <p class="processing-item-note">处理未完成。可以更新状态，或移除此条待处理记录。</p>
      <div class="processing-item-actions"><button>重新处理</button><button>查看处理状态</button></div>
      <details class="processing-item-details" open><summary>处理详情</summary><small class="processing-code">状态代码：UNSAFE_OUTPUT</small></details>
    </div></li></ul></details>
    <details class="processing-group" data-group="ready" open><summary class="processing-group-heading"><h2>已归档，可以继续学习 <span>2</span></h2></summary>
    <ul class="processing-list">
    <li class="processing-item processing-item-compact" data-state="archived"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成归档-1.pdf</h3><span class="processing-state">已归档</span></div>
      <p class="processing-compact-line">已归档 · <button>查看原件</button></p>
      <details class="processing-item-details"><summary>归档详情与管理</summary><p>资料已归档。</p></details>
    </div></li>
    <li class="processing-item" data-state="archived"><div class="processing-item-body">
      <div class="processing-item-heading"><h3>合成归档-AI.pdf</h3><span class="processing-state">AI 待核对</span></div>
      <p class="processing-review-reminder">AI 整理内容尚待人工核对，可查看归档详情与原件。</p>
    </div></li>
    </ul></details></div></section>`,
  ),
  "upload-before": page(
    "upload-before",
    `<section class="intake-panel"><h2>上传资料</h2>
    <p class="intake-help upload-privacy-note">上传内容会交给 OpenAI 识别并生成题目。内容仅本人可见，管理员查看会留记录。</p>
    <p class="intake-help">选择 OpenAI 时，图片和扫描版 PDF 的识别可能因配置暂不可用，原件仍会保留。</p>
    <label class="intake-generation-option"><input type="checkbox"><span><strong>同时生成练习题</strong><small>不勾选时只保存原件，由你手动确认归档，不会调用识别模型。</small></span></label>
    <details class="upload-entry-details"><summary>文件限制与隐私</summary><p>不要上传他人的个人信息、成绩或证件；资料与原件仅供本人使用。</p></details></section>`,
  ),
  "upload-after": page(
    "upload-after",
    `<section class="intake-panel"><h2>上传资料</h2>
    <label class="intake-generation-option"><input type="checkbox"><span><strong>同时生成练习题</strong></span></label>
    <p class="intake-help upload-privacy-note">仅保存原件，不调用识别模型。内容仅本人可见，管理员查看会留记录。</p>
    <details class="upload-entry-details"><summary>文件限制与隐私</summary><p>图片和扫描版 PDF 的识别可能因配置暂不可用，原件仍会保留。不要上传他人的个人信息、成绩或证件；资料与原件仅供本人使用。</p></details></section>`,
  ),
  "upload-after-checked": page(
    "upload-after-checked",
    `<section class="intake-panel"><h2>上传资料</h2>
    <label class="intake-generation-option"><input type="checkbox" checked><span><strong>同时生成练习题</strong></span></label>
    <p class="intake-help upload-privacy-note">交由 OpenAI 识别并生成题目。内容仅本人可见，管理员查看会留记录。</p>
    <details class="upload-entry-details"><summary>文件限制与隐私</summary><p>图片和扫描版 PDF 的识别可能因配置暂不可用，原件仍会保留。</p></details></section>`,
  ),
  "course-before": page(
    "course-before",
    `<div class="workspace learning-page"><div class="course-browser has-selection"><section class="files-panel">
    <div class="section-heading"><div><div class="eyebrow">我的课程</div><h1 class="selected-course-title">合成课程-详情</h1></div>
    <div class="course-history-actions" style="flex:1 1 220px"><button>查看本课程掌握情况</button><button>全部练习记录</button></div></div>
    <nav class="course-tabs"><button aria-current="page">资料</button><button>任务</button></nav>
    <section id="owned-material-library"><div class="material-library-heading"><h3>资料目录</h3></div>
    <ul class="material-library-list"><li><button><span class="material-file-description"><strong>合成资料-1.pdf</strong></span></button></li></ul>
    </section></section></div></div>`,
  ),
  "course-after": page(
    "course-after",
    `<div class="workspace learning-page"><div class="course-browser has-selection"><section class="files-panel">
    <div class="section-heading"><div><div class="eyebrow">我的课程</div><h1 class="selected-course-title">合成课程-详情</h1></div>
    <div class="course-history-actions"><button>查看本课程掌握情况</button><button>全部练习记录</button></div></div>
    <nav class="course-tabs"><button aria-current="page">资料</button><button>任务</button></nav>
    <section id="owned-material-library"><div class="material-library-heading"><h3>资料目录</h3></div>
    <ul class="material-library-list"><li><button><span class="material-file-description"><strong>合成资料-1.pdf</strong></span></button></li></ul>
    </section></section></div></div>`,
  ),
  "understanding-before": page(
    "understanding-before",
    `<section class="material-understanding"><div class="understanding-content">
    <h3>讲解当前资料</h3>
    <p class="understanding-muted">选一页或一段原文，写下问题，再点解释。讲解后可继续追问。内容交给 OpenAI；讲解和检查各占用一次练习额度。</p>
    <label>当前资料片段<select><option>page 1：合成原文</option></select></label>
    <h4>选择要讲解的原文</h4>
    <p class="understanding-muted">选择部分文字或使用整段。以下内容可能不覆盖整份资料。</p>
    <p>本次使用上方当前资料片段，不代表整份资料。</p>
    </div></section>`,
  ),
  "understanding-after": page(
    "understanding-after",
    `<div class="workspace practice-page"><section class="practice-material-picker">
      <p class="practice-current-course">当前课程：合成课程-回忆</p>
      <p class="practice-current-source">当前资料：合成课件-B.pdf · <button type="button">更换</button></p>
    </section>
    <section class="material-understanding"><div class="understanding-content">
    <h3>讲解当前资料</h3>
    <p class="understanding-muted">内容交给 OpenAI；讲解和检查各占用一次练习额度。</p>
    <label>当前资料片段<select><option>page 1：合成原文</option></select></label>
    <p class="understanding-muted">讲解仅使用所选片段，可能不覆盖整份资料。</p>
    </div></section></div>`,
  ),
};

fs.writeFileSync(path.join(temp, "harness.css"), css);
for (const [name, html] of Object.entries(pages))
  fs.writeFileSync(path.join(temp, name + ".html"), html);

const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://synthetic.invalid").pathname.slice(
    1,
  );
  const file = path.join(temp, name || "recall-after.html");
  if (!file.startsWith(temp) || !fs.existsSync(file)) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": name.endsWith(".css")
      ? "text/css"
      : "text/html; charset=utf-8",
  });
  response.end(fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ??
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
    "/opt/google/chrome/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

test("synthetic before/after screenshots at 1280 and 390", async (t) => {
  t.after(async () => {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const pairs = ["recall", "queue", "upload", "course", "understanding"];
  for (const name of pairs) {
    for (const phase of ["before", "after"]) {
      for (const width of [1280, 390]) {
        const page = await browser.newPage({
          viewport: { width, height: 844 },
        });
        await page.goto(`${origin}/${name}-${phase}.html`);
        const file = path.join(out, `${name}-${phase}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });
        assert.equal(fs.existsSync(file), true);
        await page.close();
      }
    }
  }
  const checked = await browser.newPage({
    viewport: { width: 1280, height: 844 },
  });
  await checked.goto(`${origin}/upload-after-checked.html`);
  await checked.screenshot({
    path: path.join(out, "upload-after-checked-1280.png"),
    fullPage: true,
  });
  await checked.close();
});
