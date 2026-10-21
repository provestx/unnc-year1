// Actual React/public handler/local D1; known synthetic material/model only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const executablePath = "/usr/bin/chromium";
const sourceFiles = [
  "scripts/stage2-preview.mjs",
  "tests/fixtures/stage3-runtime-fixture.mjs",
  "tests/fixtures/stage2-runtime-fixture.mjs",
  "tests/browser/stage3-learning.mjs",
  "app/stage2-workspace.tsx",
  "app/learning/PrivateLearningPanel.tsx",
  "app/materials/material-preview.tsx",
  "lib/materials/display.ts",
  "lib/learning/client.ts",
  "cloud/stage2-router.ts",
  "cloud/stage2-runtime.ts",
  "cloud/learning/budget-bridge.ts",
  "cloud/learning/commit-guard.ts",
  "cloud/intake/budget.ts",
  "cloud/migrations/stage3-drafts/0009-private-learning.sql",
  "package-lock.json",
];
let browser;
before(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  console.log(
    "STAGE3_BROWSER_PROVENANCE " +
      JSON.stringify({
        sha: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        status: execFileSync("git", ["status", "--porcelain"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        node: process.version,
        browser: browser.version(),
        browserPath: executablePath,
        runtime: "actual isolated Miniflare D1",
        model: "synthetic; loopback HTTP only",
        sources: Object.fromEntries(
          sourceFiles.map((file) => [
            file,
            createHash("sha256")
              .update(fs.readFileSync(path.join(app, file)))
              .digest("hex"),
          ]),
        ),
      }),
  );
});
after(async () => browser?.close());

async function open(t) {
  const preview = await startStage2Preview({
    learning: true,
    runtime: "D1",
    mode: "synthetic",
  });
  const context = await browser.newContext();
  const external = [];
  const errors = [];
  const apiHeaders = [];
  const apiResponses = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== preview.origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (
      pathname.startsWith("/api/local/v2/learning/") ||
      pathname === "/api/local/v2/materials/preview" ||
      pathname === "/api/local/v2/materials/mine"
    ) {
      apiHeaders.push({ pathname, headers: response.headers() });
      apiResponses.push({ pathname, status: response.status() });
    }
  });
  t.after(async () => {
    await context.close();
    await preview.close();
  });
  await page.goto(preview.origin + "/demo/as?actor=alice");
  await page.getByRole("heading", { name: "隔离预览 · Provestx" }).waitFor();
  const panel = page.getByRole("region", { name: "我的私人练习", exact: true });
  await panel.waitFor();
  await panel.getByText("暂无练习记录。", { exact: true }).waitFor();
  await panel
    .getByText(
      "上传内容会交给 DeepSeek 识别；内测期间管理员可以查看你的作答，用于改进",
      { exact: true },
    )
    .waitFor();
  await panel
    .getByText("作答、评分和掌握情况保存到本人网站账号。", { exact: true })
    .waitFor();
  await panel
    .getByText("模拟评分预览：结果仅用于开发验证，没有调用真实 AI。", {
      exact: true,
    })
    .waitFor();
  return {
    preview,
    context,
    page,
    panel,
    external,
    errors,
    apiHeaders,
    apiResponses,
  };
}
async function api(page, pathname, body) {
  return page.evaluate(
    async ({ pathname, body }) => {
      const response = await fetch(pathname, {
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": window.__csrf,
              },
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                ...body,
              }),
            }),
      });
      const contentType = response.headers.get("content-type");
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        value: contentType?.includes("application/json")
          ? await response.json()
          : null,
      };
    },
    { pathname, body },
  );
}
async function upload(view, taskTitle) {
  const { page } = view;
  // Authenticate the synthetic actor and prepare material through the real
  // intake/confirm API. The separate intake suites cover the upload/review UI.
  const fixture = view.preview.fixture;
  const cookies = await view.context.cookies();
  const token = cookies.find(
    (cookie) => cookie.name === "workbench-local",
  )?.value;
  const actor = [...fixture.tokens].find(([, value]) => value === token)?.[0];
  assert.ok(actor);
  const status = await fixture.upload(actor);
  const input = fixture.confirmation(status);
  input.tasks[0].title = taskTitle;
  const response = await fixture.call(actor, "/intake/confirm", {
    method: "POST",
    input,
  });
  assert.equal(response.status, 200);
  await fixture.flush();
  await page.reload();
  await page
    .getByRole("region", { name: "本人已上传课件", exact: true })
    .getByRole("button", { name: "synthetic.pdf", exact: true })
    .click();
  const original = page.locator(
    '.material-preview a[href^="/api/local/v2/materials/original?originalId="]',
  );
  await original.waitFor();
  assert.equal(await original.getAttribute("data-preferred"), "true");
  const clean = page.getByRole("link", { name: /^净副本/ });
  await clean.first().waitFor();
  assert.equal(await clean.first().getAttribute("data-preferred"), "false");
  await view.panel
    .getByRole("button", { name: "开始个人练习", exact: true })
    .waitFor({ timeout: 40000 });
  const originalHref = await original.getAttribute("href");
  const history = await api(page, "/api/local/v2/learning/history");
  assert.equal(history.status, 200);
  return { originalHref };
}
async function begin(view) {
  await view.panel
    .getByRole("button", { name: "开始个人练习", exact: true })
    .click();
  await view.panel.getByLabel("我的新作答", { exact: false }).waitFor();
  const history = await api(view.page, "/api/local/v2/learning/history");
  assert.equal(history.status, 200);
  assert.equal(history.value.history.length, 1);
  return history.value.history[0].sessionId;
}
async function save(view, answer) {
  await view.panel.getByLabel("我的新作答", { exact: false }).fill(answer);
  await view.panel
    .getByRole("button", { name: "保存本题作答", exact: true })
    .click();
  await savedAnswer(view.panel, answer).waitFor();
}
function savedAnswer(panel, answer) {
  return panel
    .getByRole("heading", { name: "最近保存的本人作答", exact: true })
    .locator("..")
    .getByText(answer, { exact: true });
}
async function graded(view, sessionId) {
  try {
    await view.panel.getByText(/评分：正确/).waitFor();
    await view.panel.getByText(/掌握情况：掌握/).waitFor();
  } catch (error) {
    const persisted = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    const session = persisted.value?.session;
    console.log(
      "STAGE3_SYNTHETIC_GRADE_DIAGNOSTIC " +
        JSON.stringify({
          alerts: await view.panel.getByRole("alert").allTextContents(),
          statuses: await view.panel.getByRole("status").allTextContents(),
          apiResponses: view.apiResponses,
          sessionReadStatus: persisted.status,
          job: session?.job && {
            state: session.job.state,
            delivery: session.job.delivery,
          },
          answerGrades: session?.answers.map((answer) =>
            answer.grade ? answer.grade.verdict : null,
          ),
          syntheticSendCount: view.preview.fixture.sendCount,
          previewFailures: view.preview.failures,
        }),
    );
    throw error;
  }
}
async function invariant(view) {
  assert.deepEqual(view.external, [], "browser attempted non-loopback request");
  assert.deepEqual(view.errors, [], "unexpected React/browser page exception");
  assert.deepEqual(view.preview.failures, [], "preview/background failure");
  assert.ok(view.apiHeaders.length > 0);
  for (const { pathname, headers } of view.apiHeaders) {
    assert.match(headers["cache-control"], /private.*no-store/, pathname);
    assert.match(headers.vary, /Cookie/i, pathname);
  }
  assert.deepEqual(
    await view.page.evaluate(async () => ({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      databases: (await indexedDB.databases()).map((database) => database.name),
    })),
    { local: [], session: [], databases: [] },
  );
}
test("D1 UI: quota denial retains both saved and unsaved answers and retries only the original operation", async (t) => {
  const view = await open(t);
  await upload(view, "Synthetic quota boundary task");
  await begin(view);
  await save(view, "SYNTHETIC_SAVED_BEFORE_QUOTA");
  const input = view.panel.getByLabel("我的新作答", { exact: false });
  await input.fill("SYNTHETIC_UNSAVED_AT_QUOTA");
  const bodies = [];
  const before = view.preview.fixture.sendCount;
  await view.page.route("**/api/local/v2/learning/grade", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 429,
      contentType: "application/json",
      headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        remaining: {
          day: "2026-10-14",
          questions: 0,
          practiceCostMicros: 0,
          dailyCostMicros: 3_000_000,
          totalCostMicros: 93_000_000,
        },
        error: {
          code: "USAGE_LIMIT",
          retryable: false,
          requestId: "99999999-9999-4999-8999-999999999999",
        },
      }),
    });
  });
  await view.panel
    .getByRole("button", { name: "模拟批改已保存作答", exact: true })
    .click();
  await view.panel
    .getByRole("alert")
    .filter({ hasText: "此轮未发送" })
    .waitFor();
  assert.equal(await input.inputValue(), "SYNTHETIC_UNSAVED_AT_QUOTA");
  await savedAnswer(view.panel, "SYNTHETIC_SAVED_BEFORE_QUOTA").waitFor();
  await view.panel
    .getByRole("status")
    .filter({ hasText: "剩余 0/100 题" })
    .waitFor();
  await view.panel
    .getByRole("button", { name: "查看上次批改状态", exact: true })
    .click();
  await view.panel
    .getByRole("alert")
    .filter({ hasText: "此轮未发送" })
    .waitFor();
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(await input.inputValue(), "SYNTHETIC_UNSAVED_AT_QUOTA");
  assert.equal(
    view.preview.fixture.sendCount,
    before,
    "quota denial must not invoke even the synthetic model",
  );
  await invariant(view);
});

