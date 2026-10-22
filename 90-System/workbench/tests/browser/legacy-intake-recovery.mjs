// Existing review/confirm/cancel routes, actual React and D1; synthetic seeding.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { recoveryFixture } from "../fixtures/legacy-recovery-fixture.mjs";
import { ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
const app = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

test("mobile legacy/failed draft review and UNKNOWN result recovery never resend a model and preserve paid uncertainty", async (t) => {
  const temp = fs.mkdtempSync("/tmp/legacy-recovery-browser-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let recognitionGate = null;
  let delayArchivedRead = false,
    failArchivedRead = false;
  let f,
    boot,
    loseConfirm = true,
    loseCancel = true,
    loseEnqueue = true;
  let continuingId = null,
    failContinuationConfirm = true;
  const calls = [],
    errors = [];
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === "/base.css") {
        const directory = app + "/dist/client/_next/static/css";
        res.setHeader("Content-Type", "text/css");
        res.end(
          fs.existsSync(directory)
            ? fs
                .readdirSync(directory)
                .filter((name) => name.endsWith(".css"))
                .map((name) => fs.readFileSync(directory + "/" + name, "utf8"))
                .join("\n")
            : "",
        );
        return;
      }
      if (req.url === "/harness.js" || req.url === "/harness.css") {
        res.setHeader(
          "Content-Type",
          req.url.endsWith(".js") ? "text/javascript" : "text/css",
        );
        res.end(fs.readFileSync(temp + req.url));
        return;
      }
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        calls.push({
          url: req.url,
          method: req.method,
          input: body.length ? JSON.parse(body.toString()) : null,
          csrf: req.headers["x-workbench-csrf"],
        });
        assert.ok(
          req.method === "GET" ||
            /\/intake\/(confirm|cancel)$/.test(req.url) ||
            (/\/intake\/(draft|enqueue)$/.test(req.url) &&
              JSON.parse(body.toString()).intakeId === continuingId) ||
            req.url.endsWith("/materials/eligibility"),
        );
        if (
          failContinuationConfirm &&
          req.url.endsWith("/intake/confirm") &&
          JSON.parse(body.toString()).intakeId === continuingId
        ) {
          failContinuationConfirm = false;
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              contractVersion: "unnc-stage2-v1",
              error: {
                code: "UNAVAILABLE",
                retryable: true,
                requestId: crypto.randomUUID(),
              },
            }),
          );
          return;
        }
        const response = await f.api.cloudRequest(
          new Request(f.origin + req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.method === "POST" ? { body } : {}),
          }),
          f.env,
        );
        if (
          response.ok &&
          ((loseConfirm && req.url.endsWith("/confirm")) ||
            (loseCancel && req.url.endsWith("/cancel")) ||
            (loseEnqueue && req.url.endsWith("/enqueue")))
        ) {
          if (req.url.endsWith("/confirm")) loseConfirm = false;
          else if (req.url.endsWith("/cancel")) loseCancel = false;
          else loseEnqueue = false;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{");
          return;
        }
        if (
          delayArchivedRead &&
          req.url.includes("/intake/status") &&
          req.url.includes(f.automaticDraft.intakeId)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (failArchivedRead) {
            failArchivedRead = false;
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                error: {
                  code: "UNAVAILABLE",
                  retryable: true,
                  requestId: crypto.randomUUID(),
                },
              }),
            );
            return;
          }
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.url !== "/") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.setHeader(
        "Set-Cookie",
        `workbench-local=${f.tokens.get(ALICE)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.boot=${JSON.stringify(boot)}</script><script src="/harness.js"></script>`,
      );
    } catch (error) {
      errors.push(error);
      res.writeHead(500);
      res.end("synthetic harness error");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  f = await recoveryFixture(t, {
    origin,
    beforeClassify: async () => {
      if (recognitionGate) {
        recognitionGate.started();
        await recognitionGate.wait;
      }
    },
  });
  const automaticRecord = await f.read(f.automaticDraft.intakeId);
  const originalWarnings = ["原文没有待办或截止日期", "原文未明确学年、学期"];
  automaticRecord.draft.value.warnings = originalWarnings;
  automaticRecord.draft.value.classification.confidence = "medium";
  automaticRecord.draft.value.tasks = [];
  automaticRecord.draft.value.recallQuestions = [
    {
      prompt: "请概括这份合成讲义的主要内容。",
      sources: automaticRecord.draft.value.classification.evidence,
    },
  ];
  automaticRecord.status.draft = structuredClone(automaticRecord.draft);
  automaticRecord.autoProcess.state = "needs_review";
  await f.save(automaticRecord);
  const { contractVersion, ...principal } = await (
    await f.call(ALICE, "/me")
  ).json();
  void contractVersion;
  boot = {
    principal,
    courses: [f.course],
    csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
  };
  const counts = { ...f.counters },
    fees = await f.fees(),
    originals = [...f.objects.entries()].map(([key, value]) => [
      key,
      Uint8Array.from(value),
    ]);
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';import '${app}/app/intake/processing-queue.css';createRoot(document.getElementById('root')).render(<ProcessingQueue {...window.boot} onCourses={()=>{document.body.dataset.courses='yes'}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={value=>window.protected=value} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: temp + "/harness.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [app + "/node_modules"],
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
    args: ["--no-sandbox"],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  let approveDialogs = true;
  const prompts = [];
  page.on("dialog", (dialog) => {
    prompts.push(dialog.message());
    return approveDialogs ? dialog.accept() : dialog.dismiss();
  });
  await page.goto(origin);
  const history = page.getByRole("region", {
    name: "待核对资料",
    exact: true,
  });
  const draftRow = history
    .locator("li")
    .filter({ hasText: "legacy-ready.pdf" });
  if (process.env.BROWSER_EVIDENCE_DIR) {
    fs.mkdirSync(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await draftRow.screenshot({
        path: `${process.env.BROWSER_EVIDENCE_DIR}/compact-card-${width}.png`,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await draftRow.getByRole("button", { name: "查看状态", exact: true }).click();
  await draftRow.getByText("上传名额：不占用", { exact: true }).waitFor();
  await draftRow.getByText("执行名额：不占用", { exact: true }).waitFor();
  await draftRow
    .locator(".legacy-intake-state")
    .getByText("待核对", { exact: true })
    .waitFor();
  await draftRow.getByRole("button", { name: "继续核对并归档" }).click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "确认保存资料与所选待办" })
    .waitFor();
  const primaryStyle = await dialog
    .getByRole("button", { name: "确认保存资料与所选待办" })
    .evaluate((element) => {
      const style = getComputedStyle(element),
        rect = element.getBoundingClientRect();
      return {
        background: style.backgroundColor,
        color: style.color,
        height: rect.height,
        inFooter: !!element.closest(".processing-review-footer"),
      };
    });
  assert.equal(primaryStyle.background, "rgb(22, 78, 71)");
  assert.equal(primaryStyle.color, "rgb(255, 255, 255)");
  assert.ok(primaryStyle.height >= 44);
  assert.equal(primaryStyle.inFooter, true);
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const lastField = dialog
      .locator(
        ".intake-draft input, .intake-draft select, .intake-draft textarea",
      )
      .last();
    await lastField.scrollIntoViewIfNeeded();
    assert.equal(
      await lastField.evaluate((element) => {
        const r = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
      true,
    );
    const footer = await dialog.locator("footer").boundingBox();
    assert.ok(footer.y >= 0 && footer.y + footer.height <= viewport.height);
  }
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "尝试自动整理" }).count(),
    0,
  );
  await dialog
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(f.course.courseId);
  await dialog.getByRole("button", { name: "确认保存资料与所选待办" }).click();
  await dialog.getByRole("button", { name: "确认上次保存结果" }).waitFor();
  await page.waitForFunction(() => window.protected === true);
  await dialog.getByRole("button", { name: "关闭核对" }).click();
  await draftRow.getByRole("button", { name: "继续核对并归档" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "确认上次保存结果" }).waitFor();
  await dialog.getByRole("button", { name: "确认上次保存结果" }).click();
  await draftRow.waitFor({ state: "hidden" });
  const confirmCalls = calls.filter((call) => call.url.endsWith("/confirm"));
  assert.equal(confirmCalls.length, 2);
  assert.deepEqual(confirmCalls[0].input, confirmCalls[1].input);
  const automatic = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-archive-failed.pdf" });
  await automatic
    .getByText("识别完成，请核对后归档。", { exact: false })
    .waitFor();
  await automatic.getByText("请核对资料分类。", { exact: true }).waitFor();
  assert.equal(
    await automatic
      .getByText("状态代码：INVALID_INPUT", { exact: true })
      .count(),
    0,
  );
  await automatic.getByRole("button", { name: "核对资料与待办" }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "确认保存资料与所选待办" })
    .waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  await dialog
    .getByText("识别完成，请核对后归档。", { exact: false })
    .waitFor();
  await dialog.getByText("请核对资料分类。", { exact: true }).waitFor();
  assert.equal(
    await dialog.getByText("请核对下方识别提示。", { exact: true }).count(),
    0,
  );
  assert.doesNotMatch(
    await dialog.textContent(),
    /只读状态|自动退额|无需重新识别/,
  );
  const retention = dialog.locator(".intake-retention");
  assert.equal(await retention.getAttribute("open"), null);
  if (process.env.BROWSER_EVIDENCE_DIR)
    await dialog.screenshot({
      path: `${process.env.BROWSER_EVIDENCE_DIR}/compact-review-390.png`,
    });
  await retention.getByText("暂存期限", { exact: true }).click();
  await retention.locator("time").waitFor();
  assert.match(await retention.textContent(), /北京时间/);
  assert.doesNotMatch(await retention.locator("time").textContent(), /T\d|Z$/);
  await dialog.getByText("含 1 道练习题", { exact: true }).waitFor();
  await dialog
    .getByText("本次只保存资料，不新增待办。", { exact: true })
    .waitFor();
  for (const warning of originalWarnings)
    await dialog.getByText(warning, { exact: true }).waitFor();
  assert.equal(
    (await f.read(f.automaticDraft.intakeId)).draft.value.classification
      .confidence,
    "medium",
  );
  await dialog
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(f.course.courseId);
  await dialog.getByRole("button", { name: "确认保存资料与所选待办" }).click();
  await automatic.getByRole("button", { name: "查看归档资料" }).waitFor();
  const retained = await f.read(f.automaticDraft.intakeId);
  assert.deepEqual(retained.draft.value.warnings, originalWarnings);
  assert.deepEqual(
    retained.draft.value.recallQuestions,
    automaticRecord.draft.value.recallQuestions,
  );
  const beforeView = calls.length;
  delayArchivedRead = true;
  failArchivedRead = true;
  await automatic.getByRole("button", { name: "查看归档资料" }).click();
  const archivedDialog = page.getByRole("dialog", {
    name: "已归档资料",
    exact: true,
  });
  await archivedDialog
    .getByText("正在读取资料记录…", { exact: true })
    .waitFor();
  const loadingBox = await archivedDialog.boundingBox();
  assert.equal(
    await archivedDialog
      .getByRole("combobox", { name: "课程", exact: true })
      .count(),
    0,
  );
  const evidence =
    process.env.BROWSER_EVIDENCE_DIR ?? "/tmp/course-ui-archived-details";
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: evidence + "/archived-loading-390.png" });
  await archivedDialog
    .getByText("资料记录读取失败，尚不能判断归档状态。", { exact: true })
    .waitFor();
  await page.screenshot({ path: evidence + "/archived-failed-390.png" });
  assert.equal(
    await archivedDialog
      .getByRole("combobox", { name: "课程", exact: true })
      .count(),
    0,
  );
  await archivedDialog
    .getByRole("button", { name: "重新读取资料记录", exact: true })
    .click();
  await archivedDialog
    .getByText("资料已归档，当前为只读详情。", { exact: true })
    .waitFor();
  const loadedBox = await archivedDialog.boundingBox();
  assert.ok(
    Math.abs(loadingBox.height - loadedBox.height) < 1 &&
      Math.abs(loadingBox.y - loadedBox.y) < 1,
  );
  assert.equal(
    await archivedDialog
      .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
      .count(),
    0,
  );
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: evidence + `/archived-loaded-${width}.png` });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    const footer = await archivedDialog.locator("footer").boundingBox();
    assert.ok(footer.y >= 0 && footer.y + footer.height <= 844);
  }
  delayArchivedRead = false;
  await archivedDialog
    .getByRole("button", { name: "关闭详情", exact: true })
    .click();
  assert.equal(
    calls
      .slice(beforeView)
      .every(
        (call) =>
          call.method === "GET" || call.url.endsWith("/materials/eligibility"),
      ),
    true,
  );

  const unknownRow = history
    .locator("li")
    .filter({ hasText: "legacy-unknown.pdf" });
  await unknownRow.getByRole("button", { name: "核对上次识别结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对上次识别结果" }).waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "尝试自动整理" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "重新验证并恢复" }).count(),
    0,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "确认保存资料与所选待办" })
      .isDisabled(),
    true,
  );
  await dialog.getByRole("button", { name: "核对上次识别结果" }).click();
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "取消处理", exact: true }).count(),
    0,
  );
  const unknownBefore = await f.read(f.unknownStatus.intakeId);
  const beforeCloseCalls = calls.length;
  await page.waitForFunction(() => window.protected === false);
  await dialog.getByRole("button", { name: "暂不处理，关闭面板" }).click();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(await f.read(f.unknownStatus.intakeId), unknownBefore);
  assert.equal(
    calls.slice(beforeCloseCalls).some((call) => call.method !== "GET"),
    false,
  );
  await unknownRow.getByRole("button", { name: "核对上次识别结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对上次识别结果" }).waitFor();
  await dialog.getByRole("button", { name: "关闭核对" }).click();

  // Only a synthetic fixture starts this single in-flight recognition. The UI
  // sees an expired-running read projection, closes it, then the same request
  // finishes through the actual validator/CAS with its original operation.
  const late = await f.stage("legacy-late-result.pdf");
  let release, started;
  const began = new Promise((resolve) => {
    started = resolve;
  });
  recognitionGate = {
    started,
    wait: new Promise((resolve) => {
      release = resolve;
    }),
  };
  const running = f.call(ALICE, "/intake/draft", {
    method: "POST",
    input: {
      contractVersion: late.contractVersion,
      operationId: late.modelJob.operationId,
      intakeId: late.intakeId,
      expectedRevision: late.revision,
    },
  });
  await began;
  const live = await f.read(late.intakeId);
  live.workDeadline = new Date(Date.now() - 1000).toISOString();
  await f.save(live);
  assert.equal((await f.status(late.intakeId)).modelJob.state, "unknown");
  await page.reload();
  const lateRow = history
    .locator("li")
    .filter({ hasText: "legacy-late-result.pdf" });
  await lateRow.getByRole("button", { name: "核对上次识别结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "暂不处理，关闭面板" }).waitFor();
  const lateBeforeClose = await f.read(late.intakeId);
  await dialog.getByRole("button", { name: "暂不处理，关闭面板" }).click();
  assert.deepEqual(await f.read(late.intakeId), lateBeforeClose);
  assert.equal(
    calls.some((call) => call.url.endsWith("/cancel")),
    false,
  );
  release();
  assert.equal((await running).status, 200);
  recognitionGate = null;
  const completed = await f.read(late.intakeId);
  assert.equal(completed.status.modelJob.state, "complete");
  assert.equal(
    completed.status.modelJob.operationId,
    late.modelJob.operationId,
  );
  assert.ok(completed.draft);
  await lateRow.getByRole("button", { name: "核对上次识别结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对上次识别结果" }).click();
  await dialog
    .getByText("识别完成，请核对后归档。", { exact: false })
    .waitFor();
  await dialog.getByRole("button", { name: "关闭核对" }).click();

  // A stale queued row must read UNKNOWN and stop before any new cancel POST.
  const stale = await f.stage("automatic-stale-unknown.pdf", true);
  await page.reload();
  const staleRow = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-stale-unknown.pdf" });
  await staleRow
    .getByRole("button", { name: "取消处理", exact: true })
    .waitFor();
  const staleRecord = await f.read(stale.intakeId);
  staleRecord.status.modelJob.state = "unknown";
  await f.save(staleRecord);
  await staleRow.getByRole("button", { name: "取消处理", exact: true }).click();
  await page
    .getByText("识别结果尚未确认，已保留等待结果的机会。", { exact: false })
    .waitFor();
  await staleRow.getByText("结果待确认", { exact: true }).waitFor();
  assert.equal(
    await staleRow
      .getByRole("button", { name: "取消处理", exact: true })
      .count(),
    0,
  );
  assert.equal(
    calls.some((call) => call.url.endsWith("/cancel")),
    false,
  );
  assert.deepEqual(await f.read(stale.intakeId), staleRecord);

  // Ordinary queued cancellation still works, including a lost response and
  // status reconciliation; UNKNOWN has never submitted a cancel request.
  const cancellable = await f.stage("automatic-cancellable.pdf", true);
  await page.reload();
  const cancelRow = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-cancellable.pdf" });
  await cancelRow
    .getByRole("button", { name: "取消处理", exact: true })
    .click();
  await cancelRow.getByRole("button", { name: "核对取消操作" }).waitFor();
  await page.waitForFunction(() => window.protected === true);
  await page
    .getByText(
      "取消结果尚未确认。请核对本次取消操作；不会重新识别，也不会新建其他取消请求。",
      { exact: true },
    )
    .waitFor();
  const beforeCancelReconcile = calls.length;
  await cancelRow.getByRole("button", { name: "核对取消操作" }).click();
  await cancelRow.getByText("已取消处理", { exact: true }).waitFor();
  const cancelled = calls.filter((call) => call.url.endsWith("/cancel"));
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].input.intakeId, cancellable.intakeId);
  assert.equal(
    calls.slice(beforeCancelReconcile).every((call) => call.method === "GET"),
    true,
  );
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  }
  assert.equal(f.counters.models, counts.models + 1);
  assert.equal(f.counters.parsers, counts.parsers + 3);
  assert.deepEqual(await f.fees(), fees);
  for (const [key, bytes] of originals)
    assert.deepEqual(f.objects.get(key), bytes);
  assert.equal(
    calls.some((call) => /\/intake\/(draft|resume|upload)$/.test(call.url)),
    false,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);

  // The legacy list uses the same authenticated cancel route. This fixture
  // has a saved draft with eight questions; no real user data is involved.
  const discard = await f.drafted("legacy-discard-eight.pdf");
  const discardRecord = await f.read(discard.intakeId);
  discardRecord.draft.value.recallQuestions = Array.from(
    { length: 8 },
    (_, i) => ({
      prompt: `Synthetic question ${i + 1}?`,
      sources: discardRecord.draft.value.classification.evidence,
    }),
  );
  discardRecord.status.draft = structuredClone(discardRecord.draft);
  discardRecord.status.failure = { code: "UNAVAILABLE", retryable: false };
  await f.save(discardRecord);
  const originalBytes = Uint8Array.from(
    f.objects.get(discardRecord.original.privateStorageKey),
  );
  await page.reload();
  const discardRow = history
    .locator("li")
    .filter({ hasText: "legacy-discard-eight.pdf" });
  const clearLabel = "取消并清除草稿和未归档题";
  await discardRow
    .getByRole("button", { name: clearLabel, exact: true })
    .waitFor();
  const beforeDecline = calls.length;
  approveDialogs = false;
  await discardRow
    .getByRole("button", { name: clearLabel, exact: true })
    .click();
  await page.waitForFunction(() => window.protected === false);
  assert.match(
    prompts.at(-1),
    /8 道未归档题目.*无法保证恢复.*历史记录保留.*不是移入回收站/,
  );
  assert.equal(
    calls.slice(beforeDecline).every((call) => call.method === "GET"),
    true,
  );
  assert.deepEqual(await f.read(discard.intakeId), discardRecord);
  approveDialogs = true;
  loseCancel = true;
  const beforeDiscard = calls.length;
  await discardRow
    .getByRole("button", { name: clearLabel, exact: true })
    .click();
  await discardRow
    .getByRole("button", { name: "核对取消操作", exact: true })
    .waitFor();
  await page.waitForFunction(() => window.protected === true);
  await page
    .getByRole("alert")
    .filter({ hasText: "取消结果尚未确认" })
    .waitFor();
  const cancelPosts = calls
    .slice(beforeDiscard)
    .filter((call) => call.url.endsWith("/cancel"));
  assert.equal(cancelPosts.length, 1);
  assert.equal(cancelPosts[0].csrf, boot.csrfToken);
  assert.equal(cancelPosts[0].input.expectedRevision, discard.revision);
  assert.match(cancelPosts[0].input.operationId, /^[a-f0-9-]{36}$/);
  const beforeDiscardReconcile = calls.length;
  await discardRow
    .getByRole("button", { name: "核对取消操作", exact: true })
    .click();
  await discardRow.waitFor({ state: "hidden" });
  await page.waitForFunction(() => window.protected === false);
  assert.equal(
    calls.slice(beforeDiscardReconcile).every((call) => call.method === "GET"),
    true,
  );
  const discarded = await f.read(discard.intakeId);
  assert.equal(discarded.status.state, "cancelled");
  assert.equal(discarded.draft, null);
  assert.equal(discarded.status.draft, null);
  assert.deepEqual(
    f.objects.get(discardRecord.original.privateStorageKey),
    originalBytes,
  );
  assert.ok(
    await f.client.metadata(discard.intakeId),
    "cancel preserves the history record",
  );

  // A stale legacy UNAVAILABLE row must not cancel a now-running model.
  const moving = await f.drafted("legacy-stale-running.pdf");
  await page.reload();
  const movingRow = history
    .locator("li")
    .filter({ hasText: "legacy-stale-running.pdf" });
  await movingRow
    .getByRole("button", { name: clearLabel, exact: true })
    .waitFor();
  const movingRecord = await f.read(moving.intakeId);
  movingRecord.status.modelJob.state = "running";
  movingRecord.status.failure = { code: "UNAVAILABLE", retryable: false };
  movingRecord.workDeadline = new Date(Date.now() + 60000).toISOString();
  await f.save(movingRecord);
  const beforeMoving = calls.length;
  await movingRow
    .getByRole("button", { name: clearLabel, exact: true })
    .click();
  await page
    .getByText("识别结果尚未确认，已保留等待结果的机会。", { exact: false })
    .waitFor();
  await movingRow.waitFor({ state: "hidden" });
  assert.equal(
    (await f.client.metadata(moving.intakeId)).modelState,
    "running",
  );
  assert.equal(
    calls.slice(beforeMoving).every((call) => call.method === "GET"),
    true,
  );
  assert.equal(
    await movingRow
      .getByRole("button", { name: clearLabel, exact: true })
      .count(),
    0,
  );
  assert.deepEqual(await f.read(moving.intakeId), movingRecord);
  assert.equal(
    await unknownRow
      .getByRole("button", { name: clearLabel, exact: true })
      .count(),
    0,
  );

  // New explicit continuation is separate from all UNKNOWN/read-only checks
  // above. No original user operation is cancelled or replayed by this test.
  const staged = await f.stage("legacy-unfinished.pdf", false, false);
  continuingId = staged.intakeId;
  const beforeContinue = { ...f.counters };
  const continuationUnknownBefore = await f.read(f.unknownStatus.intakeId);
  assert.ok(
    (await f.client.pending()).items.some(
      (item) => item.intakeId === continuingId,
    ),
  );
  await page.reload();
  const occupied = page.getByRole("region", {
    name: "占用上传名额的资料",
    exact: true,
  });
  const unfinished = occupied
    .locator("li")
    .filter({ hasText: "legacy-unfinished.pdf" });
  await unfinished
    .getByRole("button", { name: "查看状态", exact: true })
    .click();
  await unfinished.getByText("上传名额：占用", { exact: true }).waitFor();
  await unfinished.getByText("执行名额：不占用", { exact: true }).waitFor();
  await unfinished.getByRole("button", { name: "继续处理已有资料" }).click();
  dialog = page.getByRole("dialog");
  const continueButton = dialog.getByRole("button", {
    name: "交给云端继续处理",
  });
  await continueButton.waitFor();
  assert.equal((await f.status(continuingId)).state, "staged");
  assert.equal(f.counters.models, beforeContinue.models);
  assert.equal(
    await dialog
      .getByRole("button", { name: "确认保存资料与所选待办" })
      .count(),
    0,
  );
  await dialog
    .getByRole("combobox", { name: "后台处理课程" })
    .selectOption(f.course.courseId);
  await continueButton.click();
  const reconcileAcceptance = dialog.getByRole("button", {
    name: "核对上次后台受理",
  });
  await reconcileAcceptance.waitFor();
  assert.equal(f.counters.models, beforeContinue.models);
  await reconcileAcceptance.click();
  const acceptanceCalls = calls.filter((call) => call.url.endsWith("/enqueue"));
  assert.equal(acceptanceCalls.length, 2);
  assert.deepEqual(acceptanceCalls[0].input, acceptanceCalls[1].input);
  await dialog
    .getByText("云端已受理，将继续处理；可以关闭窗口，稍后在资料页查看进度。", {
      exact: true,
    })
    .waitFor();
  assert.equal(f.counters.models, beforeContinue.models);
  await dialog.getByRole("button", { name: "关闭核对" }).click();
  // Browser is closed while the durable worker processes the persisted intent.
  await page.close();
  await f.instance.automatic(false);
  assert.equal(f.counters.models, beforeContinue.models + 1);
  const reopened = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  reopened.on("pageerror", (error) => pageErrors.push(error.message));
  reopened.on("dialog", (dialog) => dialog.accept());
  await reopened.goto(origin);
  const queuedReview = reopened
    .locator(".processing-item")
    .filter({ hasText: "legacy-unfinished.pdf" });
  await queuedReview.getByRole("button", { name: "核对资料与待办" }).click();
  dialog = reopened.getByRole("dialog");
  await dialog
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(f.course.courseId);
  const saveButton = dialog.getByRole("button", {
    name: "确认保存资料与所选待办",
  });
  await saveButton.scrollIntoViewIfNeeded();
  await saveButton.evaluate(() => {
    const body = document.querySelector(".processing-review-body");
    body.scrollTop = body.scrollHeight;
  });
  assert.equal(await saveButton.isEnabled(), true);
  assert.equal(
    await saveButton.evaluate((element) => {
      const r = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      );
    }),
    true,
  );
  await saveButton.click();
  await dialog.getByRole("button", { name: "确认上次保存结果" }).waitFor();
  assert.equal((await f.status(continuingId)).state, "awaiting_confirmation");
  await dialog.getByRole("button", { name: "确认上次保存结果" }).click();
  await dialog.waitFor({ state: "hidden" });
  await queuedReview.getByText("已归档", { exact: true }).waitFor();
  const retried = calls.filter(
    (call) =>
      call.url.endsWith("/confirm") && call.input.intakeId === continuingId,
  );
  assert.equal(retried.length, 2);
  assert.deepEqual(retried[0].input, retried[1].input);
  assert.equal((await f.status(continuingId)).state, "committed");
  assert.ok(
    !(await f.client.pending()).items.some(
      (item) => item.intakeId === continuingId,
    ),
  );
  assert.equal(f.counters.models, beforeContinue.models + 1);
  assert.deepEqual(
    await f.read(f.unknownStatus.intakeId),
    continuationUnknownBefore,
  );
  assert.deepEqual(await f.fees(), fees);
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
});
