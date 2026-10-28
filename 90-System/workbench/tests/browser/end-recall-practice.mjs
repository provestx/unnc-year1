// Actual retained practice component + real client/queue, synthetic loopback service.
// Gated replies exercise immediate exit while preserving the original save operation.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "end-recall-")),
  dir = process.env.END_RECALL_EVIDENCE_DIR || "/tmp/unnc-end-recall";
fs.mkdirSync(dir, { recursive: true });
const owner = randomUUID(),
  material = randomUUID(),
  setId = randomUUID(),
  sid = randomUUID(),
  sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2].map((n) => ({
  questionId: "Q" + n,
  prompt: "Synthetic recall question " + n,
  sources,
}));
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "one",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const states = new Map();
const fresh = () => ({
  ownerId: owner,
  sessionId: sid,
  revision: randomUUID(),
  mode: "recall",
  source: {
    selection: {
      materialVersionId: material,
      setId,
      setRevision: "one",
      questionIds: ["Q1", "Q2"],
    },
    questions,
    fingerprint: "b".repeat(64),
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: "2026-10-28T10:00:00.000Z",
  updatedAt: "2026-10-28T10:00:00.000Z",
  archivedAt: null,
  retentionUntil: null,
});
const canonical = (value) =>
  JSON.stringify(value, function (_key, item) {
    return item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")),
        )
      : item;
  });
await build({
  stdin: {
    resolveDir: app,
    loader: "tsx",
    contents: `import{createRoot}from'react-dom/client';import{ViewReadCacheProvider}from'./hooks/use-retained-state';import{PrivateLearningPanel}from'./app/learning/PrivateLearningPanel';window.reports=[];window.closed=0;createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}'><button id='fullscreen' onClick={()=>document.documentElement.requestFullscreen()}>全屏</button><PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' mode='synthetic' presentation='practice' materialVersionId='${material}' practiceSessionId='${sid}' onViewReport={(...args)=>window.reports.push(args)} onSessionClose={()=>window.closed++} onProtectionChange={value=>window.protected=value}/></ViewReadCacheProvider>);`,
  },
  outfile: temp + "/harness.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  if (["/harness.js", "/harness.css"].includes(url.pathname)) {
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith("js") ? "text/javascript" : "text/css",
    );
    return res.end(fs.readFileSync(temp + url.pathname));
  }
  if (!url.pathname.startsWith("/api/")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{font-family:system-ui;margin:16px}*{box-sizing:border-box}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  }
  const state = states.get(req.headers["x-test-scenario"]);
  const json = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
  };
  if (url.pathname.endsWith("/history")) return json({ history: [] });
  if (url.pathname.endsWith("/initial-questions")) {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        setId,
        materialVersionId: material,
        revision: "one",
        provenance: "existing_verified",
        questions,
      }),
    );
  }
  if (url.pathname.endsWith("/session"))
    return json({ session: state.session });
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  delete body.contractVersion;
  const route = url.pathname.split("/").at(-1);
  state.posts.push({ route, ...body });
  if (state.gate) await state.gate;
  const prior = state.operations.get(body.operationId);
  if (prior) return json({ receipt: prior, session: state.session });
  if (body.expectedRevision !== state.session.revision)
    return json(
      {
        error: {
          code: "REVISION_CONFLICT",
          retryable: false,
          requestId: randomUUID(),
        },
      },
      409,
    );
  if (route === "answer")
    state.session.answers.push({
      answerId: randomUUID(),
      questionId: body.questionId,
      text: body.answer,
      savedAt: new Date().toISOString(),
      grade: null,
    });
  else if (route === "grade")
    state.session.job = {
      operationId: body.operationId,
      attemptId: randomUUID(),
      requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
      answerIds: state.session.answers.map((a) => a.answerId),
      state: "queued",
      delivery: "not_sent",
    };
  else throw Error("Unexpected mutation " + route);
  state.session.revision = randomUUID();
  const receipt = {
    status: "saved",
    operationId: body.operationId,
    requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
    sessionId: sid,
    revision: state.session.revision,
  };
  state.operations.set(body.operationId, receipt);
  if (state.loseReply) {
    state.loseReply = false;
    return json(
      {
        error: {
          code: "UNAVAILABLE",
          retryable: true,
          requestId: randomUUID(),
        },
      },
      503,
    );
  }
  return json({ receipt, session: state.session });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
const results = [];
const open = async (name, width, preset) => {
  const state = { session: fresh(), posts: [], operations: new Map() };
  preset?.(state);
  states.set(name, state);
  const context = await browser.newContext({
      viewport: { width, height: 844 },
      extraHTTPHeaders: { "x-test-scenario": name },
    }),
    page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", (r) => {
    assert.equal(new URL(r.request().url()).origin, origin);
    return r.continue();
  });
  await page.goto(origin);
  await page.getByRole("region", { name: "回忆练习作答页" }).waitFor();
  return { state, context, page, errors };
};
const ends = (page) =>
  page.getByRole("button", { name: "结束本次练习", exact: true });
