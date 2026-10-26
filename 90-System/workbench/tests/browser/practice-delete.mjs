import { navigateWorkbench } from "./navigation-helpers.mjs";
// Synthetic local Worker/D1 only. Model replies are fixtures, not external calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { testWorker } from "./fixture.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await testWorker();
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : undefined),
});
const results = [],
  errors = [],
  syncRequests = [];
let nativeWorker;
async function check(name, run) {
  const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    }),
    page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      ["/api/local/sync", "/api/local/sessions/import"].includes(pathname)
    )
      syncRequests.push(pathname);
  });
  try {
    await run({ ctx, page });
    results.push({ name, passed: true });
    console.log("PASS " + name);
  } catch (e) {
    results.push({ name, passed: false, error: e.message });
    console.log("FAIL " + name + " " + e.message);
  } finally {
    await ctx.close();
  }
}
async function login(page, role = "admin") {
  await page.goto(worker.url + "/auth/login");
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill(`synthetic-${role}-only`);
  await page.getByRole("button", { name: "进入工作台" }).click();
  await page.waitForSelector(".page-heading");
}
async function begin(page) {
  await page.goto(worker.url + "/practice/recall");
  await page.getByRole("button", { name: "开始回忆练习", exact: true }).click();
}
async function finish(page, ctx, answer = "Synthetic answer for deletion") {
  await begin(page);
  const now = new Date().toISOString(),
    review = {
      status: "graded",
      startedAt: now,
      gradedAt: now,
      importedAt: null,
      model: "synthetic-only",
      error: null,
      items: [
        {
          id: "CALC-W03-RQ01",
          verdict: "正确",
          keyPoints: ["Synthetic knowledge"],
          masteryBefore: "未作答",
          mastery: "掌握",
          next: "2026-10-17",
        },
      ],
    };
  await page.route("**/api/local/sessions/grade", (route) =>
    route.fulfill({ json: review }),
  );
  await page.getByLabel("我的回答").fill(answer);
  await page.getByRole("button", { name: "结束本轮", exact: true }).click();
  await page
    .getByRole("heading", { name: "回忆练习批改结果", exact: true })
    .waitFor();
  const d = await (
    await ctx.request.get(worker.url + "/api/local/data")
  ).json();
  return d.sessions.find((s) => s.status === "awaiting-review").id;
}
async function remove(page) {
  await page.getByRole("button", { name: "删除本轮记录", exact: true }).click();
  await page
    .getByRole("button", { name: "确认移入回收站", exact: true })
    .click();
  await page.waitForURL(/\/history(?:\?|$)/);
  await page.waitForSelector(".history-view");
}
async function detail(ctx, id) {
  return (
    await (
      await ctx.request.get(worker.url + "/api/local/history/session?id=" + id)
    ).json()
  ).session;
}
async function backToPractice(page) {
  await page
    .getByRole("link", { name: "回忆练习", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "开始回忆练习", exact: true })
    .waitFor();
}
try {
  await check(
    "三种结果返回历史列表关闭旧详情，保留筛选页码和原答，不触发写入",
    async ({ ctx, page }) => {
      await login(page);
      const ids = await page.evaluate(async () => {
        const data = await (await fetch("/api/local/data")).json(),
          q = data.questions[0],
          ids = [];
        for (let n = 0; n < 13; n++) {
          const response = await fetch("/api/local/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "recall",
              label: "Synthetic return " + n,
              items: [
                {
                  id: q.id,
                  answer: "Synthetic return evidence " + n,
                  state: "answered",
                },
              ],
              index: 1,
              finish: true,
            }),
          });
          if (!response.ok) throw new Error("Synthetic return seed failed");
          ids.push((await response.json()).id);
        }
        return ids;
      });
      let mode = "recall";
      await page.route("**/api/local/history/session?*", async (route) => {
        const response = await route.fetch(),
          body = await response.json();
        if (body.session) {
          body.session.mode = mode;
          body.session.review = {
            status: "graded",
            gradedAt: new Date().toISOString(),
            importedAt: null,
            items: [],
          };
        }
        await route.fulfill({ json: body });
      });
      const writes = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && r.url().includes("/api/local/"))
          writes.push(r.url());
      });
      for (const [value, title] of [
        ["recall", "回忆练习批改结果"],
        ["drill", "精细追问批改结果"],
        [undefined, "旧版练习批改结果"],
      ]) {
        mode = value;
        await page.goto(
          worker.url +
            "/history?hcourse=CALC&hstatus=pending&hq=synthetic&hfrom=2026-01-01&hto=2027-01-01&hpage=2&hsid=" +
            ids[0] +
            "&hquestion=CALC-W03-RQ01&hfull=true&htpage=2",
        );
        await page
          .getByRole("button", { name: "打开本轮操作", exact: true })
          .click();
        await page.getByRole("heading", { name: title, exact: true }).waitFor();
        await page
          .getByRole("button", { name: "返回练习列表", exact: true })
          .click();
        await page.waitForURL(/\/history(?:\?|$)/);
        await page.locator(".history-record").first().waitFor();
        const params = new URL(page.url()).searchParams;
        for (const key of ["hsid", "hquestion", "hfull", "htpage"])
          assert.equal(params.has(key), false);
        assert.equal(params.get("hpage"), "2");
        assert.equal(params.get("hcourse"), "CALC");
        assert.equal(params.get("hstatus"), "pending");
        assert.equal(params.get("hq"), "synthetic");
        assert.equal(await page.locator(".history-dialog").count(), 0);
        assert.equal(await page.locator(".history-record").count(), 1);
        await page.reload();
        await page.locator(".history-record").first().waitFor();
        assert.equal(await page.locator(".history-dialog").count(), 0);
        await page
          .locator('[aria-label="主要导航"] .practice-sub-menu')
          .getByRole("link", { name: "回忆练习", exact: true })
          .click();
        await page
          .getByRole("button", { name: "开始回忆练习", exact: true })
          .waitFor();
        assert.equal(await page.locator(".finished-heading").count(), 0);
        await page.goBack();
        await page.locator(".history-record").first().waitFor();
        assert.equal(await page.locator(".history-dialog").count(), 0);
        await page.goForward();
        await page
          .getByRole("button", { name: "开始回忆练习", exact: true })
          .waitFor();
      }
      assert.deepEqual(writes, []);
      const original = await detail(ctx, ids[0]);
      assert.equal(original.archivedAt, null);
      assert.equal(original.items[0].answer, "Synthetic return evidence 0");
    },
  );
  await check(
    "结果只保留导出、返回与删除，取消保持原答与结果且不触发同步",
    async ({ ctx, page }) => {
      await login(page);
      const id = await finish(page, ctx);
      assert.deepEqual(
        await page
          .locator(".practice-main .session-actions button")
          .allTextContents(),
        ["导出原始回答", "返回练习列表", "删除本轮记录"],
      );
      for (const name of ["云端同步", "重试云端同步", "立即入账"])
        assert.equal(
          await page.getByRole("button", { name, exact: true }).count(),
          0,
        );
      assert.deepEqual(syncRequests, []);
      if (process.env.BROWSER_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.BROWSER_EVIDENCE_DIR, { recursive: true });
        await page.locator(".practice-main .session-actions").screenshot({
          path: path.join(
            process.env.BROWSER_EVIDENCE_DIR,
            "v040-result-actions.png",
          ),
        });
      }
      await page
        .getByRole("button", { name: "删除本轮记录", exact: true })
        .click();
      await page.getByRole("dialog").waitFor();
      const warning = await page.getByRole("dialog").innerText();
      for (const text of [
        "原始回答与批改证据保留",
        "正式成绩、错题次数、复习日期、学习资料与",
        "Notion 均不回滚",
      ])
        assert.ok(warning.includes(text), text);
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page
        .getByRole("heading", { name: "回忆练习批改结果", exact: true })
        .waitFor();
      assert.equal((await detail(ctx, id)).archivedAt, null);
    },
  );
  await check(
    "确认删除离开结果，本地编辑器与刷新不复活，原始回答保留",
    async ({ ctx, page }) => {
      await login(page);
      const id = await finish(page, ctx, "Synthetic answer remains evidence");
      await remove(page);
      const archived = await detail(ctx, id);
      assert.ok(archived.archivedAt);
      assert.equal(
        archived.items[0].answer,
        "Synthetic answer remains evidence",
      );
      await backToPractice(page);
      assert.equal(await page.getByLabel("我的回答").count(), 0);
      assert.equal(
        await page
          .getByRole("heading", { name: "回忆练习批改结果", exact: true })
          .count(),
        0,
      );
      await page.reload();
      await page
        .getByRole("button", { name: "开始回忆练习", exact: true })
        .waitFor();
      assert.equal(await page.getByLabel("我的回答").count(), 0);
      const me = await (await ctx.request.get(worker.url + "/auth/me")).json();
      assert.equal(me.account.role, "admin");
      const refused = await ctx.request.post(
        worker.url + "/api/local/sessions",
        {
          data: archived,
          headers: { Origin: worker.url, "X-Workbench-CSRF": me.csrfToken },
        },
      );
      assert.equal(refused.status(), 400);
      assert.match((await refused.json()).error, /归档|回收站/);
    },
  );
  await check(
    "删除临时失败保留详情，同一操作编号重试成功",
    async ({ ctx, page }) => {
      await login(page);
      await finish(page, ctx);
      const bodies = [];
      await page.route("**/api/local/history/archive", (route) => {
        bodies.push(route.request().postData());
        return bodies.length === 1
          ? route.fulfill({
              status: 503,
              json: { error: "Synthetic archive failure" },
            })
          : route.continue();
      });
      await page
        .getByRole("button", { name: "删除本轮记录", exact: true })
        .click();
      await page
        .getByRole("button", { name: "确认移入回收站", exact: true })
        .click();
      await page
        .getByText("Synthetic archive failure", { exact: true })
        .waitFor();
      assert.equal(
        await page.locator(".practice-main .finished-heading h2").innerText(),
        "回忆练习批改结果",
      );
      await page
        .getByRole("button", { name: "重试确认删除", exact: true })
        .click();
      await page.waitForURL(/\/history(?:\?|$)/);
      assert.equal(bodies.length, 2);
      assert.equal(bodies[0], bodies[1]);
    },
  );
  await check("删除响应丢失先回读确认，避免重复POST", async ({ ctx, page }) => {
    await login(page);
    const id = await finish(page, ctx);
    let writes = 0;
    await page.route("**/api/local/history/archive", async (route) => {
      writes++;
      await route.fetch();
      await route.abort("failed");
    });
    await remove(page);
    assert.equal(writes, 1);
    assert.ok((await detail(ctx, id)).archivedAt);
  });
  await check(
    "历史归档通知仍挂载的编辑器，返回练习不再显示草稿",
    async ({ ctx, page }) => {
      await login(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Synthetic saved draft");
      await page.waitForFunction(() =>
        document.querySelector(".save-status")?.textContent.includes("已保存"),
      );
      const id = (
        await (await ctx.request.get(worker.url + "/api/local/data")).json()
      ).sessions.find((s) => s.status === "draft").id;
      await navigateWorkbench(page, "练习记录");
      await page.locator(".history-record").first().click();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .click();
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector("[role=dialog]"),
      );
      assert.ok((await detail(ctx, id)).archivedAt);
      await backToPractice(page);
      assert.equal(await page.getByLabel("我的回答").count(), 0);
      assert.equal(
        await page.getByText("Synthetic saved draft", { exact: true }).count(),
        0,
      );
    },
  );
  await check(
    "历史归档清理已入库但响应延迟的保存，旧回调不能复活草稿",
    async ({ ctx, page }) => {
      await login(page);
      await begin(page);
      let savedResolve, release;
      const serverSaved = new Promise((resolve) => {
          savedResolve = resolve;
        }),
        replyAllowed = new Promise((resolve) => {
          release = resolve;
        });
      await page.route("**/api/local/sessions", async (route) => {
        const response = await route.fetch(),
          payload = await response.json();
        savedResolve(payload.id);
        await replyAllowed;
        try {
          await route.fulfill({ response });
        } catch {}
      });
      await page.getByLabel("我的回答").fill("Synthetic delayed save evidence");
      const id = await serverSaved;
      page.on("dialog", (dialog) => dialog.accept());
      await navigateWorkbench(page, "练习记录");
      await page.locator(".history-record").first().click();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .click();
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector("[role=dialog]"),
      );
      release();
      await backToPractice(page);
      assert.equal(await page.getByLabel("我的回答").count(), 0);
      assert.ok((await detail(ctx, id)).archivedAt);
      assert.equal(
        (await detail(ctx, id)).items[0].answer,
        "Synthetic delayed save evidence",
      );
    },
  );
  await check(
    "从回收站恢复后重新打开，下一次删除使用恢复后的版本",
    async ({ ctx, page }) => {
      await login(page);
      const id = await finish(page, ctx);
      await remove(page);
      await page.goto(worker.url + "/history?trash=true&hsid=" + id);
      await page.getByRole("button", { name: "恢复记录", exact: true }).click();
      await page.getByRole("button", { name: "确认恢复", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector("[role=dialog]"),
      );
      const restored = await detail(ctx, id);
      assert.equal(restored.archivedAt, null);
      assert.ok(restored.archiveVersion);
      await page.goto(worker.url + "/history?hsid=" + id);
      await page
        .getByRole("button", { name: "打开本轮操作", exact: true })
        .click();
      await page
        .getByRole("button", { name: "删除本轮记录", exact: true })
        .waitFor();
      let body;
      await page.route("**/api/local/history/archive", (route) => {
        body = JSON.parse(route.request().postData());
        return route.continue();
      });
      await remove(page);
      assert.equal(body.archiveVersion, restored.archiveVersion);
      assert.ok((await detail(ctx, id)).archivedAt);
    },
  );
  await check(
    "375px 已退役 preview 无法登录或打开练习，伪造删除与入账请求均拒绝",
    async ({ ctx, page }) => {
      // The earlier cases retain explicit local legacy-admin archive coverage.
      // Retired preview is checked against the actual configured native server.
      nativeWorker = await startNativeFixture();
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(nativeWorker.url + "/auth/login");
      await page.getByLabel("用户名", { exact: true }).fill("preview");
      await page
        .getByLabel("密码", { exact: true })
        .fill("synthetic-preview-only");
      const loginResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/login" &&
          response.request().method() === "POST",
      );
      await page
        .getByRole("button", { name: "进入工作台", exact: true })
        .click();
      assert.equal((await loginResponse).status(), 401);
      assert.equal(
        (await ctx.request.get(nativeWorker.url + "/auth/me")).status(),
        401,
      );
      const writes = [];
      page.on("request", (r) => {
        if (
          r.method() === "POST" &&
          new URL(r.url()).pathname.startsWith("/api/")
        )
          writes.push(new URL(r.url()).pathname);
      });
      await page.goto(nativeWorker.url + "/practice/recall");
      await page.waitForURL((url) => url.pathname === "/auth/login");
      assert.equal(
        await page.locator(".practice-main,.private-learning-panel").count(),
        0,
      );
      assert.equal(
        await page.getByLabel("我的回答", { exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByLabel("我的新作答", { exact: true }).count(),
        0,
      );
      assert.deepEqual(writes, []);
      for (const route of [
        "/api/local/history/archive",
        "/api/local/sessions/import",
        "/api/local/v2/learning/archive",
      ])
        assert.equal(
          (
            await ctx.request.post(nativeWorker.url + route, {
              data: {
                id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                opId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                archived: true,
              },
            })
          ).status(),
          401,
        );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        true,
      );
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(syncRequests, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        passed: results.filter((r) => r.passed).length,
        pageErrors: errors.length,
        syncRequests: syncRequests.length,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((r) => !r.passed)) process.exitCode = 1;
} finally {
  await browser.close();
  await nativeWorker?.close();
  await worker.close();
}
