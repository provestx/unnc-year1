// Real React/client UI with synthetic HTTP metadata/session responses; no AI.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";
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
    "own:tasks:write",
    "own:uploads:write",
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
            : "已批改的可信资料",
    answeredQuestions: [1, 3].includes(index) ? 2 : 1,
    totalQuestions: 2,
    hasFeedback: [1, 3].includes(index),
    status: [1, 3].includes(index) ? "graded" : "awaiting_answers",
    sourceAvailable: index < 2,
    readOnly: index >= 2,
  },
}));
const linkedTask = {
  id: "site_" + randomUUID(),
  version: "initial",
  title: "复习 Q1",
  completed: false,
  archived: false,
  reviewLink: {
    ...selection,
    sessionId: ids[2],
    answerId: sessions[2].answers[0].answerId,
    questionId: "Q1",
    version: 1,
  },
};
let taskWrites = 0;
let wrongReviewReceipt = false;
const restoreEvents = [];
const sourceRestoreInputs = [];
const withdrawn = {
  state: "withdrawn",
  materialVersionId: material,
  revision: randomUUID(),
  withdrawnAt: time,
  retentionUntil: new Date(Date.parse(time) + 30 * 86400000).toISOString(),
  canRestore: true,
  receiptIds: [randomUUID()],
  permanentCleanupRequiresConfirmation: true,
};
const restoredSource = {
  ...withdrawn,
  state: "active",
  revision: randomUUID(),
  withdrawnAt: null,
  retentionUntil: null,
  canRestore: false,
};
let lifecycle = withdrawn;
let rows;
let records;
let receipts;
let requests;
let dropFirst;
let release;
const evidence = process.env.PRACTICE_DELETE_EVIDENCE;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider} from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import {GradingReportPage} from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))};
import {refreshResultQuery} from ${JSON.stringify(path.join(app, "lib/device-result-cache.ts"))};
import ${JSON.stringify(path.join(app, "app/stage2-workspace.css"))};
const principal=${JSON.stringify(principal)};
function App(){const [report,setReport]=useState(''); window.refreshReport=()=>refreshResultQuery(principal.accountId,'learning:reports:session:'+report); return <ViewReadCacheProvider scope='synthetic' accountId={principal.accountId}>{report ? <GradingReportPage principal={principal} csrfToken='test' sessionId={report} onBack={()=>setReport('')} onDeleted={()=>setReport('')}/> : <PrivateLearningPanel tasks={${JSON.stringify([linkedTask, { ...linkedTask, id: "site_" + randomUUID(), completed: true }])}} principal={principal} csrfToken='test' mode='synthetic' presentation={window.location.pathname === '/practice' ? 'practice' : window.location.pathname === '/inline' ? 'inline' : 'history'} onViewReport={setReport}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<App/>);
`,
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
const canonical = (v) =>
  JSON.stringify(
    (function sort(x) {
      return Array.isArray(x)
        ? x.map(sort)
        : x && typeof x === "object"
          ? Object.fromEntries(
              Object.entries(x)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => [k, sort(v)]),
            )
          : x;
    })(v),
  );
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  if (["/harness.js", "/harness.css", "/global.css"].includes(url.pathname)) {
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    return res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
  }
  if (!url.pathname.startsWith("/api/"))
    return res.end(
      '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/global.css"><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script src="/harness.js"></script></body></html>',
    );
  let value;
  if (url.pathname.endsWith("/history")) value = { history: rows };
  else if (url.pathname.endsWith("/session"))
    value = {
      session: records.find(
        (s) => s.sessionId === url.searchParams.get("sessionId"),
      ),
    };
  else if (url.pathname.endsWith("/materials/lifecycle")) {
    assert.equal(url.searchParams.get("materialVersionId"), material);
    restoreEvents.push("read-" + lifecycle.state);
    value = { lifecycle };
  } else if (url.pathname.endsWith("/materials/restore")) {
    assert.equal(req.headers["x-workbench-csrf"], "test");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const input = JSON.parse(Buffer.concat(chunks));
    delete input.contractVersion;
    assert.equal(input.materialVersionId, material);
    assert.equal(input.expectedRevision, withdrawn.revision);
    restoreEvents.push("restore-source");
    sourceRestoreInputs.push(input);
    lifecycle = restoredSource;
    if (sourceRestoreInputs.length === 1) {
      res.writeHead(503);
      return res.end("lost material receipt");
    }
    value = {
      operationId: input.operationId,
      requestHash: createHash("sha256")
        .update(canonical({ ownerId: owner, action: "restore", input }))
        .digest("hex"),
      action: "restore",
      material: lifecycle,
    };
  } else if (url.pathname.endsWith("/tasks/save")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const input = JSON.parse(Buffer.concat(chunks));
    assert.equal(input.pageId, linkedTask.id);
    assert.equal(input.baseVersion, linkedTask.version);
    assert.deepEqual(input.patch, { archived: true });
    assert.equal(records[2].state, "archived");
    taskWrites++;
    value = {
      saved: true,
      operationId: input.opId,
      task: { ...linkedTask, archived: true, version: "next", savedAt: time },
      ...(wrongReviewReceipt
        ? {
            committedTask: {
              ...linkedTask,
              archived: true,
              version: "next",
              savedAt: time,
              reviewLink: {
                ...linkedTask.reviewLink,
                setRevision: "different-source",
              },
            },
          }
        : {}),
    };
  } else if (
    url.pathname.endsWith("/archive") ||
    url.pathname.endsWith("/learning/restore")
  ) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    delete payload.contractVersion;
    requests.push(payload);
    if (release)
      await new Promise((resolve) => {
        release.resolve = resolve;
      });
    let result = receipts.get(payload.operationId);
    if (!result) {
      const record = records.find((s) => s.sessionId === payload.sessionId);
      assert.equal(record.revision, payload.expectedRevision);
      const restoring = url.pathname.endsWith("/learning/restore");
      if (restoring) {
        assert.equal(record.sessionId, ids[2]);
        assert.equal(record.state, "archived");
        assert.equal(restoreEvents.at(-1), "read-active");
        restoreEvents.push("restore-practice");
        record.readOnly = false;
      }
      record.state = restoring ? "active" : "archived";
      record.revision = randomUUID();
      record.archivedAt = restoring ? null : time;
      record.retentionUntil = restoring ? null : "2027-01-01T00:00:00.000Z";
      rows = rows.map((row) =>
        row.sessionId === record.sessionId
          ? {
              ...row,
              state: record.state,
              revision: record.revision,
              summary: restoring
                ? { ...row.summary, sourceAvailable: true, readOnly: false }
                : row.summary,
            }
          : row,
      );
      result = {
        receipt: {
          status: "saved",
          operationId: payload.operationId,
          requestHash: createHash("sha256")
            .update(canonical(payload))
            .digest("hex"),
          sessionId: payload.sessionId,
          revision: record.revision,
        },
        session: structuredClone(record),
      };
      receipts.set(payload.operationId, result);
    }
    if (dropFirst) {
      dropFirst = false;
      res.writeHead(503);
      return res.end("lost receipt");
    }
    value = result;
  } else {
    res.writeHead(500);
    return res.end();
  }
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  // Keep a partial task cancellation in the same account scope as a second
  // archive. The second report must not display or inherit the first error.
  rows = structuredClone(history);
  records = structuredClone(sessions);
  receipts = new Map();
  requests = [];
  wrongReviewReceipt = true;
  const joint = await browser.newPage({
    viewport: { width: 390, height: 900 },
  });
  joint.setDefaultTimeout(15000);
  await joint.goto(`http://127.0.0.1:${server.address().port}/history`);
  const cards = joint.locator(".learning-history-card");
  await cards.nth(2).locator(".history-more summary").click();
  await cards.nth(2).getByRole("button", { name: "移入回收站" }).click();
  await joint.getByRole("button", { name: "确认移入回收站" }).click();
  const taskWarning = joint.getByText(/已确认取消 0\/1 项复习/);
  await taskWarning.waitFor();
  wrongReviewReceipt = false;
  await cards
    .filter({ hasText: "已批改的可信资料" })
    .getByRole("button", { name: "查看批改报告" })
    .click();
  await joint.getByRole("heading", { name: "批改报告" }).waitFor();
  assert.equal(await taskWarning.count(), 0);
  await joint.getByRole("button", { name: "移入回收站", exact: true }).click();
  await joint.getByRole("button", { name: "确认移入回收站" }).click();
  await cards.first().waitFor();
  assert.equal(taskWrites, 1);
  assert.deepEqual(
    requests.map((r) => r.sessionId),
    [ids[2], ids[1]],
  );
  console.log("partial review cancellation stays with its own session");
  // Lost reply after the source commit. Only a matching retry and a fresh
  // GET of the active material can authorize restoration of the practice.
  await joint.getByLabel("显示回收站记录").check();
  await cards
    .filter({ hasText: "原资料当前不可用于继续练习" })
    .first()
    .getByRole("button", { name: "查看作答记录" })
    .click();
  await joint.getByRole("button", { name: "同时恢复关联资料与练习" }).click();
  const check = joint.getByRole("button", { name: "核对资料恢复并继续" });
  await check.waitFor();
  assert.equal(records[2].state, "archived");
  assert.deepEqual(restoreEvents, ["read-withdrawn", "restore-source"]);
  await check.click();
  await joint.getByRole("dialog").waitFor({ state: "detached" });
  assert.deepEqual(restoreEvents, [
    "read-withdrawn",
    "restore-source",
    "restore-source",
    "read-active",
    "restore-practice",
  ]);
  assert.deepEqual(sourceRestoreInputs[0], sourceRestoreInputs[1]);
  assert.equal(records[2].state, "active");
  assert.equal(await taskWarning.count(), 0);
  await joint.close();
  console.log(
    "joint restore checks the source receipt and active revision before restoring practice",
  );
  rows = structuredClone(history);
  records = structuredClone(sessions);
  records[2].source.selection.setRevision = "newer-material-revision";
  taskWrites = 0;
  const stale = await browser.newPage();
  await stale.goto(`http://127.0.0.1:${server.address().port}/history`);
  const staleCard = stale.locator(".learning-history-card").nth(2);
  await staleCard.locator(".history-more summary").click();
  await staleCard.getByRole("button", { name: "移入回收站" }).click();
  await stale.getByRole("button", { name: "确认移入回收站" }).click();
  await stale.getByText(/已确认取消 0\/1 项复习/).waitFor();
  assert.equal(taskWrites, 0);
  await stale.close();
  console.log("mismatched source revision prevents any review write");
  for (const width of [375, 390, 1280]) {
    taskWrites = 0;
    rows = structuredClone(history);
    records = structuredClone(sessions);
    receipts = new Map();
    requests = [];
    dropFirst = false;
    release = {};
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("dialog", (d) => d.accept());
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${server.address().port}/history`);
    await page.locator(".learning-history-card").nth(3).waitFor();
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, `history-${width}.png`),
      });
    const before = await page.locator(".learning-history-card").count();
    await page
      .locator(".learning-history-card")
      .nth(2)
      .locator(".history-more summary")
      .click();
    await page
      .locator(".learning-history-card")
      .nth(2)
      .getByRole("button", { name: "移入回收站" })
      .click();
    const cancelReview = page.getByRole("checkbox", {
      name: "同时取消关联复习（1 项）",
    });
    assert.equal(await cancelReview.isChecked(), true);
    if (width === 390) await cancelReview.uncheck();
    await page
      .getByRole("button", { name: "确认移入回收站", exact: true })
      .click();
    await page.getByText("正在将练习移入回收站…").waitFor();
    assert.equal(
      await page.locator(".learning-history-card").count(),
      before - 1,
    );
    assert.equal(requests.length, 1);
    await page
      .locator(".learning-history-card")
      .filter({ hasText: "已批改的可信资料" })
      .getByRole("button", { name: "查看批改报告" })
      .click();
    await page.getByRole("heading", { name: "批改报告" }).waitFor();
    await page
      .getByRole("button", { name: "返回练习记录", exact: true })
      .click();
    await page.getByText("正在将练习移入回收站…").waitFor();
    assert.equal(
      await page.locator(".learning-history-card").count(),
      before - 1,
    );
    assert.equal(taskWrites, 0);
    release.resolve();
    release = null;
    await page
      .getByText("正在将练习移入回收站…")
      .waitFor({ state: "detached" });
    assert.equal(
      await page.locator(".learning-history-card").count(),
      before - 1,
    );
    assert.equal(taskWrites, width === 390 ? 0 : 1);
    await page.getByLabel("显示回收站记录").check();
    await page.getByText("已删除", { exact: true }).waitFor();
    const deleted = page
      .locator(".learning-history-card")
      .filter({ hasText: "原资料当前不可用于继续练习" })
      .first();
    await deleted.getByRole("button", { name: "查看作答记录" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "恢复练习" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "恢复练习" })
        .isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "关闭练习卡片" }).click();
    const restored = records.find((record) => record.sessionId === ids[2]);
    restored.state = "active";
    restored.revision = randomUUID();
    restored.updatedAt = "2026-10-19T10:00:00.000Z";
    restored.archivedAt = null;
    restored.retentionUntil = null;
    rows = rows.map((row) =>
      row.sessionId === restored.sessionId
        ? {
            ...row,
            state: "active",
            revision: restored.revision,
            updatedAt: restored.updatedAt,
          }
        : row,
    );
    await page.getByRole("button", { name: "刷新练习列表" }).click();
    await deleted.locator(".history-more summary").click();
    await deleted.getByRole("button", { name: "移入回收站" }).waitFor();
    await page.close();

    rows = structuredClone(history);
    records = structuredClone(sessions);
    receipts = new Map();
    requests = [];
    dropFirst = true;
    release = null;
    const next = await browser.newPage({ viewport: { width, height: 900 } });
    next.on("dialog", (d) => d.accept());
    next.setDefaultTimeout(10000);
    await next.goto(`http://127.0.0.1:${server.address().port}/history`);
    await next.locator(".learning-history-card").nth(3).waitFor();
    await next
      .locator(".learning-history-card")
      .nth(3)
      .locator(".history-more summary")
      .click();
    await next
      .locator(".learning-history-card")
      .nth(3)
      .getByRole("button", { name: "移入回收站" })
      .click();
    await next
      .getByRole("button", { name: "确认移入回收站", exact: true })
      .click();
    await next
      .getByText("删除结果尚未确认，记录仍显示。请重试确认。")
      .waitFor();
    if (evidence)
      await next.screenshot({
        path: path.join(evidence, `failed-${width}.png`),
      });
    assert.equal(await next.locator(".learning-history-card").count(), 4);
    await next.getByRole("button", { name: "刷新练习列表" }).click();
    await next.getByRole("button", { name: "核对移入结果" }).waitFor();
    assert.equal(await next.locator(".learning-history-card").count(), 4);
    await next.getByRole("button", { name: "核对移入结果" }).click();
    await next
      .getByRole("button", { name: "核对移入结果" })
      .waitFor({ state: "detached" });
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(await next.locator(".learning-history-card").count(), 3);
    await next
      .locator(".learning-history-card")
      .filter({ hasText: "已批改的可信资料" })
      .getByRole("button", { name: "查看批改报告" })
      .click();
    await next.getByRole("heading", { name: "批改报告" }).waitFor();
    await next
      .getByRole("button", { name: "移入回收站" })
      .waitFor({ state: "visible" });
    dropFirst = true;
    await next.getByRole("button", { name: "移入回收站" }).click();
    await next
      .getByRole("button", { name: "确认移入回收站", exact: true })
      .click();
    await next
      .getByText("删除结果尚未确认，记录仍显示。请重试确认。")
      .waitFor();
    await next.evaluate(() => window.refreshReport());
    await next.getByRole("button", { name: "核对移入结果" }).click();
    await next.locator(".learning-history-card").first().waitFor();
    assert.deepEqual(requests[2], requests[3]);
    assert.equal(await next.locator(".learning-history-card").count(), 2);
    assert.equal(
      await next.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await next.close();
    console.log(
      `practice delete ${width}: optimistic, unknown retry, report return passed`,
    );
  }
  rows = structuredClone(history);
  records = structuredClone(sessions);
  receipts = new Map();
  requests = [];
  dropFirst = true;
  release = null;
  const practice = await browser.newPage({
    viewport: { width: 390, height: 900 },
  });
  practice.on("dialog", (d) => d.accept());
  await practice.goto(`http://127.0.0.1:${server.address().port}/practice`);
  if (
    !(await practice
      .locator("details.learning-history")
      .evaluate((el) => el.open))
  )
    await practice.locator("details.learning-history > summary").click();
  await practice.locator(".learning-history-card").nth(2).waitFor();
  await practice
    .locator(".learning-history-card")
    .nth(2)
    .locator(".history-more summary")
    .click();
  await practice
    .locator(".learning-history-card")
    .nth(2)
    .getByRole("button", { name: "移入回收站" })
    .click();
  await practice
    .getByRole("button", { name: "确认移入回收站", exact: true })
    .click();
  await practice
    .getByText("删除结果尚未确认，记录仍显示。请重试确认。")
    .waitFor();
  rows = rows.filter((row) => row.sessionId !== ids[2]);
  await practice.getByRole("button", { name: "刷新练习列表" }).click();
  await practice.getByRole("button", { name: "核对移入结果" }).waitFor();
  await practice.getByRole("button", { name: "核对移入结果" }).click();
  await practice
    .getByRole("button", { name: "核对移入结果" })
    .waitFor({ state: "detached" });
  assert.deepEqual(requests[0], requests[1]);
  await practice.close();
  console.log(
    "practice recent list preserves retry when history page omits record",
  );
  rows = structuredClone(history);
  records = structuredClone(sessions);
  receipts = new Map();
  requests = [];
  dropFirst = false;
  const editing = await browser.newPage({
    viewport: { width: 390, height: 900 },
  });
  editing.on("dialog", (d) => d.accept());
  await editing.goto(`http://127.0.0.1:${server.address().port}/inline`);
  if (
    !(await editing
      .locator("details.learning-history")
      .evaluate((el) => el.open))
  )
    await editing.locator("details.learning-history > summary").click();
  const editingCard = editing.locator(".learning-history-card").first();
  await editingCard.getByRole("button", { name: "继续作答" }).click();
  await editing
    .getByRole("dialog")
    .getByRole("button", { name: "继续答题" })
    .click();
  await editing
    .locator(".learning-current textarea")
    .fill("unsaved synthetic answer");
  await editingCard.locator(".history-more summary").click();
  await editingCard.getByRole("button", { name: "移入回收站" }).click();
  await editing
    .getByRole("button", { name: "确认移入回收站", exact: true })
    .click();
  await editing.getByText("请先保存当前作答，再删除这条记录。").waitFor();
  assert.equal(
    await editing.locator(".learning-current textarea").inputValue(),
    "unsaved synthetic answer",
  );
  assert.equal(requests.length, 0);
  await editing.close();
  console.log("current unsaved answer blocks deleting that session");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