const overview = (page) => page.getByRole("region", { name: "本轮练习概览" });
const addAnswers = (state) => {
  state.session.answers = questions.map((q) => ({
    answerId: randomUUID(),
    questionId: q.questionId,
    text: "Saved " + q.questionId,
    savedAt: state.session.createdAt,
    grade: null,
  }));
};
try {
  for (const width of [375, 390, 1280]) {
    const f = await open("success-" + width, width),
      { page, state } = f;
    try {
      await ends(page).first().click();
      await overview(page).waitFor();
      assert.equal(state.posts.length, 0);
      assert.match(await overview(page).innerText(), /已确认保存 0 \/ 2 题/);
      await page
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      const fields = page.getByRole("textbox");
      await fields.nth(0).fill("First unsaved synthetic answer");
      state.gate = new Promise((resolve) => (state.release = resolve));
      await fields.nth(1).fill("Second unsaved synthetic answer");
      await ends(page).first().click();
      await overview(page).waitFor();
      assert.equal(await page.evaluate(() => window.protected), true);
      assert.equal(await overview(page).locator("textarea").count(), 0);
      assert.equal(state.posts.filter((p) => p.route === "grade").length, 0);
      assert.equal(state.posts.filter((p) => p.route === "answer").length, 1);
      await page.screenshot({
        path: path.join(dir, `pending-${width}.png`),
        fullPage: true,
      });
      state.gate = null;
      state.release();
      await overview(page)
        .getByText("作答已自动保存并确认", { exact: true })
        .waitFor();
      assert.equal(state.session.answers.length, 2);
      assert.equal(state.posts.filter((p) => p.route === "answer").length, 2);
      assert.equal(state.session.state, "active");
      assert.equal(state.session.job, null);
      await page.screenshot({
        path: path.join(dir, `saved-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      assert.equal(
        await fields.nth(0).inputValue(),
        "First unsaved synthetic answer",
      );
      assert.equal(
        await fields.nth(1).inputValue(),
        "Second unsaved synthetic answer",
      );
      await ends(page).last().click();
      await page.reload();
      await overview(page).waitFor();
      assert.equal(state.posts.length, 2);
      assert.deepEqual(f.errors, []);
      results.push({
        width,
        exitBeforeReply: true,
        queuedAnswers: 2,
        duplicates: 0,
        activeRecordRetained: true,
        reloadOverview: true,
      });
    } finally {
      state.release?.();
      await f.context.close();
    }
  }
  const failed = await open("lost-save", 390),
    { page, state } = failed;
  try {
    state.loseReply = true;
    await page
      .getByRole("textbox")
      .first()
      .fill("Retained after lost save receipt");
    await ends(page).first().click();
    await overview(page).waitFor();
    const recovery = overview(page).getByRole("button", {
      name: "确认上次保存结果",
      exact: true,
    });
    await recovery.waitFor();
    await page.screenshot({
      path: path.join(dir, "failed-390.png"),
      fullPage: true,
    });
    await recovery.click();
    await overview(page)
      .getByText("作答已自动保存并确认", { exact: true })
      .waitFor();
    assert.equal(state.posts.length, 2);
    assert.equal(state.posts[0].operationId, state.posts[1].operationId);
    assert.equal(state.session.answers.length, 1);
    await page
      .getByRole("button", { name: "继续本轮作答", exact: true })
      .click();
    assert.equal(
      await page.getByRole("textbox").first().inputValue(),
      "Retained after lost save receipt",
    );
    assert.deepEqual(failed.errors, []);
    results.push({
      lostReceiptRecovery: true,
      sameOperationId: true,
      savedOnce: true,
    });
  } finally {
    await failed.context.close();
  }
  const grade = await open("grade-exit", 1280, addAnswers);
  try {
    const { page, state } = grade;
    await page.locator("#fullscreen").click();
    await page.waitForFunction(() => !!document.fullscreenElement);
    state.gate = new Promise((resolve) => (state.release = resolve));
    await page
      .getByRole("button", { name: "开始 AI 批改", exact: true })
      .click();
    await ends(page).first().click();
    await overview(page).waitFor();
    state.gate = null;
    state.release();
    await overview(page).locator('[data-learning-phase="queued"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.reports), []);
    assert.equal(await page.evaluate(() => !!document.fullscreenElement), true);
    assert.equal(state.posts.filter((p) => p.route === "grade").length, 1);
    assert.equal(
      await overview(page)
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .isEnabled(),
      true,
    );
    assert.deepEqual(grade.errors, []);
    results.push({
      gradingExit: true,
      lateReceiptDoesNotNavigate: true,
      gradePosts: 1,
    });
  } finally {
    grade.state.release?.();
    await grade.context.close();
  }
  for (const status of ["unknown", "archived"]) {
    const f = await open(status, 390, (state) => {
      addAnswers(state);
      if (status === "archived") {
        state.session.state = "archived";
        state.session.readOnly = true;
        state.session.archivedAt = "2026-10-28T10:00:00.000Z";
        state.session.retentionUntil = "2026-11-28T10:00:00.000Z";
      } else
        state.session.job = {
          operationId: randomUUID(),
          attemptId: randomUUID(),
          requestHash: "c".repeat(64),
          state: "unknown",
          delivery: "possibly_sent",
          answerIds: state.session.answers.map((a) => a.answerId),
        };
    });
    try {
      await ends(f.page).first().click();
      await overview(f.page).waitFor();
      assert.equal(f.state.posts.length, 0);
      assert.deepEqual(f.errors, []);
      results.push({ status, exitEnabled: true, posts: 0 });
    } finally {
      await f.context.close();
    }
  }
  console.log("PASS end recall practice", JSON.stringify(results));
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
