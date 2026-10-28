// Actual local Worker/D1; a delayed synthetic open response, no model grading.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.DELAYED_ENTRY_DIR || "/tmp/unnc-delayed-practice-entry";
fs.mkdirSync(dir, { recursive: true });
const f = await startNativeFixture({
  usernames: ["entry_user"],
  emptyAccounts: ["entry_user"],
});
const b = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const width of [375, 390, 1280]) {
    const c = await b.newContext({ viewport: { width, height: 844 } }),
      p = await c.newPage();
    p.setDefaultTimeout(12000);
    let held = false,
      release,
      started;
    const gate = new Promise((r) => (release = r)),
      waiting = new Promise((r) => (started = r));
    const posts = [],
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await c.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      assert.equal(u.origin, f.url);
      if (
        r.request().method() === "POST" &&
        u.pathname === "/api/local/v2/learning/open"
      ) {
        posts.push(r.request().postDataJSON());
        if (held) {
          started();
          await gate;
        }
      }
      return r.continue();
    });
    const go = async (label, view) => {
      if (width < 768) {
        await p.getByRole("button", { name: "切换导航", exact: true }).click();
        await p
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor();
      }
      await p
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true })
        .click();
      await p.waitForFunction(
        (v) =>
          document
            .querySelector(".workbench-page")
            ?.dataset.page.startsWith(v + ":"),
        view,
      );
      if (width < 768)
        await p
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
    };
    try {
      await f.login(p, "entry_user");
      const source = await f.seedLearning(c);
      const panel = await f.openLearning(p, source, { start: false });
      held = true;
      const start = panel.getByRole("button", {
        name: "开始个人练习",
        exact: true,
      });
      await start.click();
      await waiting;
      assert.equal(
        await start.isDisabled(),
        true,
        "pending start cannot be clicked twice",
      );
      await go("任务中心", "tasks");
      held = false;
      release();
      const answer = p.getByRole("textbox", {
        name: "第 1 题作答",
        exact: true,
        includeHidden: true,
      });
      await answer.waitFor({ state: "attached" });
      assert.equal(
        new URL(p.url()).pathname,
        "/tasks",
        "late open must not redirect",
      );
      await go("回忆练习", "practice");
      await answer.waitFor();
      await p.screenshot({
        path: path.join(dir, `returned-${width}.png`),
        fullPage: true,
      });
      assert.ok(
        new URL(p.url()).searchParams.get("psid"),
        "return must bind the same opened round for refresh",
      );
      const sid = new URL(p.url()).searchParams.get("psid");
      await p.reload();
      await answer.waitFor();
      assert.equal(new URL(p.url()).searchParams.get("psid"), sid);
      assert.equal(posts.length, 1);
      assert.deepEqual(errors, []);
      results.push({
        width,
        posts: posts.length,
        sessionId: sid,
        lateResponseStaysOnTasks: true,
        returnAndReloadSameRound: true,
      });
    } finally {
      held = false;
      release();
      fs.writeFileSync(
        path.join(dir, `result-${width}.json`),
        JSON.stringify({ url: p.url(), posts: posts.length, errors }, null, 2),
      );
      await c.close();
    }
  }
  console.log("PASS delayed open continuity", JSON.stringify(results));
} finally {
  await b.close();
  await f.close();
}
