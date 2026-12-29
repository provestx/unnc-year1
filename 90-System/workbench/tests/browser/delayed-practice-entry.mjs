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
      await p
        .locator(".studio-nav-tab:visible")
        .filter({ hasText: label })
        .click();
      await p.waitForURL((url) => url.pathname.startsWith("/" + view));
    };
    try {
      await f.login(p, "entry_user");
      const source = await f.seedLearning(c);
      const panel = await f.openLearning(p, source, { start: false });
      held = true;
      const start = panel.getByRole("button", {
        name: /^开始作答 · \d+ 题$/,
        exact: true,
      });
      await start.click();
      await waiting;
      assert.equal(
        await panel.locator(".learning-start-practice").isDisabled(),
        true,
        "pending start cannot be clicked twice",
      );
      await go("任务", "tasks");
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
      await go("练习", "practice");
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
      const saved = p.waitForResponse(
        (r) =>
          r.url().endsWith("/learning/answer") &&
          r.request().method() === "POST",
      );
      await answer.fill("Synthetic draft after navigation");
      const reply = await saved;
      assert.equal(reply.status(), 200);
      assert.equal(reply.request().postDataJSON().sessionId, sid);
      await p
        .getByText("作答已自动保存并确认", { exact: true })
        .first()
        .waitFor();
      await p.reload();
      await answer.waitFor();
      assert.equal(
        await answer.inputValue(),
        "Synthetic draft after navigation",
      );
      assert.equal(new URL(p.url()).searchParams.get("psid"), sid);
      // Only a pending return may open a session. A later explicit root visit
      // must still show the module home, with the same draft available on Back.
      await go("练习", "practice");
      await answer.waitFor({ state: "hidden" });
      assert.equal(new URL(p.url()).searchParams.get("psid"), null);
      await p.goBack();
      await answer.waitFor();
      assert.equal(new URL(p.url()).searchParams.get("psid"), sid);
      assert.equal(
        await answer.inputValue(),
        "Synthetic draft after navigation",
      );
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
