// Actual React clients; synthetic loopback responses, no Worker/model acceptance claim.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-question-ui-"));
const version = "unnc-stage2-v1";
const ids = Array.from(
  { length: 8 },
  (_, i) =>
    `${i + 1}`.repeat(8) +
    `-${i + 1}${i + 1}${i + 1}${i + 1}-4${i + 1}${i + 1}${i + 1}-8${i + 1}${i + 1}${i + 1}-` +
    `${i + 1}`.repeat(12),
);
const [
  account,
  material,
  intake,
  receiptId,
  originalId,
  setId,
  sessionId,
  revision,
] = ids;
const date = "2026-10-16T09:00:00.000Z";
const principal = {
  kind: "account",
  accountId: account,
  dataOwner: account,
  username: "Synthetic",
  role: "user",
  grantRevision: "test-1",
  capabilities: [
    "own:uploads:write",
    "own:learning:read",
    "own:learning:write",
  ],
};
const question = {
  questionId: "q1",
  prompt: "Synthetic recovered question?",
  sources: [{ page: 1, excerptHash: "a".repeat(64) }],
};
const initial = {
  setId,
  materialVersionId: material,
  revision: "set-1",
  provenance: "private_original",
  questions: [question],
};
const session = {
  ownerId: account,
  sessionId,
  revision,
  source: {
    selection: {
      materialVersionId: material,
      setId,
      setRevision: "set-1",
      questionIds: ["q1"],
    },
    questions: [question],
    fingerprint: "a".repeat(64),
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
};
function status(operationId, state = "complete") {
  return {
    contractVersion: version,
    intakeId: intake,
    revision: "intake-3",
    state: "committed",
    attempt: 1,
    receipt: {
      receiptId,
      intakeId: intake,
      accountId: account,
      serverSha256: "b".repeat(64),
      byteLength: 64,
      originalId,
      verifiedAt: date,
      materialVersionId: material,
      committedAt: date,
    },
    modelJob: {
      operationId,
      state,
      revision: "job-1",
      attempt: 1,
      intent: "recall_questions",
    },
    draft: {
      revision: "draft-1",
      value: {
        schemaVersion: version,
        classification: {
          courseId: setId,
          academicYear: "2026-2027",
          term: "semester_1",
          officialWeek: 1,
          materialType: "lecture",
          title: "Synthetic upload",
          confidence: "high",
          evidence: [{ page: 1, excerpt: "Synthetic source" }],
        },
        tasks: [],
        warnings: [],
        recallQuestions:
          state === "complete"
            ? [
                {
                  prompt: question.prompt,
                  sources: [{ page: 1, excerpt: "Synthetic source" }],
                },
              ]
            : [],
      },
    },
    failure:
      state === "failed" ? { code: "UNSAFE_OUTPUT", retryable: true } : null,
    retentionUntil: "2026-10-23T09:00:00.000Z",
  };
}
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import {useMemo,useState} from "react";
import {createRoot} from "react-dom/client";
import {MaterialActionsCard} from ${JSON.stringify(path.join(app, "app/materials/MaterialActionsCard.tsx"))};
import {QuestionRegeneration} from ${JSON.stringify(path.join(app, "app/materials/QuestionRegeneration.tsx"))};
import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import {MaterialPreview} from ${JSON.stringify(path.join(app, "app/materials/material-preview.tsx"))};
import {createInitialQuestionReader} from ${JSON.stringify(path.join(app, "lib/materials/initial-question-read.ts"))};
function Harness() {
 const [revision,setRevision]=useState(0);
 const [original,setOriginal]=useState(null),[previewScope,setPreviewScope]=useState(0);
 window.__setOriginal=setOriginal; window.__setPreviewScope=setPreviewScope;
 const initialRead=useMemo(()=>({revision,read:createInitialQuestionReader({accountId:${JSON.stringify(account)},csrfToken:"synthetic-csrf",materialVersionId:${JSON.stringify(material)}})}),[revision]);
 if (location.search === "?detail") return <MaterialActionsCard
   material={{materialVersionId:${JSON.stringify(material)}, courseId:${JSON.stringify(setId)}, originalId:${JSON.stringify(originalId)}, filename:"Lecture.pdf", committedAt:${JSON.stringify(date)},sourceReady:"page_text"}}
   principal={${JSON.stringify(principal)}} csrfToken="synthetic-csrf" learningEnabled lifecycleEnabled={false} mode="synthetic"
   onClose={()=>{}} onPractice={(_,mode,id)=>window.practice=[mode,id]}
   onQuestionsReady={(id,count)=>window.readyFor=[id,count]}
   onChanged={()=>{}} onMaterialChange={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true}/>;
 return <><QuestionRegeneration accountId=${JSON.stringify(account)} csrfToken="synthetic-csrf" materialVersionId=${JSON.stringify(material)} initialRevision={revision} initialQuestionReader={initialRead.read} onReady={()=>{window.__ready=(window.__ready||0)+1;setRevision(v=>v+1)}}/>
 <PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken="synthetic-csrf" materialVersionId=${JSON.stringify(material)} mode="synthetic" initialRevision={revision} initialQuestionReader={initialRead.read}/>
 <MaterialPreview materialVersionId=${JSON.stringify(material)} csrfToken="synthetic-csrf" personalOriginal={original} scopeKey={"synthetic-identity:"+previewScope}/></>;
}
createRoot(document.getElementById("root")).render(<Harness/>);
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  plugins: [
    {
      name: "stub-pdfjs-cmaps",
      setup(buildApi) {
        buildApi.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, () => ({
          path: "pdfjs-cmaps-stub",
          namespace: "pdfjs-cmaps-stub",
        }));
        buildApi.onLoad(
          { filter: /.*/, namespace: "pdfjs-cmaps-stub" },
          () => ({
            contents:
              'export const adobeCmapLicense="Adobe Systems Incorporated\\nRedistributions in binary form";export async function readPackedCMap(){throw new Error("parser_engine");}',
            loader: "js",
          }),
        );
      },
    },
  ],
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  res.setHeader(
    "Content-Type",
    req.url === "/harness.js" ? "text/javascript" : "text/html; charset=utf-8",
  );
  res.end(
    req.url === "/harness.js"
      ? fs.readFileSync(path.join(temp, "harness.js"))
      : '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? chromium.executablePath(),
  headless: true,
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function open(t, respond, options = {}) {
  const context = await browser.newContext();
  const requests = [],
    errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  let ready = options.initialReady ?? false,
    initialReads = 0,
    previewReads = 0,
    previewOriginal = null;
  let releasePreview;
  const previewGate = options.holdPreview
    ? new Promise((resolve) => {
        releasePreview = resolve;
      })
    : Promise.resolve();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const json = (value) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(value),
      });
    if (url.pathname.endsWith("regenerate-questions")) {
      const body =
        request.method() === "GET"
          ? Object.fromEntries(url.searchParams)
          : request.postDataJSON();
      requests.push({
        body,
        method: request.method(),
        headers: request.headers(),
      });
      const result = respond(body, requests.length);
      if (result === "lost") return route.abort("failed");
      if (result.modelJob?.state === "complete") ready = true;
      return result.error
        ? route.fulfill({
            status:
              result.error.code === "NOT_FOUND"
                ? 404
                : ["REVISION_CONFLICT", "NO_PAGE_TEXT"].includes(
                      result.error.code,
                    )
                  ? 409
                  : 403,
            json: result,
          })
        : json(result);
    }
    if (url.pathname.endsWith("initial-questions")) {
      initialReads++;
      return json(ready ? initial : null);
    }
    if (url.pathname.endsWith("archived-ocr"))
      return options.ocrEligible
        ? json({ contractVersion: version, progress: null })
        : route.fulfill({
            status: 403,
            json: { contractVersion: version, error: { code: "FORBIDDEN" } },
          });
    if (url.pathname.endsWith("pdf-annotations"))
      return json({
        contractVersion: version,
        materialVersionId: material,
        annotations: null,
      });
    if (url.pathname.endsWith("followups"))
      return json({ contractVersion: version, candidates: [] });
    if (url.pathname.endsWith("preview")) {
      previewReads++;
      await previewGate;
      return json({
        contractVersion: version,
        materialVersionId: material,
        personalOriginal: previewOriginal,
      });
    }
    if (url.pathname.endsWith("history"))
      return json({
        contractVersion: version,
        history: [
          {
            sessionId,
            revision,
            state: "active",
            createdAt: date,
            updatedAt: date,
            mode: "recall",
            summary: {
              materialVersionId: material,
              materialTitle: "Synthetic upload",
              answeredQuestions: 0,
              totalQuestions: 1,
              hasFeedback: false,
              status: "awaiting_answers",
              sourceAvailable: true,
              readOnly: false,
              continuation: {
                status: "awaiting_answers",
                label: "继续作答",
                detail: "还有题目未答完。",
                position: null,
                action: "resume",
                actionLabel: "继续作答",
              },
            },
          },
        ],
      });
    if (url.pathname.endsWith("session"))
      return json({ contractVersion: version, session });
    if (url.pathname.endsWith("recall"))
      return json({ contractVersion: version, mastery: [null] });
    return route.fulfill({
      status: 404,
      json: {
        contractVersion: version,
        error: { code: "NOT_FOUND", retryable: false, requestId: "synthetic" },
      },
    });
  });
  await page.goto(options.detail ? origin + "/?detail" : origin);
  await page
    .getByRole("button", {
      name: options.initialReady
        ? /^开始作答 · \d+ 题$/
        : /^(生成练习题|需要先补识别|开始生成)$/,
    })
    .waitFor();
  t.after(async () => {
    releasePreview?.();
    assert.deepEqual(errors, []);
    await context.close();
  });
  return {
    page,
    requests,
    reads: () => initialReads,
    previewReads: () => previewReads,
    releasePreview: (value) => {
      previewOriginal = value;
      releasePreview?.();
    },
  };
}
const start = (page) =>
  page.getByRole("button", { name: "生成练习题", exact: true }).click();