test(
  "D1 UI: uploaded exact source opens private practice, grades, survives reload and archive/restore",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const { originalHref } = await upload(view, "SYNTHETIC_PRIVATE_TASK_ALICE");
    const sessionId = await begin(view);
    await save(view, "SYNTHETIC_SOURCE_ONLY");
    await view.panel
      .getByRole("button", { name: "模拟批改已保存作答", exact: true })
      .click();
    await graded(view, sessionId);
    assert.equal(view.preview.fixture.sendCount, 1);
    await view.page.reload();
    await view.page
      .getByRole("region", { name: "本人已上传课件", exact: true })
      .getByRole("button", { name: "synthetic.pdf", exact: true })
      .click();
    const restoredOriginal = view.page
      .getByRole("region", { name: "当前本人课件", exact: true })
      .locator('a[href^="/api/local/v2/materials/original?originalId="]');
    await restoredOriginal.waitFor();
    assert.equal(await restoredOriginal.getAttribute("href"), originalHref);
    assert.equal(await restoredOriginal.getAttribute("data-preferred"), "true");
    await view.panel
      .getByRole("button", { name: "开始个人练习", exact: true })
      .waitFor();
    await view.panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .waitFor();
    await view.panel
      .getByRole("button", {
        name: /^(?:继续作答|查看反馈|查看记录) · 练习 1 ·/,
      })
      .click();
    await savedAnswer(view.panel, "SYNTHETIC_SOURCE_ONLY").waitFor();
    await graded(view, sessionId);
    await view.panel
      .getByRole("button", { name: "归档练习", exact: true })
      .click();
    await view.panel
      .getByText("回忆练习 · 此练习已归档，可在保留期内恢复。", { exact: true })
      .waitFor();
    await view.panel
      .getByRole("button", { name: "恢复练习", exact: true })
      .click();
    await view.panel
      .getByText("回忆练习 · 逐题作答并保存。", { exact: true })
      .waitFor();
    const persisted = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.equal(persisted.status, 200);
    assert.equal(persisted.value.session.state, "active");
    assert.equal(persisted.value.session.answers.length, 1);
    assert.equal(persisted.value.session.answers[0].grade.verdict, "correct");
    assert.equal(view.preview.fixture.sendCount, 1);
    await invariant(view);
  },
);

