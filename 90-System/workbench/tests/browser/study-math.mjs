// Actual render components, local KaTeX fonts, synthetic authenticated reads.
// No production account, external request, mutation or AI call.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "study-math-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = randomUUID(),
  material = randomUUID(),
  originalId = randomUUID(),
  setId = randomUUID(),
  parentId = randomUUID(),
  drillId = randomUUID(),
  answerId = randomUUID();
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const date = "2026-10-20T03:00:00.000Z";
const prompt = String.raw`中英混排：求 $\frac{\alpha_i^2}{\sqrt{x+1}}\,\text{中文单位}$，compare β, Δ, ∑, √ and x².
\[\sum_{i=1}^{n}\frac{x_i^2+\beta}{\sqrt{1+x_i}} = ${"a_1 + ".repeat(24)} a_n\]
坏公式原样回退：$\frac{1}{$；后面的文字仍可阅读。`;
const answer = String.raw`我的原答保持换行：\(x_i^2 = \frac{1}{2}\)。
  第二行有两个前导空格；价格 $5 and $10。
<img src=x onerror="window.mathXss=true">`;
const feedback = String.raw`反馈：分子是 $\alpha_i^2$，分母应包含 $\sqrt{x+1}$。`;
const point = String.raw`完整要点：$$\int_0^1 x^2\,dx=\frac{1}{3}$$`;
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "v1",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const parent = {
  ownerId: owner,
  sessionId: parentId,
  revision: randomUUID(),
  mode: "recall",
  source: {
    selection: {
      materialVersionId: material,
      setId,
      setRevision: "v1",
      questionIds: ["Q1"],
    },
    questions: [{ questionId: "Q1", prompt, sources }],
    fingerprint: "b".repeat(64),
  },
  answers: [
    {
      answerId,
      questionId: "Q1",
      text: answer,
      savedAt: date,
      grade: {
        answerId,
        questionId: "Q1",
        verdict: "partial",
        errorKind: "minor",
        feedback,
        keyPoints: [point],
        report: { missingPoints: [point], allPoints: [point] },
        nextPrompt: String.raw`如何解释 $\frac{1}{2}$ 与 $\sqrt{x}$ 的区别？`,
        sources,
      },
    },
  ],
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
};
const drill = {
  ...parent,
  sessionId: drillId,
  mode: "drill",
  guided: {
    basis: { sessionId: parentId, answerId },
    questionId: "Q1",
    prompt,
    state: "needs_correction",
  },
};
const markdown =
  "# 资料预览 · 合成示例\n\n" +
  prompt +
  "\n\n" +
  point +
  "\n\n" +
  answer +
  "\n\n```tex\n$not_math$\n```\n\n$\\htmlStyle{position:fixed}{x}$";
const legacyAttempt = {
  answer,
  verdict: "部分正确",
  gaps: feedback,
  misconceptions: point,
  keyPoints: [prompt],
  uncertain: "",
};
const entry = `
import {createRoot} from 'react-dom/client';
import {RecallAnswerPage} from ${JSON.stringify(path.join(app, "app/learning/RecallAnswerPage.tsx"))};
import {GradingReportPage} from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))};
import {NativeFollowupPanel} from ${JSON.stringify(path.join(app, "app/learning/NativeFollowupPanel.tsx"))};
import {MaterialPreview} from ${JSON.stringify(path.join(app, "app/materials/material-preview.tsx"))};
import {DrillFeedback,DrillAttempts} from ${JSON.stringify(path.join(app, "app/drill-feedback.tsx"))};
import {StudyMarkdown} from ${JSON.stringify(path.join(app, "components/StudyMarkdown.tsx"))};
const principal=${JSON.stringify(principal)},session=${JSON.stringify(parent)};
const route=location.pathname;
createRoot(document.getElementById('root')).render(route==='/recall'?<RecallAnswerPage session={session} locked={false} pending={false} conflict={false} grading={false} gradeable={false} aiEnabled={false} messages={null} onSave={async()=>session} onGrade={()=>{}} onRefresh={()=>{}} onBack={()=>{}} onDraftChange={()=>{}}/>:route==='/report'?<GradingReportPage principal={principal} csrfToken='synthetic' sessionId={session.sessionId} onBack={()=>{}}/>:route==='/followup'?<NativeFollowupPanel principal={principal} csrfToken='synthetic' mode='disabled' active practiceSessionId='${drillId}'/>:route==='/preview'?<MaterialPreview materialVersionId='${material}' csrfToken='synthetic' isOwned/>:route==='/legacy'?<><DrillFeedback attempt={${JSON.stringify(legacyAttempt)}}/><DrillAttempts attempts={[${JSON.stringify(legacyAttempt)}]}/></>:<div className='markdown-reader'><StudyMarkdown>{${JSON.stringify(markdown)}}</StudyMarkdown></div>);`;
await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
});
const globals = fs.readFileSync(path.join(app, "app/globals.css"), "utf8");
const baseCss =
  globals.match(/^:root \{[^}]+\}/m)[0] + globals.match(/^body \{[^}]+\}/m)[0];