const check = (page) =>
  page.getByRole("button", { name: "查看生成进度", exact: true }).click();

for (const width of [390, 1366]) {
  test(`material unlocks both study modes without reload at ${width}px`, async (t) => {
    const { page, requests } = await open(
      t,
      (body) => {
        const result = status(body.operationId);
        result.draft.value.warnings = ["3 页未读到文字"];
        result.draft.value.recallQuestions = Array.from(
          { length: 7 },
          (_, i) => ({
            ...result.draft.value.recallQuestions[0],
            prompt: "Question " + i,
          }),
        );
        return result;
      },
      { detail: true },
    );
    await page.setViewportSize({ width, height: 844 });
    const drill = page.getByRole("button", { name: "去精细追问" });
    assert.equal(await drill.isDisabled(), true);
    assert.equal(requests.length, 0);
    await page.getByText(/产生费用/).waitFor();
    await page.getByRole("button", { name: "生成练习题", exact: true }).click();
    await page.getByText("已生成 7 题").waitFor();
    await page.getByText("3 页未读到文字").waitFor();
    assert.deepEqual(await page.evaluate(() => window.readyFor), [material, 7]);
    assert.equal(await drill.isEnabled(), true);
    const start = page.getByRole("button", { name: "开始练习", exact: true });
    assert.equal(await start.isEnabled(), true);
    await (width === 390 ? start : drill).click();
    assert.deepEqual(await page.evaluate(() => window.practice), [
      width === 390 ? "recall" : "drill",
      material,
    ]);
    assert.deepEqual(
      requests.map((r) => r.method),
      ["POST"],
    );
  });
}

