// Real React/client UI with synthetic HTTP metadata/session responses; no AI.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "learning-history-summary-"),
);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const globalCss = await require("postcss")([
  require("@tailwindcss/postcss")(),
]).process(fs.readFileSync(path.join(app, "app/globals.css"), "utf8"), {
  from: path.join(app, "app/globals.css"),
});
fs.writeFileSync(path.join(temp, "global.css"), globalCss.css);
const owner = randomUUID(),
  material = randomUUID(),
  setId = randomUUID();
const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const principal = {
  contractVersion: "unnc-stage2-v1",
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "test",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const time = "2026-10-18T10:00:00.000Z";
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2].map((n) => ({
  questionId: "Q" + n,
  prompt: "Synthetic question " + n,
  sources,
}));
const selection = {
  materialVersionId: material,
  setId,
  setRevision: "test-1",
  questionIds: ["Q1", "Q2"],
};
const title = "已核对的资料名 " + "LongVerifiedTitle".repeat(9);
function session(id, feedback) {
  const answers = (feedback ? [1, 2] : [1]).map((n) => {
    const answerId = randomUUID();
    return {
      answerId,
      questionId: "Q" + n,
      text: "SAVED_ANSWER_" + n,
      savedAt: time,
      grade: feedback
        ? {
            answerId,
            questionId: "Q" + n,
            verdict: "correct",
            errorKind: "none",
            feedback: "SAVED_FEEDBACK_" + n,
            nextPrompt: "Next synthetic prompt?",
            sources,
          }
        : null,
    };
  });
  return {
    ownerId: owner,
    sessionId: id,
    revision: randomUUID(),
    source: { selection, questions, fingerprint: "b".repeat(64) },
    answers,
    job: feedback
      ? {
          operationId: randomUUID(),
          attemptId: randomUUID(),
          requestHash: "c".repeat(64),
          state: "complete",
          answerIds: answers.map((answer) => answer.answerId),
          delivery: "returned",
        }
      : null,
    state: "active",
    createdAt: time,
    updatedAt: time,
    archivedAt: null,
    retentionUntil: null,
  };
}
const sessions = [
  session(ids[0], false),
  session(ids[1], true),
  { ...session(ids[2], false), readOnly: true },
  { ...session(ids[3], true), readOnly: true },
];
const history = sessions.map((session, index) => ({
  sessionId: session.sessionId,
  revision: session.revision,
  state: "active",
  mode: "recall",
  createdAt: time,
  updatedAt: time,
  summary: {
    materialVersionId: material,
    materialTitle:
      index === 2
        ? null
        : index === 3
          ? "题集已更新的历史资料"
          : index === 0
            ? title
            : `已批改的可信资料_${"a".repeat(32)}.pdf`,
    answeredQuestions: [1, 3].includes(index) ? 2 : 1,
    totalQuestions: 2,
    hasFeedback: [1, 3].includes(index),
    status: [1, 3].includes(index) ? "graded" : "awaiting_answers",
    sourceAvailable: index < 2,
    readOnly: index >= 2,
  },
}));
const calls = { history: 0, session: 0, mutation: 0 };
let historyRows = history;
const evidence = process.env.HISTORY_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {createRoot} from 'react-dom/client'; import ${JSON.stringify(path.join(app, "app/stage2-workspace.css"))}; import ${JSON.stringify(path.join(app, "app/practice-workspace.css"))}; import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))}; import {GradingReportPage} from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))}; const isHistory = window.location.pathname === '/history'; createRoot(document.getElementById('root')).render(window.location.pathname === '/report-unavailable' ? <GradingReportPage principal={${JSON.stringify(principal)}} csrfToken='synthetic' sessionId={${JSON.stringify(ids[3])}} onBack={() => {}}/> : <div className='workspace'><div className={isHistory ? '' : 'practice-page'}><PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' mode='synthetic' presentation={isHistory ? 'history' : 'practice'} onViewReport={isHistory ? id => {window.__openedReport = id} : undefined}/></div></div>);`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const errors = [];
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  if (["/harness.js", "/harness.css", "/global.css"].includes(url.pathname)) {
    response.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    response.end(
      '<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/global.css"><link rel="stylesheet" href="/harness.css"><style>body{margin:16px}.workspace{padding:0}</style></head><body><div id="root"></div><script src="/harness.js"></script></body></html>',
    );
    return;
  }
  let value;
  if (url.pathname.endsWith("/history")) {
    calls.history++;
    assert.equal(request.headers["x-learning-history"], "summary");
    value = { history: historyRows };
  } else if (url.pathname.endsWith("/session")) {
    calls.session++;
    value = {
      session: sessions.find(
        (session) => session.sessionId === url.searchParams.get("sessionId"),
      ),
    };
  } else {
    calls.mutation++;
    response.writeHead(500);
    response.end("unexpected mutation");
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  for (const width of [375, 390, 1280]) {
    historyRows = history;
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const before = calls.session;
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator("details.learning-history > summary").click();
    await page.getByText(title, { exact: true }).waitFor();
    const cleanTitle = page.getByRole("heading", {
      name: "已批改的可信资料.pdf",
      exact: true,
    });
    await cleanTitle.waitFor();
    assert.equal(
      await cleanTitle.getAttribute("title"),
      `已批改的可信资料_${"a".repeat(32)}.pdf`,
    );
    await page.getByText("已答 1/2 题", { exact: false }).first().waitFor();
    assert.equal(
      calls.session,
      before,
      "list rendering must not fetch per-session details",
    );
    assert.equal(
      await page.getByText("SAVED_ANSWER_1", { exact: true }).count(),
      0,
    );
    await page
      .getByRole("heading", { name: "已保存的练习", exact: true })
      .waitFor();
    await page.getByText("待继续作答", { exact: true }).first().waitFor();
    await page.getByText("已批改完成", { exact: true }).first().waitFor();
    assert.equal(await page.locator(".learning-history li").count(), 3);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, `after-practice-${width}.png`),
        fullPage: true,
      });
    assert.equal(
      await page
        .locator(".learning-history li")
        .nth(2)
        .locator(".learning-history-open")
        .isDisabled(),
      false,
    );
    const missingSourceCard = page.locator(".learning-history li").nth(2);
    assert.equal(
      await missingSourceCard.locator(".learning-history-open").textContent(),
      "查看作答记录",
    );
    await missingSourceCard.locator(".learning-history-open").click();
    await page
      .getByRole("dialog")
      .getByText("SAVED_ANSWER_1", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "继续答题", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "关闭练习卡片", exact: true })
      .click();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page
      .getByRole("button", { name: /^继续作答/ })
      .first()
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "继续答题", exact: true })
      .click();
    await page.locator("textarea").first().waitFor();
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "SAVED_ANSWER_1",
    );
    assert.equal(
      await page.getByRole("region", { name: "本轮批改反馈" }).count(),
      0,
    );
    await page
      .getByRole("button", { name: "返回回忆练习", exact: true })
      .click();
    if (
      !(await page
        .locator("details.learning-history")
        .evaluate((el) => el.open))
    )
      await page.locator("details.learning-history > summary").click();
    await page
      .locator(".learning-history li")
      .filter({ hasText: "已批改的可信资料" })
      .getByRole("button", { name: "查看批改报告", exact: true })
      .click();
    await page.getByRole("region", { name: "练习反馈" }).waitFor();
    await page.getByText(/SAVED_FEEDBACK_1/).waitFor();
    assert.equal(calls.session, before + 3);
    assert.equal(calls.mutation, 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page.close();

    const statuses = [
      ["awaiting_grade", "待提交批改"],
      ["queued", "排队批改中"],
      ["grading", "批改中"],
      ["failed", "批改失败"],
      ["unknown", "批改结果待确认"],
      ["cancelled", "批改已取消"],
      ["partial", "部分已批改"],
      ["needs_correction", "已批改 · 待补答"],
    ];
    historyRows = [
      ...history,
      ...statuses.map(([status, label]) => ({
        ...history[1],
        sessionId: randomUUID(),
        mode: status === "needs_correction" ? "drill" : "recall",
        summary: {
          ...history[1].summary,
          materialTitle: `${label}的合成记录`,
          status,
          hasFeedback: status === "needs_correction",
        },
      })),
      {
        ...history[0],
        sessionId: randomUUID(),
        state: "archived",
        summary: { ...history[0].summary, materialTitle: "已删除的合成记录" },
      },
      {
        ...history[0],
        sessionId: randomUUID(),
        summary: {
          ...history[0].summary,
          status: undefined,
          materialTitle: "旧摘要缺少状态",
        },
      },
      {
        ...history[0],
        sessionId: randomUUID(),
        summary: {
          ...history[0].summary,
          readOnly: true,
          materialTitle: "只读的合成记录",
        },
      },
    ];
    const historyPage = await browser.newPage({
      viewport: { width, height: 900 },
    });
    historyPage.on("pageerror", (error) => errors.push(error.message));
    const detailsBefore = calls.session;
    await historyPage.goto(`http://127.0.0.1:${server.address().port}/history`);
    await historyPage
      .getByText("已批改完成", { exact: true })
      .first()
      .waitFor();
    for (const [, label] of statuses)
      await historyPage.getByText(label, { exact: true }).waitFor();
    await historyPage.getByText("状态待核对", { exact: true }).waitFor();
    await historyPage.getByText("针对性补练", { exact: true }).waitFor();
    const rows = historyPage.locator(".learning-history li");
    assert.equal(await rows.count(), historyRows.length - 1);
    assert.equal(
      await historyPage.getByText("已删除的合成记录", { exact: true }).count(),
      0,
    );
    await historyPage.getByRole("checkbox", { name: "显示已删除记录" }).check();
    await historyPage.getByText("已删除的合成记录", { exact: true }).waitFor();
    assert.equal(await rows.count(), historyRows.length);
    assert.equal(
      await rows
        .filter({ hasText: "只读的合成记录" })
        .getByRole("button", { name: "继续作答" })
        .count(),
      0,
    );
    assert.equal(await historyPage.getByText(/北京时间/).count(), 0);
    assert.equal(await rows.filter({ hasText: "北京时间" }).count(), 0);
    assert.equal(await rows.filter({ hasText: "进行中" }).count(), 0);
    assert.equal(
      await rows.first().locator("time").textContent(),
      "更新于 2026/10/18 18:00:00",
    );
    assert.equal(
      await historyPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(calls.session, detailsBefore);
    const reportButton = rows
      .filter({ hasText: "已批改的可信资料" })
      .getByRole("button", { name: "查看批改报告" });
    assert.equal(
      await reportButton.evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(30, 58, 138)",
    );
    await reportButton.focus();
    assert.equal(
      await reportButton.evaluate(
        (el) =>
          document.activeElement === el &&
          el.getBoundingClientRect().height >= 44,
      ),
      true,
    );
    await historyPage.keyboard.press("Enter");
    assert.equal(
      await historyPage.evaluate(() => window.__openedReport),
      ids[1],
    );
    assert.equal(
      calls.session,
      detailsBefore,
      "report navigation must not preload answer bodies",
    );
    if (evidence)
      await historyPage.screenshot({
        path: path.join(evidence, `after-history-${width}.png`),
        fullPage: true,
      });
    await historyPage
      .getByRole("button", { name: "刷新练习列表", exact: true })
      .click();
    await historyPage
      .getByText("已批改完成", { exact: true })
      .first()
      .waitFor();
    const unavailableReport = rows
      .filter({ hasText: "题集已更新的历史资料" })
      .getByRole("button", { name: "查看批改报告", exact: true });
    await historyPage.waitForFunction(
      (button) => !button.disabled,
      await unavailableReport.elementHandle(),
    );
    await unavailableReport.click();
    assert.equal(
      await historyPage.evaluate(() => window.__openedReport),
      ids[3],
    );
    assert.equal(
      calls.session,
      detailsBefore,
      "unavailable source must not add a pre-navigation read",
    );
    await historyPage.close();

    const reportPage = await browser.newPage({
      viewport: { width, height: 900 },
    });
    reportPage.on("pageerror", (error) => errors.push(error.message));
    await reportPage.goto(
      `http://127.0.0.1:${server.address().port}/report-unavailable`,
    );
    await reportPage.getByText("SAVED_FEEDBACK_1", { exact: true }).waitFor();
    await reportPage.getByText("SAVED_ANSWER_1", { exact: true }).waitFor();
    assert.equal(
      await reportPage
        .locator(".report-header h2")
        .evaluate((element) => getComputedStyle(element).outlineStyle),
      "none",
      "navigation title focus must not draw a container frame",
    );
    const questionTarget = reportPage.locator(".report-question").first();
    await questionTarget.focus();
    assert.equal(
      await questionTarget.evaluate(
        (element) => getComputedStyle(element).outlineStyle,
      ),
      "none",
      "question navigation must not frame the entire original answer",
    );
    assert.match(
      await questionTarget
        .locator(".report-question-heading")
        .evaluate((element) => getComputedStyle(element).textDecorationLine),
      /underline/,
    );
    await reportPage
      .getByRole("button", { name: "返回练习记录", exact: true })
      .focus();
    assert.notEqual(
      await reportPage
        .getByRole("button", { name: "返回练习记录", exact: true })
        .evaluate((element) => getComputedStyle(element).outlineStyle),
      "none",
      "keyboard controls keep their own focus outline",
    );
    assert.equal(
      await reportPage
        .getByRole("button", { name: /开始.*补练|提交批改|继续作答/ })
        .count(),
      0,
    );
    assert.equal(calls.mutation, 0);
    if (evidence)
      await reportPage.screenshot({
        path: path.join(evidence, `after-readonly-report-${width}.png`),
        fullPage: true,
      });
    await reportPage.close();

    historyRows = [];
    const emptyPage = await browser.newPage({
      viewport: { width, height: 900 },
    });
    await emptyPage.goto(`http://127.0.0.1:${server.address().port}/history`);
    await emptyPage.getByText("暂无练习记录。", { exact: true }).waitFor();
    if (evidence)
      await emptyPage.screenshot({
        path: path.join(evidence, `after-empty-${width}.png`),
        fullPage: true,
      });
    await emptyPage.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop/mobile history statuses, deletion visibility, readonly and empty states, timezone, keyboard report navigation, draft continuation, feedback, unavailable source and zero list detail GETs",
    JSON.stringify(calls),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
