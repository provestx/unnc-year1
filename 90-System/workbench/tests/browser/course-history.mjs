// Explicit legacy read-only history is exercised with real native cookies and isolated synthetic D1.
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const app = path.resolve(import.meta.dirname, "../.."),
  state = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-account-preview-course-history-"),
  );
const evidence = path.resolve(
  process.env.BROWSER_EVIDENCE_DIR ||
    path.join(app, "outputs/account-preview/phase2"),
);
fs.mkdirSync(evidence, { recursive: true });
fs.chmodSync(state, 0o700);
const env = { ...process.env, ACCOUNT_PREVIEW_STATE: state };
for (const key of Object.keys(env))
  if (/TOKEN|SECRET|PASSWORD|API_KEY|CLOUDFLARE_ACCOUNT/i.test(key))
    delete env[key];
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close((error) => (error ? reject(error) : resolve(port)));
  });
});
const url = "http://localhost:" + port,
  log = fs.openSync(path.join(state, "launcher.log"), "w", 0o600);
const launcher = spawn(
  process.execPath,
  [path.join(app, "scripts/account-preview.mjs"), "--port", String(port)],
  { cwd: app, env, detached: true, stdio: ["ignore", log, log] },
);
let browser,
  credentials = {},
  failed = true;
const checks = [],
  errors = [],
  requests = [],
  screenshots = [],
  secrets = [];
const sanitize = (value) => {
  let text = String(value);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[synthetic secret redacted]");
  return text;
};
const aliceId = "10000000-0000-4000-8000-000000000001",
  bobId = "20000000-0000-4000-8000-000000000001";