test("only a bound not-sent proof enables a new explicit question operation", async (t) => {
  const { page, requests } = await open(
    t,
    (body, count) => {
      if (count === 1) return status(body.operationId, "failed");
      if (count === 2)
        return {
          ...status(body.operationId, "failed"),
          failureDiagnostic: "model_not_sent",
        };
      return status(body.operationId);
    },
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByRole("button", { name: "查看生成进度", exact: true }).click();
  await page.getByText(/已确认这次请求未发送给模型/).waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.waitForFunction(() => window.__ready > 0);
  assert.equal(requests[2].method, "POST");
  assert.notEqual(requests[2].body.operationId, requests[0].body.operationId);
});

test("unknown question delivery remains on the same operation", async (t) => {
  const { page, requests } = await open(
    t,
    (body) => status(body.operationId, "unknown"),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByRole("button", { name: "查看生成进度", exact: true }).click();
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET", "POST"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
  assert.equal(requests[2].body.operationId, requests[0].body.operationId);
  assert.equal(
    requests[2].headers["x-workbench-question-recovery"],
    "captured-v1",
  );
});
test("a stalled progress request releases the button and retains the operation", async (t) => {
  const { page, requests } = await open(
    t,
    (body) => status(body.operationId, "unknown"),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.evaluate(() => {
    const originalFetch = window.fetch;
    window.fetch = (url, options) =>
      options?.method === "GET" && String(url).includes("regenerate-questions")
        ? new Promise(() => {})
        : originalFetch(url, options);
  });
  await page.getByRole("button", { name: "查看生成进度", exact: true }).click();
  await page
    .getByText(/暂时无法读取生成进度，请稍后再查看。不会重复生成/)
    .waitFor({ timeout: 20_000 });
  assert.equal(
    await page
      .getByRole("button", { name: "查看生成进度", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(requests.length, 1);
  assert.equal(
    await page.evaluate(
      ([a, m]) => sessionStorage.getItem(`question-generation:${a}:${m}`),
      [account, material],
    ),
    requests[0].body.operationId,
  );
});
test("checking an unknown result reconnects a captured response without generating again", async (t) => {
  const { page, requests } = await open(
    t,
    (body, count) =>
      status(body.operationId, count < 3 ? "unknown" : "complete"),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByRole("button", { name: "查看生成进度", exact: true }).click();
  await page.waitForFunction(() => window.__ready > 0);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET", "POST"],
  );
  assert.ok(
    requests.every(
      (request) => request.body.operationId === requests[0].body.operationId,
    ),
  );
  assert.equal(
    requests[2].headers["x-workbench-question-recovery"],
    "captured-v1",
  );
});
test("explicit capture recovery uses the original operation and never starts a new one", async (t) => {
  const { page, requests } = await open(
    t,
    (body, count) =>
      count === 1
        ? status(body.operationId, "unknown")
        : status(body.operationId),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByRole("button", { name: "找回已有题目", exact: true }).click();
  await page.waitForFunction(() => window.__ready > 0);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "POST"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
  assert.equal(
    requests[1].headers["x-workbench-question-recovery"],
    "captured-v1",
  );
});

test("capture recovery reports queued remaining batches without another POST", async (t) => {
  const { page, requests } = await open(
    t,
    (body, count) =>
      status(body.operationId, count === 1 ? "unknown" : "queued"),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByRole("button", { name: "找回已有题目", exact: true }).click();
  await page
    .getByText("已找回已有题目，其他内容仍在处理中。", {
      exact: true,
    })
    .waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "POST"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
});

test("question discard notice remains visible after the saved questions load", async (t) => {
  const { page } = await open(
    t,
    (body) => {
      const result = status(body.operationId);
      result.draft.value.warnings = ["本次生成有 1 道题未通过核对，未保留。"];
      return result;
    },
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.waitForFunction(() => window.__ready > 0);
  await page
    .getByText("本次生成有 1 道题未通过核对，未保留。", { exact: true })
    .waitFor();
});

test("lost response reuses the exact operation and refreshes questions without losing an answer", async (t) => {
  const view = await open(t, (body, count) =>
    count === 1 ? "lost" : status(body.operationId),
  );
  const { page, requests } = view;
  const history = page.locator("details.learning-history");
  if (!(await history.evaluate((element) => element.open)))
    await history.locator("summary").click();
  await page
    .locator(".learning-history-card")
    .filter({
      has: page.getByRole("heading", { name: "Synthetic upload", exact: true }),
    })
    .getByRole("button", { name: "继续作答", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "继续答题", exact: true })
    .click();
  const answer = page.locator("textarea");
  await answer.fill("Keep this unsaved synthetic answer");
  const handle = await answer.elementHandle();
  await start(page);
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET"],
  );
  assert.deepEqual(requests[0].body, requests[1].body);
  assert.deepEqual(Object.keys(requests[0].body).sort(), [
    "contractVersion",
    "materialVersionId",
    "operationId",
  ]);
  assert.equal(requests[0].headers["x-workbench-csrf"], "synthetic-csrf");
  assert.equal(requests[0].body.materialVersionId, material);
  assert.equal(await answer.inputValue(), "Keep this unsaved synthetic answer");
  assert.equal(
    await handle.evaluate(
      (element) => element === document.querySelector("textarea"),
    ),
    true,
  );
  assert.equal(await page.evaluate(() => window.__ready), 1);
  assert.equal(
    view.reads(),
    2,
    "each initial-question revision is fetched once across both consumers",
  );
  await page
    .getByRole("region", { name: "补充回忆题", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(requests.length, 2);
  assert.equal(await answer.inputValue(), "Keep this unsaved synthetic answer");
});
test("running can be checked manually with the same operation", async (t) => {
  const { page, requests } = await open(t, (body, count) =>
    status(body.operationId, count === 1 ? "running" : "complete"),
  );
  await start(page);
  await page
    .getByRole("status")
    .filter({ hasText: "已提交，正在后台生成" })
    .waitFor();
  assert.equal(requests.length, 1);
  await check(page);
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  assert.deepEqual(requests[0].body, requests[1].body);
});
test("unknown never offers a new operation or automatically resends", async (t) => {
  const { page, requests } = await open(t, (body) =>
    status(body.operationId, "unknown"),
  );
  await start(page);
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(
    await page.getByRole("button", { name: "生成练习题", exact: true }).count(),
    0,
  );
  await check(page);
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.deepEqual(requests[0].body, requests[1].body);
});
test("failed without a not-sent proof preserves the operation and only permits a GET", async (t) => {
  const { page, requests } = await open(t, (body) =>
    status(body.operationId, "failed"),
  );
  await start(page);
  await page.getByText(/本次没有生成可用的回忆题/).waitFor();
  await check(page);
  await page.getByText(/本次没有生成可用的回忆题/).waitFor();
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
});

test("private original descriptor updates the stable preview without another access request", async (t) => {
  const view = await open(t, (body) => status(body.operationId), {
    holdPreview: true,
  });
  const preview = view.page.getByRole("region", {
    name: "此版本课件预览",
    exact: true,
  });
  await preview.getByText("正在读取本人资料状态。", { exact: true }).waitFor();
  const node = await preview.elementHandle();
  assert.equal(view.previewReads(), 1);
  view.releasePreview({ materialVersionId: material, receiptId, originalId });
  await preview
    .getByRole("link", { name: "我的私人原件", exact: true })
    .waitFor();
  assert.equal(
    await node.evaluate(
      (element) => element === document.querySelector(".material-preview"),
    ),
    true,
  );
  assert.equal(view.previewReads(), 1);
  assert.equal(view.requests.length, 0);
  // The existing scope reset is the current revocation boundary. A fresh null
  // descriptor must remove the old owner's link without a mutation or reupload.
  view.releasePreview(null);
  await view.page.evaluate(() => window.__setPreviewScope(1));
  await view.page.waitForFunction(
    () =>
      !document
        .querySelector(".material-preview")
        ?.textContent.includes("正在读取本人资料状态。"),
  );
  assert.equal(view.previewReads(), 2);
  await preview
    .getByRole("link", { name: "我的私人原件", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(view.requests.length, 0);
});

test("an identity or lifecycle scope change replaces preview state and reads a fresh personal descriptor", async (t) => {
  const view = await open(t, (body) => status(body.operationId));
  const preview = view.page.locator(".material-preview");
  await preview
    .getByText("正在读取本人资料状态。")
    .waitFor({ state: "hidden" });
  const node = await preview.elementHandle();
  await view.page.evaluate(() => window.__setPreviewScope(1));
  await view.page.waitForFunction(
    () =>
      !document
        .querySelector(".material-preview")
        ?.textContent.includes("正在读取本人资料状态。"),
  );
  assert.equal(
    await node.evaluate(
      (element) => element === document.querySelector(".material-preview"),
    ),
    false,
  );
  assert.equal(view.previewReads(), 2);
  assert.equal(view.requests.length, 0);
});
for (const mismatch of ["account", "material", "intent"]) {
  test(`rejects a mismatched ${mismatch} receipt`, async (t) => {
    const { page, requests } = await open(t, (body) => {
      const value = status(body.operationId, "running");
      if (mismatch === "account") value.receipt.accountId = setId;
      if (mismatch === "material") value.receipt.materialVersionId = setId;
      if (mismatch === "intent") delete value.modelJob.intent;
      return value;
    });
    await start(page);
    await page.getByText(/暂时无法读取生成进度/).waitFor();
    assert.equal(await page.evaluate(() => window.__ready || 0), 0);
    await check(page);
    await page.getByText(/暂时无法读取生成进度/).waitFor();
    assert.deepEqual(requests[0].body, requests[1].body);
  });
}

for (const [code, message] of [
  ["REVISION_CONFLICT", "确认状态暂不支持补题"],
  ["SOURCE_UNAVAILABLE", "原件当前不可用于补题"],
]) {
  test(`explains ${code} without starting a new operation`, async (t) => {
    const { page, requests } = await open(t, () => ({
      contractVersion: version,
      error: { code, retryable: false, requestId: "synthetic-request" },
    }));
    await start(page);
    await page.getByText(new RegExp(message)).waitFor();
    assert.equal(await page.evaluate(() => window.__ready || 0), 0);
    if (code === "SOURCE_UNAVAILABLE") {
      assert.deepEqual(
        requests.map((request) => request.method),
        ["POST"],
      );
      return;
    }
    await check(page);
    await page.getByText(new RegExp(message)).waitFor();
    assert.deepEqual(requests[0].body, requests[1].body);
  });
}

test("eligible OCR appears before generating so empty scans are not posted twice", async (t) => {
  const { page, requests } = await open(
    t,
    () => {
      throw new Error("regenerate must not run when OCR is already eligible");
    },
    { ocrEligible: true },
  );
  await page.getByText(/这份资料需要先补识别/).waitFor();
  await page
    .getByRole("button", { name: "补识别并生成练习", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "需要先补识别" }).isDisabled(),
    true,
  );
  assert.deepEqual(requests, []);
});

test("textless source exposes OCR without querying or resending the rejected operation", async (t) => {
  const { page, requests } = await open(
    t,
    (_body, count) => ({
      contractVersion: version,
      error: {
        code: count === 1 ? "NO_PAGE_TEXT" : "NOT_FOUND",
        retryable: false,
        requestId: "synthetic-request",
      },
    }),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByText(/这份资料没有可提取的文字/).waitFor();
  await page
    .getByRole("button", { name: "补识别并生成练习", exact: true })
    .waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST"],
  );
  assert.equal(
    await page.evaluate(
      ([a, m]) => localStorage.getItem(`question-generation:${a}:${m}`),
      [account, material],
    ),
    null,
  );
  assert.equal(await page.getByText(/这次生成还没有写入/).count(), 0);
  assert.equal(await page.evaluate(() => window.__ready || 0), 0);
});

test("unavailable source remains a clear pre-send refusal", async (t) => {
  const { page, requests } = await open(
    t,
    () => ({
      contractVersion: version,
      error: {
        code: "SOURCE_UNAVAILABLE",
        retryable: false,
        requestId: "synthetic-request",
      },
    }),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByText(/原件当前不可用于补题/).waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST"],
  );
  assert.equal(await page.getByText(/这次生成还没有写入/).count(), 0);
});

test("reload adopts the persisted unknown operation without opening a new attempt or automatic retry", async (t) => {
  const persistedOperation = setId;
  const { page, requests } = await open(t, () =>
    status(persistedOperation, "unknown"),
  );
  await start(page);
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.notEqual(requests[0].body.operationId, persistedOperation);
  await check(page);
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.equal(requests[1].body.operationId, persistedOperation);
  const postsBeforeReload = requests.filter(
    (request) => request.method === "POST",
  ).length;
  const urlBeforeReload = page.url();
  await page.reload();
  await page
    .getByRole("button", { name: "查看生成进度", exact: true })
    .waitFor();
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.equal(page.url(), urlBeforeReload);
  assert.equal(
    requests.filter((request) => request.method === "POST").length,
    postsBeforeReload,
    "reload must not automatically submit generation",
  );
  assert.equal(
    await page.getByRole("button", { name: "生成练习题", exact: true }).count(),
    0,
  );
  assert.equal(await page.getByText(/本次生成失败/).count(), 0);
  await check(page);
  assert.equal(page.url(), urlBeforeReload);
  await page.getByText(/暂时无法确认是否已生成/).waitFor();
  assert.equal(requests.at(-1)?.body.operationId, persistedOperation);
  assert.equal(
    await page
      .getByRole("status")
      .filter({ hasText: "已提交，正在后台生成" })
      .count(),
    0,
  );
});
test("an actual initial-question response hides generation and sends no generation request", async (t) => {
  const { page, requests } = await open(
    t,
    () => {
      throw Error("Existing questions must not regenerate");
    },
    { initialReady: true },
  );
  await page
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("region", { name: "补充回忆题", exact: true }).count(),
    0,
  );
  assert.equal(requests.length, 0);
});
test("provider 403 is shown without attempting capture recovery or resending", async (t) => {
  const { page, requests } = await open(
    t,
    (body) => ({
      ...status(body.operationId, "unknown"),
      providerRejection: "access_denied",
    }),
    { newLabels: true },
  );
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await page.getByText(/AI 服务商拒绝了这次请求/).waitFor();
  assert.equal(
    await page.getByRole("button", { name: /找回已有题目/ }).count(),
    0,
  );
  await page.getByRole("button", { name: "查看生成进度", exact: true }).click();
  await page.getByText(/费用状态仍待核对/).waitFor();
  assert.deepEqual(
    requests.map((request) => request.method),
    ["POST", "GET"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
  await page
    .getByRole("button", { name: "重新生成练习题", exact: true })
    .click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText(/费用状态仍待核对.*新的费用/).waitFor();
  await dialog.getByRole("button", { name: "取消" }).click();
  assert.equal(requests.length, 2);
  await page.getByRole("button", { name: "重新生成练习题" }).click();
  await dialog.getByRole("button", { name: "确认重新生成" }).click();
  await page.getByText(/费用状态仍待核对/).waitFor();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].method, "POST");
  assert.notEqual(requests[2].body.operationId, requests[0].body.operationId);
});

test("empty settled results require explicit consent even after refresh", async (t) => {
  const { page, requests } = await open(t, (body) => ({
    ...status(body.operationId, "failed"),
    failureDiagnostic: "recall_empty_settled",
  }));
  await start(page);
  const retry = page.getByRole("button", {
    name: "重新生成练习题",
    exact: true,
  });
  await retry.click();
  await page
    .getByRole("alertdialog")
    .getByText(/已计费.*新的费用/)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.reload();
  await retry.waitFor();
  assert.deepEqual(
    requests.map((row) => row.method),
    ["POST", "GET"],
  );
  assert.equal(requests[0].body.operationId, requests[1].body.operationId);
  await retry.click();
  await page.getByRole("button", { name: "确认重新生成" }).click();
  await page.getByText(/上次出题已计费/).waitFor();
  assert.deepEqual(
    requests.map((row) => row.method),
    ["POST", "GET", "POST"],
  );
  assert.notEqual(requests[2].body.operationId, requests[0].body.operationId);
});
