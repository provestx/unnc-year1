import { navigateWorkbench } from "./navigation-helpers.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { testWorker } from "./fixture.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
import { readCurrentVersion } from "../../build/version-plugin.mjs";
import { fields as taskFields } from "../../lib/tasks.mjs";
const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE || "playwright"
  ),
  worker = await testWorker();
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const errors = [],
  results = [],
  concurrency = [];
let concurrencyWorker, nativeWorker;
const evidence = process.env.BROWSER_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
async function context(role, width = 1280, target = worker) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } }),
    page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const login = await page.goto(target.url + "/auth/login");
  assert.equal(login.headers()["x-workbench-version"], readCurrentVersion());
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill("synthetic-" + role + "-only");
  await page.getByRole("button", { name: "进入工作台" }).click();
  await page.waitForSelector(".page-heading");
  return { ctx, page };
}
async function nav(page, name) {
  const sidebar = page.locator('[aria-label="主要导航"]');
  if (name === "练习记录") {
    const history = page
      .locator(".page-heading")
      .getByRole("button", { name, exact: true });
    if (!(await history.isVisible())) await nav(page, "回忆练习");
    return history.click();
  }
  if (name === "回忆练习" || name === "精细追问") {
    const child = sidebar
      .locator(".practice-sub-menu")
      .getByRole("link", { name, exact: true });
    if (!(await child.isVisible()))
      await sidebar
        .getByRole("link", { name: "回忆练习", exact: true })
        .first()
        .click();
    return child.click();
  }
  return navigateWorkbench(page, name);
}
async function check(name, fn) {
  await fn();
  results.push(name);
  console.log("PASS " + name);
}
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
}
function fixtureD1(target, query) {
  // The only CLI binding is this fixture's random temporary local database.
  assert.ok(target.temp.startsWith(path.join(os.tmpdir(), "unnc-browser-")));
  const app = path.resolve(import.meta.dirname, "../.."),
    env = {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_WRITE_LOGS: "false",
      WRANGLER_LOG_PATH: path.join(target.temp, "logs"),
      XDG_CONFIG_HOME: path.join(target.temp, "config"),
    };
  for (const key of Object.keys(env))
    if (/TOKEN|SECRET|PASSWORD|API_KEY|CLOUDFLARE_ACCOUNT/i.test(key))
      delete env[key];
  const result = spawnSync(
    process.execPath,
    [
      path.join(app, "node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      path.join(target.temp, "wrangler.json"),
      "--persist-to",
      path.join(target.temp, "state"),
      "--command",
      query,
      "--json",
    ],
    { cwd: target.temp, env, encoding: "utf8" },
  );
  assert.equal(result.status, 0, "Synthetic fixture D1 command must succeed");
  const output = JSON.parse(result.stdout);
  assert.ok(output.every((entry) => entry.success));
  return output.flatMap((entry) => entry.results || []);
}
function saveConcurrencyEvidence() {
  if (evidence)
    fs.writeFileSync(
      path.join(evidence, "concurrency-worker-d1-results.json"),
      JSON.stringify(
        {
          version: readCurrentVersion(),
          runtime: "built Worker + workerd + actual isolated local D1",
          transport:
            "authenticated same-origin HTTP POST; per-case concurrency recorded",
          fixtureOrigins: { saves: concurrencyWorker.url, ui: worker.url },
          mockedTaskStorageOrDatabase: false,
          notionConfigured: false,
          limitations: [
            "Concurrent HTTP requests do not force the precise pre-INSERT interleaving exercised by unit barriers.",
          ],
          cases: concurrency,
        },
        null,
        2,
      ) + "\n",
    );
}
try {
  concurrencyWorker = await testWorker();
  assert.notEqual(
    concurrencyWorker.url,
    worker.url,
    "Save concurrency must use a separate local Worker and D1 fixture",
  );
  const parallel = await context("admin", 1280, concurrencyWorker),
    saveUrl = concurrencyWorker.url + "/api/local/tasks/save",
    headers = { Origin: concurrencyWorker.url },
    initialResponse = await parallel.ctx.request.get(
      concurrencyWorker.url + "/api/local/tasks/data",
    );
  assert.equal(initialResponse.status(), 200);
  const initial = await initialResponse.json();
  assert.equal(initial.taskSync.authority, "website");
  assert.equal(initial.taskSync.configured, true);
  const quote = (value) => "'" + value.replaceAll("'", "''") + "'",
    editedAt = "2026-10-11T12:00:00.000Z",
    entities = ["a".repeat(32), "b".repeat(32)];
  // Seed historical cache/version fixtures before the first website save. The
  // authenticated HTTP cases execute production saves against local D1, without
  // response or database mocks; subsequent saves use only the frozen website state.
  const seededTasks = entities.map((pageId, index) => {
    const task = {
        ...initial.tasks[0],
        pageId,
        notion: "https://app.notion.com/p/" + pageId,
        title: "Synthetic existing concurrency task " + index,
        editedAt,
      },
      contentHash = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            ...Object.fromEntries(
              taskFields.map((field) => [field, task[field]]),
            ),
            archived: !!task.archived,
          }),
        )
        .digest("hex");
    task.version = editedAt + "#" + contentHash;
    return { task, contentHash };
  });
  fixtureD1(
    concurrencyWorker,
    seededTasks
      .map(({ task, contentHash }) => {
        const payload = JSON.stringify(task);
        return `INSERT INTO task_cache(page_id,version,observed_at,content_hash,payload) VALUES(${quote(task.pageId)},${quote(editedAt)},${quote(editedAt)},${quote(contentHash)},${quote(payload)}); INSERT INTO task_versions(page_id,version,payload) VALUES(${quote(task.pageId)},${quote(task.version)},${quote(payload)});`;
      })
      .join("\n"),
  );
  const cacheBefore = fixtureD1(
      concurrencyWorker,
      "SELECT * FROM task_cache ORDER BY page_id",
    ),
    versionsBefore = fixtureD1(
      concurrencyWorker,
      "SELECT * FROM task_versions ORDER BY page_id",
    );
  const trusted = await parallel.ctx.request.get(
    concurrencyWorker.url + "/api/local/tasks/data",
  );
  assert.equal(trusted.status(), 200);
  const taskData = await trusted.json();
  for (const { task } of seededTasks)
    assert.equal(
      taskData.tasks.find((item) => item.pageId === task.pageId)?.sourceVersion,
      task.version,
    );
  const rowsFor = (pageId) =>
    fixtureD1(
      concurrencyWorker,
      "SELECT * FROM workbench_snapshot WHERE id LIKE 'site-task-op:legacy:admin:%' AND json_extract(payload,'$.task.pageId')=" +
        quote(pageId) +
        " ORDER BY id",
    );
  const siteState = () =>
    fixtureD1(
      concurrencyWorker,
      "SELECT * FROM workbench_snapshot WHERE id='site-tasks:legacy:admin'",
    );
  await check(
    "真实 Worker/D1 并发不同操作UUID只保存一项，同任务版本冲突返回200/409",
    async () => {
      const inputs = ["first", "second"].map((title) => ({
        opId: crypto.randomUUID(),
        kind: "update",
        pageId: entities[0],
        baseVersion: taskData.tasks.find((task) => task.pageId === entities[0])
          .version,
        patch: { title: "Synthetic concurrent " + title },
      }));
      const responses = await Promise.all(
        inputs.map((data) =>
          parallel.ctx.request.post(saveUrl, { data, headers }),
        ),
      );
      const statuses = responses.map((response) => response.status()),
        bodies = await Promise.all(
          responses.map((response) => response.json()),
        );
      assert.deepEqual([...statuses].sort(), [200, 409]);
      assert.equal(
        bodies[statuses.indexOf(409)].error,
        "任务已在其他页面改变，请刷新后重新编辑",
      );
      const rows = rowsFor(entities[0]);
      assert.equal(rows.length, 1);
      assert.equal(JSON.parse(rows[0].payload).saved, true);
      assert.equal(
        rows[0].id,
        "site-task-op:legacy:admin:" +
          bodies[statuses.indexOf(200)].operationId,
      );
      const state = siteState(),
        task = JSON.parse(state[0].payload).tasks.find(
          (task) => task.pageId === entities[0],
        );
      assert.equal(task.title, bodies[statuses.indexOf(200)].task.title);
      assert.equal(task.version, bodies[statuses.indexOf(200)].task.version);
      assert.equal(task.syncStatus, "saved");
      concurrency.push({
        case: "different operation IDs",
        concurrent: true,
        inputs,
        statuses,
        bodies,
        rows,
        state,
      });
      saveConcurrencyEvidence();
    },
  );
  const replayInput = {
    opId: crypto.randomUUID(),
    kind: "update",
    pageId: entities[1],
    baseVersion: taskData.tasks.find((task) => task.pageId === entities[1])
      .version,
    patch: { title: "Synthetic identical replay" },
  };
  await check(
    "真实 Worker/D1 同操作UUID并发重放均返回200且只保留一项保存回执",
    async () => {
      const responses = await Promise.all(
        [0, 1].map(() =>
          parallel.ctx.request.post(saveUrl, { data: replayInput, headers }),
        ),
      );
      const statuses = responses.map((response) => response.status()),
        bodies = await Promise.all(
          responses.map((response) => response.json()),
        );
      assert.deepEqual(statuses, [200, 200]);
      assert.deepEqual(bodies[0], bodies[1]);
      const rows = rowsFor(entities[1]);
      assert.equal(rows.length, 1);
      assert.equal(JSON.parse(rows[0].payload).saved, true);
      assert.equal(rows[0].id, "site-task-op:legacy:admin:" + replayInput.opId);
      const state = siteState(),
        task = JSON.parse(state[0].payload).tasks.find(
          (task) => task.pageId === entities[1],
        );
      assert.equal(task.title, replayInput.patch.title);
      assert.equal(task.version, bodies[0].task.version);
      concurrency.push({
        case: "identical operation ID replay",
        concurrent: true,
        input: replayInput,
        statuses,
        bodies,
        rows,
        state,
      });
      saveConcurrencyEvidence();
    },
  );
  await check(
    "真实 Worker/D1 拒绝改变同操作UUID内容，返回409且保存回执和任务状态不变",
    async () => {
      const before = rowsFor(entities[1]),
        stateBefore = siteState(),
        response = await parallel.ctx.request.post(saveUrl, {
          data: {
            ...replayInput,
            patch: { title: "Synthetic changed replay" },
          },
          headers,
        }),
        body = await response.json(),
        after = rowsFor(entities[1]),
        stateAfter = siteState();
      assert.equal(response.status(), 409);
      assert.equal(body.error, "同一操作 ID 的内容不能改变");
      assert.deepEqual(after, before);
      assert.deepEqual(stateAfter, stateBefore);
      const totals = fixtureD1(
        concurrencyWorker,
        "SELECT count(*) count FROM workbench_snapshot WHERE id LIKE 'site-task-op:legacy:admin:%'",
      );
      assert.deepEqual(totals, [{ count: 2 }]);
      const cacheAfter = fixtureD1(
          concurrencyWorker,
          "SELECT * FROM task_cache ORDER BY page_id",
        ),
        versionsAfter = fixtureD1(
          concurrencyWorker,
          "SELECT * FROM task_versions ORDER BY page_id",
        );
      assert.deepEqual(cacheAfter, cacheBefore);
      assert.deepEqual(versionsAfter, versionsBefore);
      const syncResponse = await parallel.ctx.request.get(
          concurrencyWorker.url + "/api/local/tasks/status",
        ),
        sync = await syncResponse.json();
      assert.equal(syncResponse.status(), 200);
      assert.equal(sync.authority, "website");
      assert.equal(sync.configured, true);
      assert.equal(sync.pending, 0);
      concurrency.push({
        case: "changed replay",
        concurrent: false,
        status: response.status(),
        body,
        before,
        after,
        stateBefore,
        stateAfter,
        totals,
        sync,
        cacheBefore,
        cacheAfter,
        versionsBefore,
        versionsAfter,
      });
      saveConcurrencyEvidence();
    },
  );
  await parallel.ctx.close();
  await concurrencyWorker.close();
  concurrencyWorker = undefined;
  const { ctx, page } = await context("admin");
  await check(
    "任务中心以网站保存确认，新建响应丢失用相同UUID重试只产生一项已保存任务",
    async () => {
      await nav(page, "任务中心");
      await page
        .getByText(
          "新增、编辑、完成和重新打开均保存在网站；保存成功后才确认。",
          { exact: true },
        )
        .waitFor();
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("Synthetic new task");
      await page.getByLabel("任务截止", { exact: true }).fill("2026-10-15");
      let first = true;
      const ids = [];
      await page.route("**/api/local/tasks/save", async (route) => {
        ids.push(route.request().postDataJSON().opId);
        const response = await route.fetch();
        if (first) {
          first = false;
          await route.abort();
        } else await route.fulfill({ response });
      });
      await page.getByRole("button", { name: "保存任务" }).click();
      await page.getByRole("button", { name: "重试保存" }).waitFor();
      await page.getByRole("button", { name: "重试保存" }).click();
      await page
        .locator(".task-center-card")
        .filter({ hasText: "Synthetic new task" })
        .waitFor();
      assert.equal(ids.length, 2);
      assert.equal(ids[0], ids[1]);
      assert.equal(
        await page
          .locator(".task-center-card")
          .filter({ hasText: "Synthetic new task" })
          .count(),
        1,
      );
      assert.match(
        await page
          .locator(".task-center-card")
          .filter({ hasText: "Synthetic new task" })
          .innerText(),
        /已保存到网站/,
      );
      await page.unroute("**/api/local/tasks/save");
    },
  );
  await check("列表、两栏看板、北京时间日历与课程聚合均可访问", async () => {
    await page.getByRole("button", { name: "看板", exact: true }).click();
    assert.equal(await page.locator(".task-board>div").count(), 2);
    await page.getByRole("button", { name: "日历", exact: true }).click();
    await page.locator("input[type=month]").fill("2026-10");
    assert.match(
      await page
        .locator(".calendar-day")
        .filter({ hasText: "Synthetic new task" })
        .innerText(),
      /全天/,
    );
    await noOverflow(page);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "tasks-desktop.png"),
        fullPage: true,
      });
    await nav(page, "课程与资料");
    await page.locator(".course-card").first().click();
    await page.getByRole("button", { name: "反馈", exact: true }).click();
    await page
      .getByRole("heading", { name: "课后反馈", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "弱项", exact: true }).click();
    await page
      .getByRole("heading", { name: "弱项与复习", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "练习", exact: true }).click();
    await page
      .getByRole("heading", { name: "最近练习", exact: true })
      .waitFor();
  });
  let sessionId;
  await check(
    "练习归档需确认，回收站保留原答、禁用继续，恢复回历史",
    async () => {
      const saved = await page.evaluate(async () => {
        const d = await (await fetch("/api/local/data")).json(),
          q = d.questions[0];
        const r = await fetch("/api/local/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "recall",
            label: "Synthetic archive round",
            items: [
              {
                id: q.id,
                course: q.course,
                week: q.week,
                question: q.question,
                answer: "Synthetic evidence retained",
                state: "answered",
              },
            ],
            index: 1,
            finish: true,
          }),
        });
        return { status: r.status, data: await r.json() };
      });
      assert.equal(saved.status, 200);
      sessionId = saved.data.id;
      await page.getByRole("button", { name: "重新读取网站资料" }).click();
      await nav(page, "练习记录");
      await page.locator(".history-record").first().click();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .click();
      await page
        .getByRole("button", { name: "确认归档", exact: true })
        .waitFor();
      assert.match(
        await page.locator(".history-archive-warning").innerText(),
        /不回滚成绩/,
      );
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".history-dialog"),
      );
      await page.getByRole("button", { name: "回收站", exact: true }).click();
      await page.locator(".history-record").first().click();
      await page
        .getByText("Synthetic evidence retained", { exact: true })
        .waitFor();
      assert.ok(
        await page.getByRole("button", { name: "打开本轮操作" }).isDisabled(),
      );
      await page.getByRole("button", { name: "恢复记录", exact: true }).click();
      await page.getByRole("button", { name: "确认恢复", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".history-dialog"),
      );
      await page.getByRole("button", { name: "练习历史", exact: true }).click();
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
    },
  );
  await check(
    "升级未完成时禁用回收站和归档，已成功探测的就绪状态可恢复",
    async () => {
      let writes = 0;
      const onRequest = (r) => {
        if (
          r.method() === "POST" &&
          r.url().includes("/api/local/history/archive")
        )
          writes++;
      };
      page.on("request", onRequest);
      await page.route("**/api/local/history/capabilities?*", (route) =>
        route.fulfill({
          json: {
            version: 1,
            state: "migration-required",
            reason: "missing-table",
            checkedAt: new Date().toISOString(),
          },
        }),
      );
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "回收站尚未完成升级，暂不能归档或恢复。历史记录与学习证据仍保留。",
          { exact: true },
        )
        .waitFor();
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, "history-archive-unavailable.png"),
          fullPage: true,
        });
      await page.locator(".history-record").first().click();
      const archive = page.getByRole("button", {
        name: "移入回收站",
        exact: true,
      });
      assert.ok(await archive.isDisabled());
      await archive.evaluate((b) => b.click());
      assert.equal(
        await page
          .getByRole("button", { name: "确认归档", exact: true })
          .count(),
        0,
      );
      assert.equal(writes, 0);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      // A stale archived detail must also refuse restore while readiness is absent.
      await page.route("**/api/local/history/session?*", async (route) => {
        const response = await route.fetch(),
          json = await response.json();
        json.session.archivedAt = new Date().toISOString();
        await route.fulfill({ json });
      });
      await page.goto(worker.url + "/?view=history");
      await page.locator(".history-record").first().click();
      const restore = page.getByRole("button", {
        name: "恢复记录",
        exact: true,
      });
      await restore.waitFor();
      assert.ok(await restore.isDisabled());
      await restore.evaluate((b) => b.click());
      assert.equal(
        await page
          .getByRole("button", { name: "确认恢复", exact: true })
          .count(),
        0,
      );
      assert.equal(writes, 0);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.unroute("**/api/local/history/session?*");
      await page.unroute("**/api/local/history/capabilities?*");
      await page
        .getByRole("button", { name: "重新检查回收站", exact: true })
        .click();
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find(
          (b) => b.textContent === "回收站",
        );
        return b && !b.disabled;
      });
      page.off("request", onRequest);
    },
  );
  await check(
    "能力读取网络失败不误报升级缺失，重试就绪后恢复；未知版本拒绝写入",
    async () => {
      let failed = true;
      await page.route("**/api/local/history/capabilities?*", async (route) => {
        if (failed) {
          // Keep this failure phase until the explicit retry. A second mount or
          // revalidation must not silently consume the one-shot failure.
          await route.abort();
        } else {
          const response = await route.fetch();
          await route.fulfill({ response });
        }
      });
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "暂时无法确认回收站是否可用，请重试读取状态。历史记录仍可阅读。",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await page.getByText("回收站尚未完成升级", { exact: false }).count(),
        0,
      );
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
      failed = false;
      await page
        .getByRole("button", { name: "重新检查回收站", exact: true })
        .click();
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find(
          (b) => b.textContent === "回收站",
        );
        return b && !b.disabled;
      });
      await page.unroute("**/api/local/history/capabilities?*");
      await page.route("**/api/local/history/capabilities?*", (route) =>
        route.fulfill({
          json: {
            version: 2,
            state: "ready",
            checkedAt: new Date().toISOString(),
          },
        }),
      );
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "暂时无法确认回收站是否可用，请重试读取状态。历史记录仍可阅读。",
          { exact: true },
        )
        .waitFor();
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      await page.unroute("**/api/local/history/capabilities?*");
    },
  );
  await ctx.close();
  const mobile = await context("admin", 375);
  await check("375px任务、日历、课程与回收站无横向溢出", async () => {
    await mobile.page.goto(worker.url + "/?view=tasks");
    await mobile.page
      .getByRole("button", { name: "日历", exact: true })
      .click();
    await noOverflow(mobile.page);
    if (evidence)
      await mobile.page.screenshot({
        path: path.join(evidence, "tasks-mobile.png"),
        fullPage: true,
      });
    await mobile.page.goto(worker.url + "/courses?course=CALC&ctab=practice");
    await mobile.page.getByRole("heading", { name: "最近练习" }).waitFor();
    await noOverflow(mobile.page);
    await mobile.page.goto(worker.url + "/?view=history");
    await mobile.page
      .getByRole("button", { name: "回收站", exact: true })
      .waitFor();
    await noOverflow(mobile.page);
  });
  await mobile.ctx.close();
  const preview = {
    ctx: await browser.newContext({ viewport: { width: 375, height: 900 } }),
  };
  preview.page = await preview.ctx.newPage();
  preview.page.setDefaultTimeout(10000);
  await check(
    "旧 preview 返回登录页，不展示任务工作台；私人正文和归档仍拒绝，且不发业务写请求",
    async () => {
      let writes = 0;
      preview.page.on("request", (r) => {
        if (r.method() === "POST" && r.url().includes("/api/local/")) writes++;
      });
      await preview.page.goto(worker.url + "/auth/login");
      await preview.page.getByLabel("用户名").fill("preview");
      await preview.page.getByLabel("密码").fill("synthetic-preview-only");
      const identity = preview.page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/auth/me",
      );
      await preview.page.getByRole("button", { name: "进入工作台" }).click();
      await identity;
      await preview.page.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await preview.page.goto(worker.url + "/?view=tasks");
      await preview.page.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await preview.page.getByRole("button", { name: "进入工作台" }).waitFor();
      assert.equal(
        await preview.page
          .locator(".task-center-card,.history-record,.page-heading")
          .count(),
        0,
      );
      assert.equal(
        await preview.page.getByRole("button", { name: "新增任务" }).count(),
        0,
      );
      assert.equal(
        await preview.page
          .getByRole("button", { name: "同步待办到 Notion" })
          .count(),
        0,
      );
      assert.equal(
        await preview.page
          .getByRole("button", { name: "详情", exact: true })
          .count(),
        0,
      );
      const r = await preview.page.evaluate(
        async (id) =>
          (await fetch("/api/local/history/session?id=" + id)).status,
        sessionId,
      );
      assert.equal(r, 403);
      assert.equal(writes, 0);
      const denied = await preview.ctx.request.post(
        worker.url + "/api/local/tasks/save",
        {
          headers: { Origin: worker.url },
          data: {
            opId: crypto.randomUUID(),
            kind: "create",
            patch: { title: "Forbidden preview task", due: null },
          },
        },
      );
      assert.equal(denied.status(), 403);
      await noOverflow(preview.page);
    },
  );
  await preview.ctx.close();
  await check(
    "真实 configured native 使用 v2 保存本人任务，刷新持久化且 Bob 无法读取或更新 Alice 任务",
    async () => {
      nativeWorker = await startNativeFixture();
      const alice = await browser.newContext(),
        nativePage = await alice.newPage();
      nativePage.setDefaultTimeout(10000);
      nativePage.on("pageerror", (error) => errors.push(error.message));
      const session = await nativeWorker.login(nativePage),
        title = "NATIVE_ALICE_ONLY_SYNTHETIC saved task";
      await nativePage.goto(nativeWorker.url + "/tasks");
      await nativePage
        .getByRole("button", { name: "新增任务", exact: true })
        .click();
      await nativePage.getByLabel("任务名称", { exact: true }).fill(title);
      await nativePage
        .getByLabel("任务截止", { exact: true })
        .fill("2026-10-15");
      const savedResponse = nativePage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
          response.request().method() === "POST",
      );
      await nativePage
        .getByRole("button", { name: "保存任务", exact: true })
        .click();
      const saved = await savedResponse;
      assert.equal(saved.status(), 200, await saved.text());
      const receipt = await saved.json(),
        input = saved.request().postDataJSON(),
        card = nativePage
          .locator(".task-center-card")
          .filter({ hasText: title });
      await card.waitFor();
      assert.equal(await card.count(), 1);
      assert.match(await card.innerText(), /已保存到网站/);
      await nativePage.reload();
      await card.waitFor();
      assert.equal(await card.count(), 1);
      const headers = {
          Origin: nativeWorker.url,
          "X-Workbench-CSRF": session.csrfToken,
        },
        replay = await alice.request.post(
          nativeWorker.url + "/api/local/v2/tasks/save",
          { headers, data: input },
        );
      assert.equal(replay.status(), 200, await replay.text());
      assert.deepEqual(await replay.json(), receipt);
      const stored = fixtureD1(
        nativeWorker,
        "SELECT id,payload FROM workbench_snapshot WHERE id='site-task-op:" +
          nativeWorker.users.native_alice.id +
          ":" +
          receipt.operationId +
          "'",
      );
      assert.equal(stored.length, 1);
      assert.equal(
        JSON.parse(stored[0].payload).ownerId,
        nativeWorker.users.native_alice.id,
      );
      const taskState = () =>
          fixtureD1(
            nativeWorker,
            "SELECT id,payload FROM workbench_snapshot WHERE id='site-tasks:" +
              nativeWorker.users.native_alice.id +
              "'",
          ),
        stateBefore = taskState();
      assert.equal(stateBefore.length, 1);
      const bob = await browser.newContext(),
        bobPage = await bob.newPage(),
        bobSession = await nativeWorker.login(bobPage, "native_bob");
      await bobPage.goto(nativeWorker.url + "/tasks");
      assert.equal(await bobPage.getByText(title, { exact: true }).count(), 0);
      const denied = await bob.request.get(
        nativeWorker.url + "/api/local/tasks/detail?id=" + receipt.task.pageId,
      );
      assert.equal(denied.status(), 404);
      const update = await bob.request.post(
        nativeWorker.url + "/api/local/v2/tasks/save",
        {
          headers: {
            Origin: nativeWorker.url,
            "X-Workbench-CSRF": bobSession.csrfToken,
          },
          data: {
            opId: crypto.randomUUID(),
            kind: "update",
            pageId: receipt.task.pageId,
            baseVersion: receipt.task.version,
            patch: { title: "Forbidden Bob overwrite" },
          },
        },
      );
      assert.equal(update.status(), 422);
      assert.deepEqual(taskState(), stateBefore);
      assert.deepEqual(
        fixtureD1(
          nativeWorker,
          "SELECT id,payload FROM workbench_snapshot WHERE id=" +
            "'" +
            stored[0].id +
            "'",
        ),
        stored,
      );
      const legacyWrite = await alice.request.post(
        nativeWorker.url + "/api/local/tasks/save",
        { headers, data: input },
      );
      assert.equal(legacyWrite.status(), 403);
      await alice.close();
      await bob.close();
    },
  );
  await check(
    "真实 configured runtime 拒绝 preview 新登录及旧签名 cookie 的内容与批改 API",
    async () => {
      const denied = await browser.newContext(),
        deniedPage = await denied.newPage();
      await deniedPage.goto(nativeWorker.url + "/auth/login");
      await deniedPage.getByLabel("用户名", { exact: true }).fill("preview");
      await deniedPage
        .getByLabel("密码", { exact: true })
        .fill("synthetic-preview-only");
      const login = deniedPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/login" &&
          response.request().method() === "POST",
      );
      await deniedPage
        .getByRole("button", { name: "进入工作台", exact: true })
        .click();
      assert.equal((await login).status(), 401);
      assert.equal(
        await deniedPage.locator(".page-heading,.task-center-card").count(),
        0,
      );
      // These correctly signed old-format tokens use only the fixture key.
      // Native production rejects both old roles; successful native sessions
      // and owner-isolated task writes are checked immediately above.
      const key = JSON.parse(
          fs.readFileSync(
            path.join(nativeWorker.temp, "wrangler.json"),
            "utf8",
          ),
        ).vars.SESSION_SECRET,
        signed = (role) => {
          const payload = role + "." + (Math.floor(Date.now() / 1000) + 3600);
          return (
            payload +
            "." +
            crypto.createHmac("sha256", key).update(payload).digest("hex")
          );
        },
        recovery = await denied.request.get(nativeWorker.url + "/auth/me", {
          headers: { Cookie: "__Host-workbench=" + signed("admin") },
        });
      assert.equal(recovery.status(), 401);
      assert.equal((await recovery.json()).account, undefined);
      const recoveryData = await denied.request.get(
        nativeWorker.url + "/api/local/data",
        { headers: { Cookie: "__Host-workbench=" + signed("admin") } },
      );
      assert.equal(recoveryData.status(), 401);
      const recoveryBody = await recoveryData.json();
      assert.equal(recoveryBody.account, undefined);
      assert.equal(recoveryBody.tasks, undefined);
      assert.equal(recoveryBody.courses, undefined);
      const headers = {
        Cookie: "__Host-workbench=" + signed("preview"),
        Origin: nativeWorker.url,
      };
      for (const route of [
        "/auth/me",
        "/api/local/data",
        "/api/local/tasks/detail?id=private-task",
      ]) {
        assert.equal(
          (
            await denied.request.get(nativeWorker.url + route, { headers })
          ).status(),
          401,
        );
      }
      assert.equal(
        (
          await denied.request.post(
            nativeWorker.url + "/api/local/sessions/grade",
            {
              headers,
              data: {},
            },
          )
        ).status(),
        401,
      );
      await denied.close();
    },
  );
  assert.deepEqual(errors, []);
  if (evidence)
    fs.writeFileSync(
      path.join(evidence, "tasks-and-archives-results.json"),
      JSON.stringify(
        {
          version: readCurrentVersion(),
          passed: results.length,
          total: results.length,
          pageErrors: errors,
          isolated: true,
          checks: results,
          concurrencyCases: concurrency.length,
        },
        null,
        2,
      ) + "\n",
    );
  console.log(
    JSON.stringify({
      passed: results.length,
      pageErrors: errors.length,
      isolated: true,
    }),
  );
} finally {
  try {
    await browser.close();
  } finally {
    try {
      if (concurrencyWorker) await concurrencyWorker.close();
    } finally {
      if (nativeWorker) await nativeWorker.close();
      await worker.close();
    }
  }
}
