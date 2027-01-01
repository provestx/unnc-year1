import { browserCmaps } from "./pdf-cmaps.mjs";
// Actual React queue + IntakePanel and their CSS; synthetic GET-only HTTP data.
// No Worker, live session, model, confirmation or archive writes are exercised.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-review-dialog-")),
  evidence =
    process.env.BROWSER_EVIDENCE_DIR || "/tmp/unnc-processing-review-dialog",
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright"),
  VERSION = "unnc-stage2-v1",
  accountId = "11111111-1111-4111-8111-111111111111",
  courseId = "22222222-2222-4222-8222-222222222222",
  intakeId = (index) =>
    `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  courses = [
    {
      courseId,
      name: "Synthetic review course",
      code: "TEST",
      academicYear: "2026-2027",
      term: "semester_1",
      aliases: [],
    },
  ],
  principal = {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: "Synthetic_1",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: "synthetic-1",
  },
  queue = Array.from({ length: 20 }, (_, index) => ({
    intakeId: intakeId(index + 1),
    filename: `Synthetic ${index + 1}.pdf`,
    courseId,
    courseName: courses[0].name,
    uploadedAt: "2026-10-17T04:00:00.000Z",
    updatedAt: "2026-10-17T04:02:00.000Z",
    generateExercises: false,
    state: "needs_review",
    stage: null,
    errorCode: null,
    materialVersionId: null,
    reviewRequired: true,
  })),
  requests = [],
  errors = [],
  external = [],
  checks = [];
fs.mkdirSync(evidence, { recursive: true });

function status(id) {
  const evidence = [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }];
  return {
    contractVersion: VERSION,
    intakeId: id,
    revision: "intake-2",
    state: "awaiting_confirmation",
    attempt: 1,
    receipt: {
      receiptId: "77777777-7777-4777-8777-777777777777",
      intakeId: id,
      accountId,
      serverSha256: "d".repeat(64),
      byteLength: 32,
      originalId: "88888888-8888-4888-8888-888888888888",
      verifiedAt: "2026-10-17T04:00:00.000Z",
      materialVersionId: null,
      committedAt: null,
    },
    draft: {
      revision: "draft-1",
      value: {
        schemaVersion: VERSION,
        classification: {
          courseId,
          academicYear: "2026-2027",
          term: "semester_1",
          officialWeek: 3,
          materialType: "lecture",
          title: `Synthetic draft ${id}`,
          confidence: "medium",
          evidence,
        },
        tasks: [
          {
            draftTaskId: "33333333-3333-4333-8333-333333333333",
            title: "Synthetic task",
            kind: "preparation",
            deadline: { value: null, basis: "none" },
            body: "Synthetic private draft",
            evidence,
          },
        ],
        warnings: [],
      },
    },
    failure: null,
    retentionUntil: "2026-10-19T04:00:00.000Z",
  };
}

fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { createRoot } from "react-dom/client";
import { ProcessingQueue } from ${JSON.stringify(path.join(app, "app/intake/ProcessingQueue.tsx"))};
const root = createRoot(document.getElementById("root"));
window.__render = (key = "account-a") => root.render(<ProcessingQueue key={key}
  principal={${JSON.stringify(principal)}} csrfToken="synthetic-csrf" courses={${JSON.stringify(courses)}}
  onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{window.__archived = true;}}
  onBeforeWithdraw={async()=>false} onMaterialChange={()=>{}}
  onProtectionChange={(active)=>{window.__protected = active;}} />);
window.__render();
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  plugins: [browserCmaps],
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
let statusGate = null;
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://synthetic.invalid");
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    response.writeHead(200, {
      "Content-Type": url.pathname.endsWith(".css")
        ? "text/css"
        : "text/javascript",
    });
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
  } else if (url.pathname.startsWith("/api/")) {
    requests.push({
      method: request.method,
      path: url.pathname,
      intakeId: url.searchParams.get("intakeId"),
    });
    assert.equal(
      request.method,
      "GET",
      "the entry must never submit a mutation",
    );
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    if (url.pathname === "/api/local/v2/intake/queue")
      response.end(
        JSON.stringify({
          contractVersion: VERSION,
          items: queue,
          nextCursor: null,
        }),
      );
    else if (url.pathname === "/api/local/v2/intake/status") {
      if (statusGate) await statusGate;
      response.end(JSON.stringify(status(url.searchParams.get("intakeId"))));
    } else {
      response.statusCode = 404;
      response.end("{}");
    }
  } else {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html><head><link rel="stylesheet" href="/harness.css"><style>
      :root{--border:#d9e2dc;--card:#fff;--foreground:#16382b;--muted-foreground:#536b61;--primary:#246b4b}*{box-sizing:border-box}body{margin:0;padding:24px;background:#f4f7f4;font-family:Arial,sans-serif}button,input,select,textarea{font:inherit}button{cursor:pointer}#root{max-width:1000px;margin:auto}html:is([data-workbench-revalidating],[data-workbench-session-hidden],[data-workbench-maintenance]) #root{visibility:hidden}
      </style></head><body><button id="privacy-control">Synthetic session control</button><div id="root"></div><script src="/harness.js"></script></body></html>`);
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`,
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
    args: ["--no-sandbox"],
  });
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

async function open(page, entry) {
  await entry.click();
  const dialog = page.getByRole("dialog", {
    name: "核对资料",
    exact: true,
  });
  await dialog.waitFor();
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector(".processing-review-dialog h2"),
  );
  assert.equal(
    await dialog.evaluate((element) => element.matches(":modal")),
    true,
  );
  const box = await dialog.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height + 1);
  return dialog;
}

for (const width of [1280, 390, 320]) {
  test(`long-list review modal keeps drafts, guards and privacy at ${width}px`, async () => {
    const context = await browser.newContext({
      viewport: { width, height: 727 },
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    let releaseStatus = () => {};
    try {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await context.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === origin)
          return route.continue();
        external.push(route.request().url());
        return route.abort();
      });
      await page.goto(origin);
      const entries = page.getByRole("button", {
          name: "查看原件",
          exact: true,
        }),
        first = entries.first();
      await entries.last().waitFor();
      const allIds = new Set();
      for (let n = 0; n < 4; n++) {
        assert.equal(await entries.count(), 5);
        for (const id of await entries.evaluateAll((nodes) =>
          nodes.map((node) => node.dataset.guideReviewOpen),
        ))
          allIds.add(id);
        if (n < 3) await page.getByRole("button", { name: "下一页" }).click();
      }
      assert.deepEqual(allIds, new Set(queue.map((row) => row.intakeId)));
      for (let n = 0; n < 3; n++)
        await page.getByRole("button", { name: "上一页" }).click();
      assert.equal(
        await page.locator(".processing-review").count(),
        0,
        "no duplicate inline review",
      );
      statusGate = new Promise((resolve) => {
        releaseStatus = resolve;
      });
      let dialog = await open(page, first);
      const initialBox = await dialog.boundingBox();
      await dialog
        .locator('.intake-stored-loading[aria-busy="true"]')
        .waitFor();
      if (width === 390) {
        const reads = requests.filter((request) =>
          request.path.endsWith("/status"),
        ).length;
        await page.waitForTimeout(2700);
        assert.equal(
          await dialog
            .getByRole("button", { name: "重新读取", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await dialog.getByText("读取较慢", { exact: false }).count(),
          0,
        );
        await dialog
          .getByRole("button", { name: "关闭核对", exact: true })
          .click();
        dialog = await open(page, first);
        assert.equal(
          requests.filter((request) => request.path.endsWith("/status")).length,
          reads,
        );
      }
      assert.equal(await dialog.getByLabel("课程", { exact: true }).count(), 0);
      await page.screenshot({
        path: path.join(evidence, `review-loading-${width}.png`),
      });
      releaseStatus();
      statusGate = null;
      await dialog.getByLabel("待办标题", { exact: true }).waitFor();
      await page.waitForFunction(() => window.__protected === false);
      if (width === 390) {
        await dialog
          .getByRole("button", { name: "关闭核对", exact: true })
          .click();
        await page.route(
          "**/api/local/v2/intake/status?*",
          (route) =>
            route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({
                contractVersion: VERSION,
                error: {
                  code: "UNAVAILABLE",
                  retryable: true,
                  requestId: "synthetic",
                },
              }),
            }),
          { times: 1 },
        );
        dialog = await open(page, entries.nth(1));
        await dialog
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await dialog.getByLabel("待办标题", { exact: true }).waitFor();
        await dialog
          .getByRole("button", { name: "关闭核对", exact: true })
          .click();
        dialog = await open(page, first);
        await dialog.getByLabel("待办标题", { exact: true }).waitFor();
      }
      const unexpectedPrompts = [];
      const rejectUnexpectedPrompt = async (prompt) => {
        unexpectedPrompts.push(prompt.message());
        await prompt.dismiss();
      };
      page.on("dialog", rejectUnexpectedPrompt);
      await dialog
        .getByRole("button", { name: "关闭核对", exact: true })
        .click();
      dialog = await open(page, entries.nth(1));
      await dialog.getByLabel("待办标题", { exact: true }).waitFor();
      await page.waitForFunction(() => window.__protected === false);
      await dialog
        .getByRole("button", { name: "关闭核对", exact: true })
        .click();
      dialog = await open(page, first);
      await dialog.getByLabel("待办标题", { exact: true }).waitFor();
      assert.deepEqual(
        unexpectedPrompts,
        [],
        "viewing stored drafts is not an unsaved edit",
      );
      page.off("dialog", rejectUnexpectedPrompt);
      const loadedBox = await dialog.boundingBox();
      assert.ok(
        Math.abs(loadedBox.height - initialBox.height) < 1 &&
          Math.abs(loadedBox.y - initialBox.y) < 1,
        "async content must not resize/recenter the dialog",
      );
      await page.screenshot({
        path: path.join(evidence, `review-${width}.png`),
      });
      const title = dialog.getByLabel("待办标题", { exact: true });
      await dialog.getByRole("checkbox", { name: "保存待办 1" }).check();
      await title.fill("Synthetic retained unsaved draft");
      await page.waitForFunction(() => window.__protected === true);
      await title.evaluate((element) => {
        window.__draftInput = element;
      });
      assert.equal(
        await dialog
          .locator(".processing-review-body")
          .evaluate((element) => element.scrollHeight > element.clientHeight),
        true,
      );
      await dialog.locator(".processing-review-body").evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const close = dialog.getByRole("button", {
        name: "关闭核对",
        exact: true,
      });
      const closeBox = await close.boundingBox();
      assert.ok(
        closeBox.y >= 0 && closeBox.y + closeBox.height <= 727,
        "close stays visible while scrolling",
      );
      await close.click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        await first.evaluate((element) => element === document.activeElement),
        true,
      );
      assert.equal(
        await page.evaluate(() => window.__protected),
        true,
        "closing retains leave protection",
      );
      const reads = requests.filter((request) =>
        request.path.endsWith("/status"),
      ).length;
      dialog = await open(page, first);
      await dialog.evaluate((element) =>
        element.dispatchEvent(new Event("close")),
      );
      assert.equal(
        await dialog.evaluate((element) => element.matches(":modal")),
        true,
        "a late native close event must not close a reopened dialog",
      );
      assert.equal(
        await title.evaluate(
          (element) =>
            element === window.__draftInput &&
            element.value === "Synthetic retained unsaved draft",
        ),
        true,
      );
      assert.equal(
        requests.filter((request) => request.path.endsWith("/status")).length,
        reads,
        "same ID reopen does not reload or remount",
      );
      assert.equal(await first.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        await first.evaluate((element) => element === document.activeElement),
        true,
      );
      const cancelSwitch = async (prompt) => {
        assert.match(prompt.message(), /尚未保存.*切换资料/);
        await prompt.dismiss();
      };
      page.once("dialog", cancelSwitch);
      await entries.nth(1).click();
      assert.equal(await dialog.isVisible(), false);
      assert.equal(
        requests.filter((request) => request.path.endsWith("/status")).length,
        reads,
      );
      dialog = await open(page, first);
      assert.equal(
        await title.inputValue(),
        "Synthetic retained unsaved draft",
      );
      for (const attribute of [
        "data-workbench-revalidating",
        "data-workbench-session-hidden",
        "data-workbench-maintenance",
      ]) {
        await page.evaluate(
          (attribute) => document.documentElement.setAttribute(attribute, ""),
          attribute,
        );
        await page.waitForFunction(
          () => !document.querySelector(".processing-review-dialog").open,
        );
        assert.equal(
          await page.locator("dialog:modal").count(),
          0,
          "privacy releases native modal inert",
        );
        assert.equal(
          await page.evaluate(() => !!document.activeElement?.closest("#root")),
          false,
          "privacy close must not focus concealed private controls",
        );
        await page.locator("#privacy-control").click();
        assert.equal(
          await page
            .locator("#privacy-control")
            .evaluate((element) => document.activeElement === element),
          true,
        );
        await page.evaluate(
          (attribute) => document.documentElement.removeAttribute(attribute),
          attribute,
        );
        assert.equal(
          await dialog.isVisible(),
          false,
          "gate clearance must not resurrect modal",
        );
        dialog = await open(page, first);
        assert.equal(
          await title.evaluate((element) => element === window.__draftInput),
          true,
        );
      }
      assert.equal(await page.evaluate(() => window.__archived), undefined);
      assert.ok(
        (await page.evaluate(() => document.documentElement.scrollWidth)) <=
          width,
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.evaluate(() => window.__render("account-b"));
      await page.waitForFunction(() => !window.__draftInput.isConnected);
      assert.equal(
        await page.locator(".processing-review-dialog").count(),
        0,
        "identity-bound remount clears previous review",
      );
      checks.push({
        width,
        longList: true,
        retainedDraftNode: true,
        noReload: true,
        protectedCancel: true,
        privacyGates: 3,
        identityReset: true,
      });
    } finally {
      releaseStatus();
      statusGate = null;
      await context.close();
    }
  });
}

test("review entry makes no mutations, external calls or browser errors", () => {
  assert.equal(
    requests.every((request) => request.method === "GET"),
    true,
  );
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.equal(checks.length, 3);
  fs.writeFileSync(
    path.join(evidence, "report.json"),
    JSON.stringify(
      {
        checks,
        requests: requests.length,
        writes: 0,
        external,
        errors,
        limitation:
          "Actual React components and CSS, synthetic GET-only queue/status fixtures. No Worker, production, confirmation, archive, model or billing acceptance is claimed.",
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks,
      requests: requests.length,
      writes: 0,
      external: 0,
      errors: 0,
    }),
  );
});

test("phone review puts editable material and actual questions above the fold", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 704 } });
  const filename = "IWA Draft_" + "abc123".repeat(9) + ".docx";
  const prompts = [
    "机会成本和会计成本有什么区别？",
    "为什么决策时不应考虑沉没成本？",
    "如何判断下一单位产品是否值得生产？",
    "假设其他条件保持不变，".repeat(12) + "边际成本如何影响最优产量？",
    "哪些因素会使供给曲线移动？",
    "价格弹性如何影响总收入？",
    "固定成本变化如何影响短期供给？",
  ];
  try {
    page.setDefaultTimeout(10000);
    await page.route("**/intake/queue?*", (route) =>
      route.fulfill({
        json: {
          contractVersion: VERSION,
          items: [{ ...queue[0], generateExercises: true, filename }],
          nextCursor: null,
        },
      }),
    );
    await page.route("**/intake/status?*", (route) => {
      const data = status(queue[0].intakeId);
      data.retentionUntil = "2099-10-19T04:00:00.000Z";
      data.modelJob = {
        operationId: intakeId(90),
        state: "complete",
        revision: data.revision,
        attempt: data.attempt,
      };
      const draft = data.draft.value;
      draft.classification.title = "微观经济学笔记";
      draft.tasks = [];
      draft.warnings = ["请核对图表中的数字。"];
      draft.recallQuestions = prompts.map((prompt) => ({
        prompt,
        sources: [
          {
            page: 3,
            unit: "slide",
            excerpt: "机会成本是放弃的最佳替代方案的价值。",
          },
        ],
      }));
      return route.fulfill({ json: data });
    });
    await page.goto(origin);
    const dialog = await open(
      page,
      page.getByRole("button", { name: "查看结果", exact: true }).first(),
    );
    await dialog.getByText(prompts[0], { exact: true }).waitFor();
    for (const width of [390, 320, 768]) {
      await page.setViewportSize({ width, height: 704 });
      await page.screenshot({
        path: path.join(evidence, "questions-" + width + ".png"),
      });
      const footer = await dialog
        .locator(".processing-review-footer")
        .boundingBox();
      const q = await dialog
        .getByText(prompts[0], { exact: true })
        .boundingBox();
      assert.ok(
        q.y + q.height <= footer.y,
        "first question above save controls",
      );
      assert.equal(
        await dialog
          .locator(".processing-review-body")
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        true,
      );
    }
    let confirmation;
    page.once("dialog", async (prompt) => {
      confirmation = prompt.message();
      await prompt.dismiss();
    });
    await dialog.getByRole("button", { name: "删除草稿" }).click();
    assert.match(confirmation, /原文件/);
    await dialog.getByText(prompts[0], { exact: true }).click();
    await dialog
      .getByText("机会成本是放弃的最佳替代方案的价值。")
      .first()
      .waitFor();
    await dialog.getByText("第 3 张幻灯片").first().waitFor();
    await dialog.getByText("查看其余 4 道题").click();
    const longPrompt = dialog.getByText(prompts[3], { exact: true });
    const collapsed = await longPrompt.boundingBox();
    await longPrompt.click();
    assert.ok((await longPrompt.boundingBox()).height > collapsed.height);
    await dialog.getByText(prompts[6], { exact: true }).waitFor();
    await dialog.getByText("原文件与保存期限").click();
    await dialog.locator(".intake-file-details").getByText(filename).waitFor();
  } finally {
    await page.close();
  }
});