const requests = [],
  external = [],
  errors = [];
const built =
  process.env.MATH_BUILT_ASSET_DIR &&
  path.resolve(process.env.MATH_BUILT_ASSET_DIR);
const styles = built
  ? fs
      .readdirSync(path.join(built, "_next/static/css"))
      .filter((file) => file.endsWith(".css"))
      .map((file) => "/_next/static/css/" + file)
  : ["/katex.css"];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://local");
  const sendFile = (file, type) => {
    res.setHeader("Content-Type", type);
    res.end(fs.readFileSync(file));
  };
  if (
    built &&
    /^\/_next\/static\/(css|media)\/[A-Za-z0-9_.-]+$/.test(url.pathname)
  ) {
    const file = path.join(built, url.pathname);
    if (fs.existsSync(file))
      return sendFile(file, file.endsWith(".css") ? "text/css" : "font/woff2");
  }
  if (url.pathname === "/harness.js")
    return sendFile(path.join(temp, "harness.js"), "application/javascript");
  if (url.pathname === "/harness.css")
    return sendFile(path.join(temp, "harness.css"), "text/css");
  if (url.pathname === "/katex.css")
    return sendFile(
      path.join(app, "node_modules/katex/dist/katex.min.css"),
      "text/css",
    );
  if (/^\/fonts\/KaTeX_[A-Za-z0-9-]+\.woff2?$/.test(url.pathname))
    return sendFile(
      path.join(app, "node_modules/katex/dist", url.pathname.slice(1)),
      "font/woff2",
    );
  if (!url.pathname.startsWith("/api/")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(
      `<!doctype html><html lang='zh-CN'><meta name='viewport' content='width=device-width,initial-scale=1'>${styles.map((url) => `<link rel='stylesheet' href='${url}'>`).join("")}<link rel='stylesheet' href='/harness.css'><style>${baseCss}*{box-sizing:border-box}body{margin:0;padding:12px}#root{max-width:900px;margin:auto}[hidden]{display:none!important}button{font:inherit}textarea{font:inherit;max-width:100%}.markdown-reader{line-height:1.8;overflow-wrap:anywhere}.markdown-reader pre{overflow:auto}</style><div id='root'></div><script src='/harness.js'></script>`,
    );
  }
  requests.push({ method: req.method, path: url.pathname });
  const json = (value) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(value));
  };
  if (url.pathname.endsWith("/session"))
    return json({
      contractVersion: "unnc-stage2-v1",
      session: url.searchParams.get("sessionId") === drillId ? drill : parent,
    });
  if (url.pathname.endsWith("/history"))
    return json({
      contractVersion: "unnc-stage2-v1",
      history: [],
      ...(url.searchParams.has("followupPage") ? { nextCursor: null } : {}),
    });
  if (url.pathname.endsWith("/followups"))
    return json({
      contractVersion: "unnc-stage2-v1",
      candidates: [],
      ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
    });
  if (url.pathname.endsWith("/preview"))
    return json({
      contractVersion: "unnc-stage2-v1",
      materialVersionId: material,
      personalOriginal: {
        materialVersionId: material,
        receiptId: parentId,
        originalId,
        initialQuestions: "ready",
      },
    });
  if (url.pathname.endsWith("/initial-questions"))
    return json({
      setId,
      materialVersionId: material,
      revision: "v1",
      provenance: "private_original",
      questions: parent.source.questions,
    });
  res.statusCode = 404;
  res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