test(
  "D1 UI: trusted Bob is isolated from Alice history, answers and original even after exact-version upload",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    const aliceUpload = await upload(view, "SYNTHETIC_ALICE_ONLY_TASK");
    const aliceSession = await begin(view);
    await save(view, "SYNTHETIC_ALICE_PRIVATE_ANSWER");
    const aliceValue = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + aliceSession,
    );
    const materialVersionId =
      aliceValue.value.session.source.selection.materialVersionId;
    await view.page
      .getByRole("link", { name: "合成账号 Bob", exact: true })
      .click();
    await view.page
      .getByRole("heading", { name: "隔离预览 · ⁺destinyRR₊" })
      .waitFor();
    await view.panel.getByText("暂无练习记录。", { exact: true }).waitFor();
    const body = await view.page.locator("body").textContent();
    assert.equal(body.includes("SYNTHETIC_ALICE_PRIVATE_ANSWER"), false);
    assert.equal(body.includes("SYNTHETIC_ALICE_ONLY_TASK"), false);
    assert.equal(await view.page.locator('a[href*="originalId="]').count(), 0);
    const before = await api(
      view.page,
      "/api/local/v2/materials/preview?materialVersionId=" + materialVersionId,
    );
    assert.equal(before.value.personalOriginal, null);
    assert.ok(
      [403, 404].includes(
        (await api(view.page, aliceUpload.originalHref)).status,
      ),
    );
    assert.ok(
      [403, 404].includes(
        (
          await api(
            view.page,
            "/api/local/v2/learning/session?sessionId=" + aliceSession,
          )
        ).status,
      ),
    );
    const bobUpload = await upload(view, "SYNTHETIC_BOB_ONLY_TASK");
    assert.notEqual(bobUpload.originalHref, aliceUpload.originalHref);
    const bobSession = await begin(view);
    assert.notEqual(bobSession, aliceSession);
    await save(view, "SYNTHETIC_SOURCE_ONLY BOB");
    const bob = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + bobSession,
    );
    assert.equal(
      bob.value.session.source.selection.materialVersionId,
      materialVersionId,
    );
    assert.notEqual(
      bob.value.session.ownerId,
      aliceValue.value.session.ownerId,
    );
    assert.equal(bob.value.session.answers.length, 1);
    assert.equal(
      bob.value.session.answers[0].text,
      "SYNTHETIC_SOURCE_ONLY BOB",
    );
    const history = await api(view.page, "/api/local/v2/learning/history");
    assert.deepEqual(
      history.value.history.map((entry) => entry.sessionId),
      [bobSession],
    );
    const forbidden = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + aliceSession,
    );
    assert.ok([403, 404].includes(forbidden.status));
    assert.equal(
      JSON.stringify(forbidden.value).includes(
        "SYNTHETIC_ALICE_PRIVATE_ANSWER",
      ),
      false,
    );
    assert.ok(
      [403, 404].includes(
        (await api(view.page, aliceUpload.originalHref)).status,
      ),
    );
    assert.equal(view.preview.fixture.sendCount, 0);
    await invariant(view);
  },
);