async function ready() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null)
      throw new Error("Isolated launcher exited before readiness");
    try {
      const response = await fetch(url + "/auth/login", {
        signal: AbortSignal.timeout(1500),
      });
      if (
        response.status === 200 &&
        response.headers.get("X-Workbench-Version") &&
        (await response.text()).includes("未发布的隔离预览")
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Isolated preview readiness timed out");
}
async function stop() {
  const kill = (signal) => {
    try {
      process.kill(-launcher.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  if (launcher.exitCode === null && launcher.signalCode === null)
    await new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      launcher.once("exit", done);
      kill("SIGTERM");
      timer = setTimeout(() => {
        kill("SIGKILL");
        done();
      }, 4000);
    });
  else kill("SIGTERM");
  fs.closeSync(log);
}
async function check(name, run) {
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function context(width = 1280, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height } }),
    page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(sanitize(e.message)));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/local/history"))
      requests.push({
        viewport: width,
        method: r.method(),
        path: u.pathname,
        filters: Object.fromEntries(
          [...u.searchParams].filter(([key]) => key !== "readAt"),
        ),
      });
  });
  return { ctx, page };
}
async function login(page, username) {
  await page.goto(url + "/auth/login");
  assert.ok(
    ["alice_demo", "bob_demo"].includes(username),
    "Known synthetic account required",
  );
  await page
    .getByLabel("邮箱", { exact: true })
    .fill(username + "@example.invalid");
  try {
    await page.getByLabel("密码", { exact: true }).fill(credentials[username]);
  } catch {
    throw new Error("Synthetic password field unavailable");
  }
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
}
async function revealLegacyHistory(page) {
  const summary = page.getByText("较早的作答记录（只读）", { exact: true });
  await summary.waitFor();
  if (!(await summary.evaluate((element) => element.parentElement.open)))
    await summary.click();
}
async function historyPage(page, target) {
  await page.goto(target);
  await revealLegacyHistory(page);
}
async function reloadHistory(page) {
  await page.reload();
  await revealLegacyHistory(page);
}
async function records(page, count) {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll(".history-record").length === expected &&
      !document.querySelector(".history-list[aria-busy=true]"),
    count,
  );
}
async function shot(page, name) {
  if (await page.locator(".history-dialog").count())
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll(".history-dialog")).every(
        (element) => getComputedStyle(element).opacity === "1",
      ),
    );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "History viewport must not overflow",
  );
  await page.screenshot({
    timeout: 30000,
    path: path.join(evidence, name),
    fullPage: !(await page.locator(".history-dialog").count()),
  });
  screenshots.push(name);
}
async function closeDialog(page) {
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator(".history-dialog").waitFor({ state: "detached" });
}
async function get(ctx, route, status = 200) {
  const response = await ctx.request.get(url + route);
  assert.equal(response.status(), status);
  return response.json();
}
function updateIsolatedDb(statement) {
  assert.ok(
    state.startsWith(
      path.join(os.tmpdir(), "unnc-account-preview-course-history-"),
    ),
  );
  const sql = path.join(state, "expiry.sql");
  fs.writeFileSync(sql, statement, { mode: 0o600 });
  const result = spawnSync(
    process.execPath,
    [
      path.join(app, "node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      path.join(state, "wrangler.json"),
      "--persist-to",
      path.join(state, "state"),
      "--file",
      sql,
    ],
    { cwd: state, env, encoding: "utf8" },
  );
  fs.rmSync(sql);
  if (result.status !== 0)
    throw new Error("Isolated D1 fixture mutation failed");
}

try {
  await ready();
  credentials = JSON.parse(
    fs.readFileSync(path.join(state, "credentials.json"), "utf8"),
  );
  secrets.push(...Object.values(credentials));
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  const desktop = await context(),
    a = desktop.page;
  await check(
    "Alice 普通历史只读且 owner 隔离，跨课程轮次按 distinct session 计数",
    async () => {
      await login(a, "alice_demo");
      assert.deepEqual(
        (await get(desktop.ctx, "/api/local/data")).sessions,
        [],
      );
      await historyPage(a, url + "/history");
      await records(a, 2);
      await a
        .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
        .waitFor();
      assert.match(
        await a
          .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
          .innerText(),
        /2 轮练习/,
      );
      assert.match(
        await a
          .getByRole("button", { name: "查看 ECON 练习记录", exact: true })
          .innerText(),
        /1 轮练习/,
      );
      assert.equal(
        (await a.locator(".history-view").innerText()).includes(
          "BOB_ONLY_SYNTHETIC",
        ),
        false,
      );
      const meta = await get(desktop.ctx, "/api/local/history/meta");
      assert.deepEqual(meta.courses, [
        { course: "ECON", count: 1 },
        { course: "MATH", count: 2 },
      ]);
      const list = await get(
        desktop.ctx,
        "/api/local/history?owner=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      );
      assert.equal(list.total, 2);
      assert.ok(
        list.records.every((record) => record.id.startsWith("10000000-")),
      );
      await get(desktop.ctx, "/api/local/history/session?id=" + bobId, 404);
      await shot(a, "history-desktop.png");
    },
  );
  const source =
    "/history?htab=questions&hweek=Week01&hmode=mastery&hstatus=unimported&hq=SHARED&hfrom=2026-01-01&hto=2027-01-01";
  await check(
    "课程卡进入独立 URL；完整筛选、来源与滚动在刷新和显式返回后恢复",
    async () => {
      await historyPage(a, url + source);
      await a.locator(".history-question").first().waitFor();
      await a
        .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
        .waitFor();
      assert.match(
        await a
          .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
          .innerText(),
        /1 轮练习/,
      );
      const sourceUrl = a.url();
      const sourceScroll = await a.evaluate(() => {
        window.scrollTo(
          0,
          Math.min(140, document.documentElement.scrollHeight - innerHeight),
        );
        return scrollY;
      });
      await a
        .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
        .evaluate((button) => button.click());
      await a.waitForURL("**/history/course/MATH?*");
      await a.locator(".history-question").first().waitFor();
      assert.equal(new URL(a.url()).searchParams.has("hcourse"), false);
      const saved = await a.evaluate(
        () => history.state.workbenchHistorySource,
      );
      assert.equal(saved.location.htab, "questions");
      assert.equal(saved.location.hq, "SHARED");
      assert.equal(saved.location.hstatus, "unimported");
      assert.equal(saved.scrollY, sourceScroll);
      await reloadHistory(a);
      await a.locator(".history-question").first().waitFor();
      assert.equal(new URL(a.url()).pathname, "/history/course/MATH");
      assert.equal(
        await a.getByPlaceholder("搜索题号、题干、知识点").inputValue(),
        "SHARED",
      );
      await shot(a, "history-course-filtered-desktop.png");
      await a
        .getByRole("button", { name: "返回练习历史", exact: true })
        .click();
      await a.waitForURL(sourceUrl);
      await a.locator(".history-question").first().waitFor();
      await a.waitForFunction(
        (expected) => Math.abs(scrollY - expected) <= 2,
        sourceScroll,
      );
      await a.goForward();
      await a.locator(".history-question").first().waitFor();
      assert.equal(new URL(a.url()).pathname, "/history/course/MATH");
      await a.goBack();
      await a.waitForURL(sourceUrl);
      const meta = requests
        .filter(
          (r) =>
            r.path === "/api/local/history/meta" && r.filters.q === "SHARED",
        )
        .at(-1);
      assert.deepEqual(
        Object.fromEntries(
          ["week", "mode", "status", "q", "from", "to"].map((key) => [
            key,
            meta.filters[key],
          ]),
        ),
        {
          week: "Week01",
          mode: "recall",
          status: "unimported",
          q: "SHARED",
          from: "2026-01-01",
          to: "2027-01-01",
        },
      );
      assert.equal(meta.filters.course, "");
    },
  );
  await check(
    "直接课程 URL 与刷新可读取本课记录；无来源的返回落到 /history",
    async () => {
      await historyPage(a, url + "/history/course/MATH");
      await records(a, 2);
      assert.equal(await a.locator(".history-courses").count(), 0);
      await reloadHistory(a);
      await records(a, 2);
      await shot(a, "history-course-desktop.png");
      await a
        .getByRole("button", { name: "返回练习历史", exact: true })
        .click();
      await a.waitForURL(url + "/history");
      await records(a, 2);
    },
  );
  await check(
    "本轮详情只读，用户归档、恢复与练习写入被禁用；自己的原答和批改可读",
    async () => {
      await historyPage(a, url + "/history/course/MATH?hsid=" + aliceId);
      await a
        .getByRole("dialog")
        .getByText("ALICE_ONLY_SYNTHETIC · 私有原始回答", { exact: false })
        .waitFor();
      assert.equal(
        (await a.getByRole("dialog").innerText()).includes(
          "BOB_ONLY_SYNTHETIC",
        ),
        false,
      );
      await a
        .getByText(
          "这份早期记录仅供查看，原答和已保存的反馈保留。继续学习请从当前课程资料开始。",
          { exact: true },
        )
        .waitFor();
      for (const name of ["移入回收站", "确认归档", "恢复记录"]) {
        assert.equal(
          await a.getByRole("button", { name, exact: true }).count(),
          0,
        );
      }
      await shot(a, "history-detail-readonly-desktop.png");
      for (const route of ["/api/local/history/archive", "/api/local/sessions"])
        assert.equal(
          (
            await desktop.ctx.request.post(url + route, {
              data: {
                id: aliceId,
                owner: "admin",
                role: "admin",
                archived: true,
              },
              headers: { Origin: url },
            })
          ).status(),
          403,
        );
      await closeDialog(a);
    },
  );
  await check(
    "共享题号的历次作答保留 course/week/mode/status/search/date 与 owner 范围",
    async () => {
      await historyPage(
        a,
        url + source.replace("/history?", "/history/course/MATH?"),
      );
      await a.locator(".history-question").first().click();
      await a.locator(".history-timeline>article").first().waitFor();
      assert.equal(await a.locator(".history-timeline>article").count(), 1);
      assert.equal(
        (await a.locator(".history-timeline").innerText()).includes(
          "BOB_ONLY_SYNTHETIC",
        ),
        false,
      );
      const timeline = requests
        .filter((r) => r.path === "/api/local/history/question")
        .at(-1);
      assert.deepEqual(
        Object.fromEntries(
          [
            "course",
            "week",
            "mode",
            "status",
            "q",
            "from",
            "to",
            "question",
          ].map((key) => [key, timeline.filters[key]]),
        ),
        {
          course: "MATH",
          week: "Week01",
          mode: "recall",
          status: "unimported",
          q: "SHARED",
          from: "2026-01-01",
          to: "2027-01-01",
          question: "SHARED-RQ01",
        },
      );
      const ownTimeline = await get(
        desktop.ctx,
        "/api/local/history/question?" + new URLSearchParams(timeline.filters),
      );
      assert.equal(ownTimeline.total, 1);
      assert.equal(ownTimeline.attempts.length, 1);
      assert.equal(ownTimeline.attempts[0].id, aliceId);
      assert.equal(
        (
          await get(
            desktop.ctx,
            "/api/local/history/question?question=SHARED-RQ01&course=ECON",
          )
        ).total,
        0,
      );
      await shot(a, "history-timeline-filtered-desktop.png");
      await closeDialog(a);
    },
  );
  await check(
    "回收站课程卡进入独立课程页，原答保留，返回保持 trash 来源",
    async () => {
      await historyPage(a, url + "/history?trash=true");
      await records(a, 1);
      // The record list and per-course metadata finish independently.
      await a
        .getByRole("button", { name: "查看 MATH 已归档记录", exact: true })
        .getByText(/1 轮练习/)
        .waitFor();
      assert.match(
        await a
          .getByRole("button", { name: "查看 MATH 已归档记录", exact: true })
          .innerText(),
        /1 轮练习/,
      );
      await a
        .getByRole("button", { name: "查看 MATH 已归档记录", exact: true })
        .click();
      await a.waitForURL("**/history/course/MATH?trash=true");
      await records(a, 1);
      await a.locator(".history-record").first().click();
      assert.equal(
        await a.getByRole("button", { name: "恢复记录", exact: true }).count(),
        0,
      );
      assert.match(
        await a.getByRole("dialog").innerText(),
        /ALICE_ONLY_SYNTHETIC/,
      );
      await closeDialog(a);
      await shot(a, "history-trash-course-desktop.png");
      await a
        .getByRole("button", { name: "返回已归档记录", exact: true })
        .click();
      await a.waitForURL(url + "/history?trash=true");
      await reloadHistory(a);
      await records(a, 1);
    },
  );
  await check(
    "回收站能力加载与失败均 fail-closed，不偷读普通历史；重试恢复真实归档记录",
    async () => {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      await a.route("**/api/local/history/capabilities?*", async (route) => {
        await gate;
        const response = await route.fetch();
        await route.fulfill({ response });
      });
      const start = requests.length;
      await historyPage(a, url + "/history/course/MATH?trash=true");
      await a.getByText("正在读取历史记录可用状态…", { exact: true }).waitFor();
      assert.deepEqual(
        requests
          .slice(start)
          .filter((r) => r.path !== "/api/local/history/capabilities"),
        [],
      );
      release();
      await records(a, 1);
      await a.unroute("**/api/local/history/capabilities?*");
      await a.route("**/api/local/history/capabilities?*", (route) =>
        route.fulfill({
          json: {
            version: 1,
            state: "migration-required",
            reason: "missing-table",
            checkedAt: new Date().toISOString(),
          },
        }),
      );
      const failureStart = requests.length;
      await historyPage(a, url + "/history/course/MATH?trash=true");
      await a
        .getByText(
          "此账号历史与已归档记录暂时不可用，请稍后重试。原记录仍保留。",
          {
            exact: true,
          },
        )
        .waitFor();
      assert.equal(await a.locator(".history-record").count(), 0);
      assert.deepEqual(
        requests
          .slice(failureStart)
          .filter((r) => r.path !== "/api/local/history/capabilities"),
        [],
      );
      assert.equal(
        (await a.locator(".history-view").innerText()).includes(
          "历史记录仍可阅读",
        ),
        false,
      );
      await shot(a, "history-trash-unavailable-desktop.png");
      await a.unroute("**/api/local/history/capabilities?*");
      await a
        .getByRole("button", { name: "重新检查已归档记录", exact: true })
        .click();
      await records(a, 1);
    },
  );
  const mobile = await context(375, 812),
    b = mobile.page;
  await check(
    "375px Bob 独立课程历史与回收站可键盘打开、阅读与返回，无 Alice 原答或横向溢出",
    async () => {
      await login(b, "bob_demo");
      await historyPage(b, url + "/history");
      await records(b, 2);
      await b
        .getByRole("button", { name: "查看 ECON 练习记录", exact: true })
        .waitFor();
      assert.match(
        await b
          .getByRole("button", { name: "查看 ECON 练习记录", exact: true })
          .innerText(),
        /2 轮练习/,
      );
      assert.match(
        await b
          .getByRole("button", { name: "查看 MATH 练习记录", exact: true })
          .innerText(),
        /1 轮练习/,
      );
      await shot(b, "history-mobile.png");
      await b
        .getByRole("button", { name: "查看 ECON 练习记录", exact: true })
        .focus();
      await b.keyboard.press("Enter");
      await records(b, 2);
      assert.equal(new URL(b.url()).pathname, "/history/course/ECON");
      await shot(b, "history-course-mobile.png");
      await b.locator(".history-record").first().click();
      await b.locator(".history-readonly-note").waitFor();
      assert.match(
        await b.getByRole("dialog").innerText(),
        /BOB_ONLY_SYNTHETIC/,
      );
      assert.equal(
        (await b.getByRole("dialog").innerText()).includes(
          "ALICE_ONLY_SYNTHETIC",
        ),
        false,
      );
      await shot(b, "history-detail-mobile.png");
      await b.keyboard.press("Escape");
      await b.locator(".history-dialog").waitFor({ state: "detached" });
      await b.getByRole("button", { name: "已归档记录", exact: true }).click();
      await records(b, 1);
      await shot(b, "history-trash-course-mobile.png");
      await b
        .getByRole("button", { name: "返回练习历史", exact: true })
        .click();
      await b.waitForURL(url + "/history");
      await records(b, 2);
      await get(mobile.ctx, "/api/local/history/session?id=" + aliceId, 404);
    },
  );
  await check(
    "历史标签支持方向键循环与 Home/End，并与可访问面板对应且只保留当前标签在 Tab 顺序中",
    async () => {
      await historyPage(b, url + "/history");
      await records(b, 2);
      const rounds = b.getByRole("tab", { name: "按练习回看", exact: true }),
        questions = b.getByRole("tab", { name: "按题目回看", exact: true });
      await rounds.focus();
      for (const [key, expected] of [
        ["ArrowRight", "questions"],
        ["ArrowRight", "rounds"],
        ["ArrowLeft", "questions"],
        ["Home", "rounds"],
        ["End", "questions"],
      ]) {
        await b.keyboard.press(key);
        const active = expected === "rounds" ? rounds : questions,
          inactive = expected === "rounds" ? questions : rounds;
        assert.equal(await active.getAttribute("aria-selected"), "true");
        assert.equal(await active.getAttribute("tabindex"), "0");
        assert.equal(await inactive.getAttribute("tabindex"), "-1");
        assert.equal(
          await active.evaluate((el) => el === document.activeElement),
          true,
        );
        const panelId = await active.getAttribute("aria-controls");
        const panel = b.locator("#" + panelId);
        assert.equal(await panel.getAttribute("role"), "tabpanel");
        assert.equal(
          await panel.getAttribute("aria-labelledby"),
          await active.getAttribute("id"),
        );
        assert.equal(await panel.isVisible(), true);
        const otherPanel = b.locator(
          "#" + (await inactive.getAttribute("aria-controls")),
        );
        assert.equal(await otherPanel.count(), 1);
        assert.equal(await otherPanel.isVisible(), false);
      }
      await b.keyboard.press("Home");
      await records(b, 2);
    },
  );
  await check(
    "历史标签连续 Back/Forward 与静默认证同步选中标签焦点，搜索框的输入与焦点不被抢走",
    async () => {
      await historyPage(b, url + "/history");
      await records(b, 2);
      const rounds = b.getByRole("tab", { name: "按练习回看", exact: true }),
        search = b.getByPlaceholder("搜索题号、题干、知识点");
      await search.fill("BOB");
      await rounds.focus();
      await b.keyboard.press("ArrowRight");
      const assertTab = async (expected, expectedFocus) => {
        await b.waitForFunction(
          (tab) =>
            document
              .getElementById("history-tab-" + tab)
              ?.getAttribute("aria-selected") === "true",
          expected,
        );
        const selected = b.locator("#history-tab-" + expected);
        assert.equal(await selected.getAttribute("tabindex"), "0");
        const focus = await b.evaluate(() => ({
          id: document.activeElement?.id,
          search: document.activeElement?.matches(".history-search input"),
        }));
        if (expectedFocus === "search")
          assert.equal(
            focus.search,
            true,
            "History navigation stole search focus",
          );
        else
          assert.equal(
            focus.id,
            "history-tab-" + expected,
            "History navigation left focus on the previously selected tab",
          );
        assert.equal(await search.inputValue(), "BOB");
      };
      const backWhileValidating = async () => {
        let release;
        const gate = new Promise((resolve) => {
          release = resolve;
        });
        let received;
        const requested = new Promise((resolve) => {
          received = resolve;
        });
        await b.route("**/auth/me", async (route) => {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          assert.equal((await response.json()).account.username, "bob_demo");
          received();
          await gate;
          await route.fulfill({ response });
        });
        try {
          const confirmed = b.waitForResponse("**/auth/me");
          await b.evaluate(() => {
            const now = Date.now.bind(Date);
            Date.now = () => now() + 60_001;
            window.dispatchEvent(new Event("focus"));
          });
          await requested;
          assert.equal(
            await b.locator("#workbench-session-validation").count(),
            0,
          );
          await b.goBack();
          await b.waitForFunction(
            () =>
              document
                .getElementById("history-tab-rounds")
                ?.getAttribute("aria-selected") === "true",
          );
          assert.deepEqual(
            await b.evaluate(() => ({
              gated: document.documentElement.hasAttribute(
                "data-workbench-revalidating",
              ),
              privateFocus: !!document
                .querySelector(".history-view")
                ?.contains(document.activeElement),
            })),
            { gated: false, privateFocus: true },
          );
          release();
          await (await confirmed).finished();
          await b.waitForFunction(
            () =>
              !document.documentElement.hasAttribute(
                "data-workbench-revalidating",
              ),
          );
        } finally {
          release();
          await b.unroute("**/auth/me");
        }
      };
      await assertTab("questions", "tab");
      await backWhileValidating();
      await assertTab("rounds", "tab");
      await b.goForward();
      await assertTab("questions", "tab");
      for (const [direction, expected] of [
        ["goBack", "rounds"],
        ["goForward", "questions"],
        ["goBack", "rounds"],
        ["goForward", "questions"],
      ]) {
        await b[direction]();
        await assertTab(expected, "tab");
      }
      await search.focus();
      await backWhileValidating();
      await assertTab("rounds", "search");
      await b.goForward();
      await assertTab("questions", "search");
      for (const [direction, expected] of [
        ["goBack", "rounds"],
        ["goForward", "questions"],
        ["goBack", "rounds"],
        ["goForward", "questions"],
      ]) {
        await b[direction]();
        await assertTab(expected, "search");
      }
      await rounds.click();
      await search.fill("");
      await records(b, 2);
    },
  );
  await check(
    "历史 GET 超时显示重试，重试读取真实合成记录，迟到旧响应与离开后响应不覆盖当前页",
    async () => {
      const q = await desktop.ctx.newPage();
      q.setDefaultTimeout(20000);
      q.on("pageerror", (e) => errors.push(sanitize(e.message)));
      await q.clock.install();
      let release;
      let firstRequest;
      const requested = new Promise((resolve) => {
        firstRequest = resolve;
      });
      let n = 0;
      await q.route("**/api/local/history?*", async (route) => {
        if (++n !== 1) return route.continue();
        firstRequest();
        await new Promise((resolve) => {
          release = resolve;
        });
        await route
          .fulfill({ json: { total: 999, sessions: [], questions: [] } })
          .catch(() => {});
      });
      try {
        await historyPage(q, url + "/history/course/MATH");
        await requested;
        await q
          .locator(".history-list .content-loading[role=status]")
          .waitFor();
        await q.clock.fastForward(15001);
        await q
          .locator(".history-error[role=alert]")
          .filter({ hasText: "读取记录超时" })
          .waitFor();
        assert.equal(
          await q.locator(".history-list").getAttribute("aria-busy"),
          "false",
        );
        await q
          .locator(".history-error")
          .getByRole("button", { name: "重试", exact: true })
          .click();
        await records(q, 2);
        release();
        await q.unrouteAll({ behavior: "wait" });
        assert.equal(await q.locator(".history-record").count(), 2);
        assert.equal(
          (await q.locator(".history-list").innerText()).includes("999"),
          false,
        );
        let releaseLeaving;
        let requestLeaving;
        const leaving = new Promise((resolve) => {
          requestLeaving = resolve;
        });
        await q.route("**/api/local/history?*", async (route) => {
          requestLeaving();
          await new Promise((resolve) => {
            releaseLeaving = resolve;
          });
          await route
            .fulfill({ json: { total: 999, sessions: [], questions: [] } })
            .catch(() => {});
        });
        try {
          await historyPage(q, url + "/history/course/MATH");
          await leaving;
          await q
            .getByRole("link", { name: "课程与资料", exact: true })
            .click();
          await q
            .getByRole("heading", { name: "课程与资料", exact: true })
            .waitFor();
          releaseLeaving();
          await q.unrouteAll({ behavior: "wait" });
          assert.equal(await q.locator(".history-view").count(), 0);
          assert.equal(
            await q
              .getByRole("heading", { name: "课程与资料", exact: true })
              .count(),
            1,
          );
        } finally {
          releaseLeaving?.();
        }
      } finally {
        release?.();
        await q.unrouteAll({ behavior: "wait" });
        await q.close();
      }
    },
  );
  await check(
    "未标注课程使用安全内部路径打开；其他异常课程卡提示并禁用",
    async () => {
      const id = "10000000-0000-4000-8000-000000000004",
        payload = {
          label: "ALICE_ONLY_SYNTHETIC unknown course",
          mode: "recall",
          index: 2,
          items: [
            {
              id: "UNCLASSIFIED-RQ01",
              course: "",
              week: "Week01",
              question: "ALICE_ONLY_SYNTHETIC unclassified question",
              answer: "ALICE_ONLY_SYNTHETIC unclassified answer",
              state: "answered",
            },
            {
              id: "INVALID-RQ01",
              course: "invalid-course",
              week: "Week01",
              question: "ALICE_ONLY_SYNTHETIC invalid course question",
              answer: "ALICE_ONLY_SYNTHETIC invalid course answer",
              state: "answered",
            },
          ],
        };
      updateIsolatedDb(
        "INSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES('" +
          id +
          "','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-10-10T12:00:00Z','2026-10-10T12:00:00Z','awaiting-review','" +
          JSON.stringify(payload).replaceAll("'", "''") +
          "');",
      );
      try {
        await historyPage(a, url + "/history");
        await records(a, 3);
        const unknown = a.getByRole("button", {
            name: "查看 未标注 练习记录",
            exact: true,
          }),
          invalid = a.getByRole("button", {
            name: "查看 invalid-course 练习记录",
            exact: true,
          });
        await unknown.waitFor();
        assert.ok(await invalid.isDisabled());
        assert.match(await invalid.innerText(), /标记异常/);
        await unknown.click();
        await a.waitForURL(url + "/history/course/UNCLASSIFIED");
        await records(a, 1);
        await a
          .getByRole("heading", { name: "未标注 · 练习记录", exact: true })
          .waitFor();
        await a.locator(".history-record").first().click();
        await a
          .getByRole("dialog")
          .getByText("ALICE_ONLY_SYNTHETIC unclassified answer", {
            exact: true,
          })
          .waitFor();
        await shot(a, "history-unclassified-desktop.png");
        await a.getByRole("button", { name: "历次作答", exact: true }).click();
        await a.locator(".history-timeline>article").first().waitFor();
        assert.match(
          await a.locator(".history-timeline").innerText(),
          /ALICE_ONLY_SYNTHETIC unclassified answer/,
        );
        const unknownTimeline = await get(
          desktop.ctx,
          "/api/local/history/question?course=" +
            encodeURIComponent("未标注") +
            "&question=UNCLASSIFIED-RQ01",
        );
        assert.equal(unknownTimeline.total, 1);
        assert.equal(unknownTimeline.attempts[0].items.length, 1);
        await closeDialog(a);
      } finally {
        updateIsolatedDb(
          "DELETE FROM cloud_sessions WHERE id='" +
            id +
            "' AND owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';",
        );
      }
    },
  );
  const preview = await context(),
    p = preview.page;
  await check(
    "旧 preview 会话返回登录页，直接课程历史不读取 admin 私有数据，历史 API 拒绝访问",
    async () => {
      // Seed a signed legacy preview cookie using this disposable fixture's
      // synthetic key; the current login form no longer offers legacy login.
      const payload = "preview." + (Math.floor(Date.now() / 1000) + 3600);
      const signature = crypto
        .createHmac("sha256", credentials.legacySessionKey)
        .update(payload)
        .digest("hex");
      await preview.ctx.addCookies([
        {
          name: "workbench-local",
          value: payload + "." + signature,
          url,
          httpOnly: true,
          sameSite: "Strict",
        },
        {
          name: "__Host-workbench",
          value: payload + "." + signature,
          url: url.replace("http:", "https:"),
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const legacyIdentity = await preview.ctx.request.get(url + "/auth/me");
      assert.equal(legacyIdentity.status(), 200);
      assert.equal((await legacyIdentity.json()).account.role, "preview");
      assert.equal(
        (await preview.ctx.request.get(url + "/api/local/history")).status(),
        403,
      );
      await p.goto(url + "/auth/login");
      await p
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      const start = requests.length;
      await p.goto(url + "/history/course/MATH?hsid=" + aliceId);
      await p.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await p
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await p.locator(".history-view,.practice-layout").count(),
        0,
      );
      assert.deepEqual(requests.slice(start), []);
      for (const route of [
        "/api/local/history",
        "/api/local/history/meta",
        "/api/local/history/session?id=" + aliceId,
        "/api/local/history/question?question=SHARED-RQ01",
        "/api/local/history/capabilities",
      ]) {
        const response = await preview.ctx.request.get(url + route);
        assert.ok([401, 403].includes(response.status()));
        assert.doesNotMatch(await response.text(), /ALICE_ONLY_SYNTHETIC/);
      }
    },
  );
  await check(
    "历史读取遇到真实过期 401 时，无需 focus 即清全部工作台资料并跳回登录",
    async () => {
      await historyPage(a, url + "/history/course/MATH");
      await records(a, 2);
      await a.bringToFront();
      await a.evaluate(() => {
        window.addEventListener(
          "focus",
          (event) => event.stopImmediatePropagation(),
          true,
        );
        document.addEventListener(
          "visibilitychange",
          (event) => event.stopImmediatePropagation(),
          true,
        );
      });
      updateIsolatedDb(
        "UPDATE auth_sessions SET expires_at=0 WHERE user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';",
      );
      await get(desktop.ctx, "/api/local/history/session?id=" + aliceId, 401);
      await a.getByPlaceholder("搜索题号、题干、知识点").fill("expire-read");
      await a
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(await a.locator(".account-preview-banner").count(), 0);
      assert.equal(await a.locator(".history-view").count(), 0);
      assert.equal(await a.locator(".course-card").count(), 0);
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    requests.filter((r) => r.method !== "GET"),
    [],
  );
  failed = false;
  fs.rmSync(path.join(evidence, "course-history-failure.json"), {
    force: true,
  });
  fs.rmSync(path.join(evidence, "course-history-failure.png"), { force: true });
  fs.writeFileSync(
    path.join(evidence, "course-history-results.json"),
    JSON.stringify(
      {
        passed: checks.length,
        isolated: true,
        runtime: "built Worker + fixed Miniflare/workerd",
        checks,
        pageErrors: errors,
        screenshots,
        limitations: [
          "Chromium desktop and 375px viewport; native iOS Safari not executed.",
          "Only isolated synthetic account/session/archive fixtures used.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(evidence, "course-history-request-metadata.json"),
    JSON.stringify(requests, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: checks.length,
      pageErrors: errors.length,
      screenshots: screenshots.length,
      evidence,
    }),
  );
} catch (error) {
  const page = browser?.contexts().at(-1)?.pages().at(-1);
  if (page)
    try {
      await page.screenshot({
        timeout: 30000,
        path: path.join(evidence, "course-history-failure.png"),
      });
    } catch {}
  fs.writeFileSync(
    path.join(evidence, "course-history-failure.json"),
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        error: sanitize(error.message),
        pageErrors: errors,
        temporaryState: state,
      },
      null,
      2,
    ) + "\n",
  );
  console.error("FAIL " + sanitize(error.message));
  console.error("Retained isolated failure state: " + state);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stop();
  if (!failed) fs.rmSync(state, { recursive: true, force: true });
}
