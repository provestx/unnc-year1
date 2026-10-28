// Actual queue components, HTTP auth/CSRF and local D1; synthetic uploads only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import {
  recoveryFixture,
  operation,
} from "../fixtures/legacy-recovery-fixture.mjs";
import { ALICE, BOB } from "../fixtures/stage2-runtime-fixture.mjs";
const app = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const gates = [];
const gate = () => {
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  gates.push(release);
  return { wait, release };
};

test("failed retained uploads have reachable exits, recover failed removal and fence late reads without replaying AI", async (t) => {
  const temp = fs.mkdtempSync("/tmp/retained-intake-exits-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let f,
    boot,
    rejectCancel = false,
    loseCancel = false,
    holdCancel = null,
    holdStatus = null,
    holdQueue = null;
  const calls = [],
    errors = [];
  const server = http.createServer(async (req, res) => {
    try {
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
        const input = body.length ? JSON.parse(body.toString()) : null;
        calls.push({ method: req.method, url: req.url, input });
        assert.ok(
          req.method === "GET" || req.url.endsWith("/intake/cancel"),
          "no model or archive POST",
        );
        if (req.url.endsWith("/intake/cancel") && holdCancel)
          await holdCancel.wait;
        let response;
        if (req.url.endsWith("/intake/cancel") && rejectCancel) {
          rejectCancel = false;
          response = Response.json(
            {
              contractVersion: "unnc-stage2-v1",
              error: {
                code: "UNAVAILABLE",
                retryable: true,
                requestId: crypto.randomUUID(),
              },
            },
            { status: 503 },
          );
        } else
          response = await f.api.cloudRequest(
            new Request(f.origin + req.url, {
              method: req.method,
              headers: req.headers,
              ...(req.method === "POST" ? { body } : {}),
            }),
            f.env,
          );
        if (req.url.endsWith("/intake/cancel") && loseCancel && response.ok) {
          loseCancel = false;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{");
          return;
        }
        if (holdStatus && req.url.includes("/intake/status")) {
          const held = holdStatus;
          holdStatus = null;
          held.enter.release();
          await held.finish.wait;
        }
        if (holdQueue && req.url.includes("/intake/queue")) {
          const held = holdQueue;
          holdQueue = null;
          held.enter.release();
          await held.finish.wait;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      res.setHeader(
        "Set-Cookie",
        `workbench-local=${f.tokens.get(ALICE)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.boot=${JSON.stringify({ ...boot, legacyOnly: req.url !== "/queue" })}</script><script src="/harness.js"></script>`,
      );
    } catch (error) {
      errors.push(error);
      res.writeHead(500);
      res.end("synthetic fixture error");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    gates.forEach((release) => release());
    server.closeAllConnections();
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  f = await recoveryFixture(t, { origin });
  const failed = [];
  for (const width of [375, 390, 1280]) {
    const status = await f.stage(`failed-recognition-${width}.pdf`);
    const record = await f.read(status.intakeId);
    record.status.modelJob.state = "failed";
    record.status.failure = { code: "UNSAFE_OUTPUT", retryable: false };
    await f.save(record);
    failed.push(record.status);
  }
  const unknownStatus = await f.stage("automatic-unknown.pdf", true);
  const unknown = await f.read(unknownStatus.intakeId);
  unknown.status.modelJob.state = "unknown";
  unknown.status.failure = { code: "UNAVAILABLE", retryable: false };
  unknown.autoProcess.state = "processing";
  await f.save(unknown);
  const notes = await f.read(f.automaticDraft.intakeId);
  notes.autoProcess.state = "needs_review";
  notes.draft.value.warnings = ["One synthetic note", "Another synthetic note"];
  notes.status.draft = structuredClone(notes.draft);
  await f.save(notes);
  const lateQueueStatus = await f.stage("late-queue-failed.pdf", true);
  const lateQueueRecord = await f.read(lateQueueStatus.intakeId);
  lateQueueRecord.status.modelJob.state = "failed";
  lateQueueRecord.status.failure = { code: "UNSAFE_OUTPUT", retryable: false };
  await f.save(lateQueueRecord);
  const { contractVersion, ...principal } = await (
    await f.call(ALICE, "/me")
  ).json();
  void contractVersion;
  boot = {
    principal,
    courses: [f.course],
    csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
  };
  const fees = await f.fees(),
    counts = { ...f.counters };
  const originals = [...f.objects.entries()].map(([key, bytes]) => [
    key,
    Array.from(bytes),
  ]);
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';createRoot(document.getElementById('root')).render(<ProcessingQueue {...window.boot} onCourses={()=>document.body.dataset.returned='yes'} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={value=>window.protected=value} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/>);`,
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
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  for (const [index, width] of [375, 390, 1280].entries()) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin);
    const region = page.getByRole("region", {
      name: "占用上传名额的资料",
      exact: true,
    });
    const row = region.locator("li").filter({
      has: page.getByRole("heading", {
        name: `failed-recognition-${width}.pdf`,
        exact: true,
      }),
    });
    await row
      .getByRole("button", { name: "移除上传记录", exact: true })
      .waitFor();
    await row.getByText("上传名额：占用", { exact: true }).waitFor();
    await row.getByText("识别失败", { exact: true }).waitFor();
    assert.doesNotMatch(await region.innerText(), /北京时间|读取于|刷新于/);
    if (index === 0) {
      holdStatus = { enter: gate(), finish: gate() };
      const held = holdStatus;
      await row.getByRole("button", { name: "查看保留记录" }).click();
      await held.enter.wait;
      await row.getByRole("button", { name: "返回记录列表" }).click();
      assert.equal(
        await row.getByRole("button", { name: "返回记录列表" }).count(),
        0,
      );
      assert.equal(
        await row
          .getByRole("button", { name: "查看保留记录" })
          .evaluate((button) => button === document.activeElement),
        true,
      );
      await region
        .getByRole("button", { name: "刷新占用名额资料", exact: true })
        .click();
      const refreshButton = region.getByRole("button", {
        name: "刷新占用名额资料",
        exact: true,
      });
      await refreshButton.waitFor();
      assert.equal(
        await row
          .getByRole("button", { name: "查看保留记录" })
          .evaluate((button) => button === document.activeElement),
        false,
        "later refresh does not steal focus back to a previous detail entry",
      );
      holdCancel = gate();
      rejectCancel = true;
      await row
        .getByRole("button", { name: "移除上传记录", exact: true })
        .click();
      await row
        .getByRole("button", { name: "正在移除…", exact: true })
        .waitFor();
      assert.equal(
        await row.getByRole("button", { name: "正在移除…" }).isDisabled(),
        true,
      );
      holdCancel.release();
      holdCancel = null;
      await page
        .getByRole("alert")
        .filter({ hasText: "本次移除尚未确认" })
        .waitFor();
      assert.notEqual(
        (await f.status(failed[index].intakeId)).state,
        "cancelled",
      );
      await page
        .getByRole("button", { name: "核对或重试移除", exact: true })
        .first()
        .click();
      await row.waitFor({ state: "detached" });
      const lateRead = page.waitForResponse(
        (response) =>
          response.url().includes("/intake/status") &&
          response.url().includes(failed[index].intakeId),
      );
      held.finish.release();
      await lateRead;
      assert.equal(
        await row.count(),
        0,
        "late details cannot revive a removed row",
      );
      const cancels = calls.filter((c) => c.url.endsWith("/cancel"));
      assert.equal(cancels.length, 2);
      assert.deepEqual(
        cancels[0].input,
        cancels[1].input,
        "retry keeps the original operation ID and revision",
      );
    } else {
      if (index === 1) loseCancel = true;
      await row
        .getByRole("button", { name: "移除上传记录", exact: true })
        .click();
      await row.waitFor({ state: "detached" });
      if (index === 1) {
        await page
          .getByRole("button", { name: "核对或重试移除", exact: true })
          .first()
          .click();
        await page
          .getByText("此条待处理记录已移除，原件按原暂存期限保留。", {
            exact: true,
          })
          .waitFor();
      }
    }
    assert.equal((await f.status(failed[index].intakeId)).state, "cancelled");
    assert.equal(
      (await f.client.metadata(failed[index].intakeId)).capacity.pending,
      false,
    );
    await region
      .getByRole("button", { name: "返回课程资料", exact: true })
      .click();
    assert.equal(
      await page.locator("body").getAttribute("data-returned"),
      "yes",
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  }
  holdQueue = { enter: gate(), finish: gate() };
  const heldQueue = holdQueue;
  await page.goto(origin + "/queue");
  await heldQueue.enter.wait;
  await page.getByText("上传名额占用情况", { exact: true }).click();
  const latePending = page
    .getByRole("region", { name: "占用上传名额的资料", exact: true })
    .locator("li")
    .filter({
      has: page.getByRole("heading", {
        name: "late-queue-failed.pdf",
        exact: true,
      }),
    });
  await latePending
    .getByRole("button", { name: "移除上传记录", exact: true })
    .click();
  const lateCard = page
    .locator(".processing-item")
    .filter({ hasText: "late-queue-failed.pdf" });
  await lateCard.getByText("已取消处理", { exact: true }).waitFor();
  const lateQueueRead = page.waitForResponse((response) =>
    response.url().includes("/intake/queue"),
  );
  heldQueue.finish.release();
  await lateQueueRead;
  await lateCard.getByText("已取消处理", { exact: true }).waitFor();
  const complete = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-archive-failed.pdf" });
  await complete
    .getByRole("button", { name: "查看结果", exact: true })
    .waitFor();
  await complete.getByText("识别完成", { exact: true }).waitFor();
  await complete.getByText(/2 条识别提示/).waitFor();
  assert.equal(
    await complete
      .getByText("识别结果附有提示，需要核对下方保留的原始提示。", {
        exact: true,
      })
      .isVisible(),
    false,
  );
  await complete.locator("summary").filter({ hasText: "处理详情" }).click();
  await complete
    .getByText("识别结果附有提示，需要核对下方保留的原始提示。", {
      exact: true,
    })
    .waitFor();
  const unknownRow = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-unknown.pdf" });
  await unknownRow.getByText("结果待确认", { exact: true }).waitFor();
  await unknownRow
    .getByRole("button", { name: "移除上传记录", exact: true })
    .click();
  await unknownRow.getByText("已取消处理", { exact: true }).waitFor();
  assert.equal(
    (await f.status(unknown.status.intakeId)).modelJob.state,
    "unknown",
  );
  assert.deepEqual(await f.fees(), fees);
  assert.equal(f.counters.models, counts.models);
  assert.equal(f.counters.parsers, counts.parsers);
  assert.deepEqual(
    [...f.objects.entries()].map(([key, bytes]) => [key, Array.from(bytes)]),
    originals,
  );
  const before = await f.snapshot();
  assert.equal(
    (
      await f.call(BOB, "/intake/cancel", {
        method: "POST",
        input: operation(await f.status(f.draftedStatus.intakeId)),
      })
    ).status,
    404,
  );
  const badCsrf = await f.request(ALICE, "/intake/cancel", {
    method: "POST",
    input: operation(await f.status(f.draftedStatus.intakeId)),
  });
  badCsrf.headers.delete("X-Workbench-CSRF");
  assert.equal((await f.api.cloudRequest(badCsrf, f.env)).status, 403);
  assert.deepEqual(await f.snapshot(), before);
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
});