test(
  "D1 UI: lost committed answer reply retains the same operation and retries without duplicate answer",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    await upload(view, "SYNTHETIC_RETRY_TASK");
    const sessionId = await begin(view);
    const requestBodies = [];
    let committed;
    let drop = true;
    await view.context.route(
      "**/api/local/v2/learning/answer",
      async (route) => {
        requestBodies.push(route.request().postData());
        if (drop) {
          drop = false;
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          committed = await response.json();
          return route.abort("failed");
        }
        return route.continue();
      },
    );
    await view.panel
      .getByLabel("我的新作答", { exact: false })
      .fill("SYNTHETIC_LOST_REPLY_ANSWER");
    await view.panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .click();
    await view.panel
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .waitFor();
    assert.equal(
      await view.panel.getByLabel("我的新作答", { exact: false }).isDisabled(),
      true,
    );
    assert.equal(
      await view.panel
        .getByRole("button", { name: "保存本题作答", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(committed.receipt.status, "saved");
    await view.panel
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .click();
    await savedAnswer(view.panel, "SYNTHETIC_LOST_REPLY_ANSWER").waitFor();
    assert.equal(requestBodies.length, 2);
    assert.equal(requestBodies[0], requestBodies[1]);
    assert.equal(
      JSON.parse(requestBodies[0]).operationId,
      committed.receipt.operationId,
    );
    const persisted = await api(
      view.page,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.equal(persisted.value.session.answers.length, 1);
    assert.equal(
      persisted.value.session.answers[0].text,
      "SYNTHETIC_LOST_REPLY_ANSWER",
    );
    const operation = await view.preview.fixture.DB.prepare(
      "SELECT count(*) n FROM private_learning_operations WHERE route='save' AND operation_id=?",
    )
      .bind(committed.receipt.operationId)
      .first();
    assert.equal(operation.n, 1);
    assert.equal(view.preview.fixture.sendCount, 0);
    await invariant(view);
  },
);