for (const route of [
  "recall",
  "report",
  "followup",
  "preview",
  "markdown",
  "legacy",
])
  test(`${route}: real math, source fallback and local fonts fit 320/375/390/1280px`, async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const failedFonts = [];
    page.on("response", (response) => {
      if (/\.woff2?(?:\?|$)/.test(response.url()) && response.status() !== 200)
        failedFonts.push(response.url());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    try {
      await page.goto(origin + "/" + route);
      if (route === "recall") {
        await page
          .getByRole("region", { name: "回忆练习作答页", exact: true })
          .waitFor();
        await page.getByText("预览文字和公式", { exact: true }).click();
        await page.locator(".recall-answer-preview .katex").first().waitFor();
        assert.equal(await page.locator("textarea").inputValue(), answer);
        assert.equal(
          await page.locator(".recall-answer-preview img").count(),
          0,
        );
      }
      if (route === "preview") {
        const original = page.getByRole("link", {
          name: "我的私人原件",
          exact: true,
        });
        await original.waitFor();
        assert.equal(
          await original.getAttribute("href"),
          "/api/local/v2/materials/original?originalId=" + originalId,
        );
        await page
          .getByRole("button", { name: "查看回忆题", exact: true })
          .click();
      }
      await page.locator(".katex").first().waitFor();
      for (const width of [320, 375, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          "page must not overflow",
        );
        if (width < 1280)
          assert.ok(
            await page
              .locator(".study-math-block, .markdown-reader .katex-display")
              .evaluateAll((nodes) =>
                nodes.some((node) => node.scrollWidth > node.clientWidth),
              ),
            "a long formula scrolls locally",
          );
        assert.ok(
          (await page.locator(".katex .mfrac").count()) > 0,
          "fractions are typeset",
        );
        assert.ok(
          (await page.locator(".katex .sqrt").count()) > 0,
          "radicals are typeset",
        );
        assert.ok(
          (await page.locator("math").count()) > 0,
          "accessible MathML exists",
        );
        assert.equal(
          await page
            .locator("img,script[src='x'],a[href^='javascript:']")
            .count(),
          0,
        );
        assert.equal(await page.evaluate(() => Boolean(window.mathXss)), false);
        const scrollable = page.locator(
          ".study-math-block, .markdown-reader .katex-display",
        );
        assert.ok((await scrollable.count()) > 0);
        assert.ok(
          (
            await scrollable.evaluateAll((nodes) =>
              nodes.map((node) => ({
                width: node.clientWidth,
                scroll: node.scrollWidth,
                overflow: getComputedStyle(node).overflowX,
              })),
            )
          ).every((item) => item.overflow === "auto"),
        );
        if (route !== "markdown")
          assert.ok(
            (await page
              .locator(".study-math-fallback")
              .getByText("$\\frac{1}{$", { exact: true })
              .count()) > 0,
          );
        if (route === "recall")
          assert.equal(
            await page
              .getByRole("textbox", { name: "第 1 题作答", exact: true })
              .inputValue(),
            answer,
          );
        const evidence = process.env.MATH_EVIDENCE_DIR;
        if (evidence) {
          fs.mkdirSync(evidence, { recursive: true });
          await page.screenshot({
            path: path.join(evidence, `${route}-${width}.png`),
            fullPage: true,
          });
        }
      }
      if (route === "recall") {
        const sample =
          "**重点** ![外部图片](https://example.invalid/picture.png)";
        await page.locator("textarea").fill(sample);
        await page.locator(".recall-answer-preview strong").waitFor();
        assert.equal(
          await page.locator(".recall-answer-preview strong").textContent(),
          "重点",
        );
        assert.equal(
          await page.locator(".recall-answer-preview img").count(),
          0,
        );
        assert.equal(await page.locator("textarea").inputValue(), sample);
        const mixed =
          "中文 **说明** \\frac{1}{2}\n\n$x$\n\n\\frac{3}{4}\n\n```tex\n\\sum_{i=1}^3 i\n```";
        await page.locator("textarea").fill(mixed);
        const preview = page.locator(".recall-answer-preview");
        await preview.getByText("说明", { exact: true }).waitFor();
        await preview.locator(".katex").nth(1).waitFor();
        assert.equal(await preview.locator(".katex").count(), 2);
        assert.match(await preview.locator("code").textContent(), /\\sum/);
        assert.equal(await page.locator("textarea").inputValue(), mixed);
      }
      const fontFaces = await page.evaluate(() =>
        [...document.fonts]
          .filter((face) => face.family.startsWith("KaTeX"))
          .map((face) => ({ family: face.family, status: face.status })),
      );
      assert.ok(fontFaces.some((face) => face.status === "loaded"));
      if (route === "markdown")
        assert.equal(
          await page.locator("pre code").textContent(),
          "$not_math$\n",
        );
      if (route === "markdown")
        assert.ok(
          (await page.locator("body").textContent()).includes(
            "价格 $5 and $10",
          ),
        );
      assert.deepEqual(failedFonts, []);
    } finally {
      await context.close();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
  });
after(() =>
  assert.deepEqual(
    requests.filter((req) => req.method !== "GET"),
    [],
  ),
);
