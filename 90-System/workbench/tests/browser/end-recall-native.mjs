// Actual built Workbench/Worker/D1/R2. All sources/accounts/answers synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.END_RECALL_NATIVE_DIR || "/tmp/unnc-end-recall-native";
fs.mkdirSync(dir, { recursive: true });
const f = await startNativeFixture({
  usernames: ["endr375", "endr390", "endr1280"],
  emptyAccounts: ["endr375", "endr390", "endr1280"],
  questionCount: 2,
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
    let hold = false,
      release;
    const gate = new Promise((resolve) => (release = resolve)),
      posts = [],
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await c.route("**/*", async (route) => {
      const r = route.request(),
        u = new URL(r.url());
      assert.equal(u.origin, f.url);
      if (
        r.method() === "POST" &&
        u.pathname.startsWith("/api/local/v2/learning/")
      ) {
        posts.push(u.pathname);
        if (hold && u.pathname.endsWith("/answer")) await gate;
      }
      return route.continue();
    });
    try {
      await f.login(p, `endr${width}`);
      const source = await f.seedLearning(c);
      await f.openLearning(p, source);
      const sid = new URL(p.url()).searchParams.get("psid"),
        text = `Synthetic ended practice ${width}`;
      hold = true;
      await p
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .fill(text);
      await p
        .getByRole("button", { name: "结束本次练习", exact: true })
        .first()
        .click();
      const overview = p.getByRole("region", { name: "本轮练习概览" }),
        guide = p.locator(".first-practice-guide");
      await overview.waitFor();
      await guide
        .getByRole("heading", { name: "本次作答已结束", exact: true })
        .waitFor();
      await p.screenshot({
        path: path.join(dir, `pending-${width}.png`),
        fullPage: true,
      });
      assert.equal(new URL(p.url()).searchParams.get("psid"), sid);
      assert.equal(await overview.locator("textarea").count(), 0);
      hold = false;
      release();
      await overview
        .getByText("作答已自动保存并确认", { exact: true })
        .waitFor();
      const response = await f.api(
        c,
        "/api/local/v2/learning/session?sessionId=" + sid,
      );
      assert.equal(response.status(), 200);
      const session = (await response.json()).session;
      assert.equal(session.answers.length, 1);
      assert.equal(session.answers[0].text, text);
      assert.equal(session.state, "active");
      assert.equal(session.job, null);
      await guide
        .getByRole("button", { name: "定位当前操作", exact: true })
        .click();
      const resume = overview.getByRole("button", {
        name: "继续本轮作答",
        exact: true,
      });
      assert.equal(
        await resume.evaluate((el) => el === document.activeElement),
        true,
      );
      await resume.click();
      assert.equal(
        await p
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .inputValue(),
        text,
      );
      await p
        .getByRole("button", { name: "结束本次练习", exact: true })
        .last()
        .click();
      await p.reload();
      await overview.waitFor();
      assert.equal(posts.filter((v) => v.endsWith("/answer")).length, 1);
      assert.equal(posts.filter((v) => v.endsWith("/grade")).length, 0);
      assert.equal(
        await p.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      assert.deepEqual(errors, []);
      await p.screenshot({
        path: path.join(dir, `saved-reloaded-${width}.png`),
        fullPage: true,
      });
      results.push({
        width,
        sid,
        immediateOverview: true,
        guideResumeTarget: true,
        savedAnswerPreserved: true,
        activeRecord: true,
        answerPosts: 1,
        gradePosts: 0,
        reloadOverview: true,
      });
    } finally {
      hold = false;
      release();
      await c.close();
    }
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS native end recall", JSON.stringify(results));
} finally {
  await b.close();
  await f.close();
}
