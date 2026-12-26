// Built Workbench + local isolated Worker/D1/R2. The fixture intercepts model
// egress with synthetic responses; no production accounts, writes or AI calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "linked review grade defers task reads; a late old-account response cannot replace the next account",
  { timeout: 180000 },
  async (t) => {
    const fixture = await startNativeFixture({
      usernames: ["native_alice", "native_bob"],
      reviewSuggestions: true,
    });
    t.after(() => fixture.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    t.after(() => context.close());
    const page = await context.newPage(),
      calls = [],
      errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", (e) => errors.push(e.message));
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === fixture.url
        ? route.continue()
        : route.abort(),
    );
    page.on("request", (req) =>
      calls.push({
        path: new URL(req.url()).pathname,
        method: req.method(),
        body:
          req.method() === "POST" &&
          new URL(req.url()).pathname.startsWith("/api/local/")
            ? req.postDataJSON()
            : null,
      }),
    );
    const api = async (path, body) => {
      const response = await fixture.api(
        context,
        "/api/local/v2/" + path,
        body,
      );
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const readSession = async (id) =>
      (await api("learning/session?sessionId=" + id)).session;
    const until = async (fn, label) => {
      const end = Date.now() + 20000;
      while (Date.now() < end) {
        const value = await fn();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Synthetic fixture timed out: " + label);
    };
    const session = await fixture.login(page, "native_alice");
    const source = await fixture.seedLearning(context);
    const opened = await api("learning/open", {
      operationId: randomUUID(),
      mode: "recall",
      source: {
        materialVersionId: source.materialVersionId,
        setId: source.initial.setId,
        setRevision: source.initial.revision,
        questionIds: source.initial.questions.map((q) => q.questionId),
      },
    });
    const originalId = opened.receipt.sessionId;
    for (const question of source.initial.questions) {
      const current = await readSession(originalId);
      await api("learning/answer", {
        operationId: randomUUID(),
        sessionId: originalId,
        expectedRevision: current.revision,
        questionId: question.questionId,
        answer: "synthetic previous answer",
        condition: "independent",
      });
    }
    const current = await readSession(originalId);
    await api("learning/grade", {
      operationId: randomUUID(),
      sessionId: originalId,
      expectedRevision: current.revision,
    });
    const graded = await until(async () => {
      const value = await readSession(originalId);
      return value.job?.state === "complete" && value;
    }, "initial synthetic grade");
    const answerId = graded.answers[0].answerId;
    const selected = await api(
      "learning/review-result?sessionId=" +
        originalId +
        "&answerId=" +
        answerId,
    );
    assert.equal(selected.result.state, "ready");
    const arrangement = await api("learning/arrange-review", {
      operationId: randomUUID(),
      sessionId: originalId,
      answerId,
      date: selected.result.date,
    });
    assert.equal(arrangement.saved, true);
    await page.goto(fixture.url + "/tasks/" + arrangement.task.id);
    await page.getByRole("button", { name: "开始复习", exact: true }).click();
    const field = page.getByRole("textbox", {
      name: "第 1 题作答",
      exact: true,
    });
    await field.waitFor();
    const linkedId = new URL(page.url()).searchParams.get("psid");
    assert.ok(linkedId, "review opens its own practice session");
    assert.equal((await readSession(linkedId)).reviewBasis.answerId, answerId);
    await field.fill("synthetic linked review answer");
    await until(async () => {
      const value = await readSession(linkedId);
      return value.answers.some(
        (a) => a.text === "synthetic linked review answer",
      );
    }, "answer save");
    const grade = page.getByRole("button", {
      name: "开始 AI 批改",
      exact: true,
    });
    await grade.waitFor();
    await until(() => grade.isEnabled(), "grade enabled");
    let release,
      held = false;
    const gate = new Promise((r) => (release = r));
    await page.route("**/api/local/v2/learning/grade", async (route) => {
      held = true;
      await gate;
      try {
        await route.continue();
      } catch {
        /* navigation may abort the browser request */
      }
    });
    const before = calls.length;
    await grade.click();
    await until(() => held, "grade POST intercepted");
    const duringStart = calls.length;
    await page
      .locator('[aria-label="书桌主导航"]')
      .getByRole("button", { name: "今天", exact: true })
      .click();
    await page.waitForTimeout(1000);
    const taskRead = (c) =>
      c.method === "GET" &&
      (/\/learning\/(calendar|review-plan|task-deadlines)$/.test(c.path) ||
        c.path === "/api/local/tasks/data" ||
        c.path === "/api/local/data");
    const early = calls.slice(duringStart).filter(taskRead);
    assert.equal(
      calls
        .slice(before)
        .filter(
          (c) => c.path.endsWith("/learning/grade") && c.method === "POST",
        ).length,
      1,
      "one grade request",
    );
    const beforeRelease = calls.length;
    release();
    await until(async () => {
      const value = await readSession(linkedId);
      return value.job && value;
    }, "grade accepted");
    const afterGrade = await (
      await context.request.get(fixture.url + "/api/local/data")
    ).json();
    assert.equal(
      afterGrade.tasks.find((task) => task.id === arrangement.task.id)
        ?.completed,
      true,
      "the linked task is committed with grade acceptance",
    );
    await until(
      () => calls.slice(beforeRelease).some(taskRead),
      "task read after acceptance",
    );
    assert.equal(
      calls
        .slice(before)
        .filter(
          (c) => c.path.endsWith("/learning/grade") && c.method === "POST",
        ).length,
      1,
      "no automatic second grade",
    );
    // Hold an actual A workspace refresh after its response is fetched. Logout A
    // and login B in the same browser context, then deliver the old A response.
    let releaseRead,
      fetchStarted = false;
    const readGate = new Promise((r) => (releaseRead = r));
    await page.route("**/api/local/data", async (route) => {
      const response = await route.fetch();
      fetchStarted = true;
      await readGate;
      try {
        await route.fulfill({ response });
      } catch {}
    });
    await page
      .locator('[aria-label="书桌主导航"]')
      .getByRole("button", { name: "刷新资料", exact: true })
      .click();
    await until(() => fetchStarted, "old account refresh held");
    const other = await context.newPage();
    await other.goto(fixture.url + "/");
    const logout = await context.request.post(fixture.url + "/auth/logout", {
      headers: { "X-Workbench-CSRF": session.csrfToken, Origin: fixture.url },
      maxRedirects: 0,
    });
    assert.ok([302, 303].includes(logout.status()));
    await fixture.login(other, "native_bob");
    releaseRead();
    await page.waitForURL((url) => url.pathname === "/auth/login", {
      timeout: 12000,
    });
    await page
      .getByRole("button", { name: "进入工作台", exact: true })
      .waitFor();
    assert.equal(
      (await (await context.request.get(fixture.url + "/auth/me")).json())
        .account.username,
      "native_bob",
    );
    // A response must not populate Bob's document with A's private material.
    assert.equal(
      (await other.locator("body").innerText()).includes(
        "NATIVE_ALICE_ONLY_SYNTHETIC",
      ),
      false,
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(
      early,
      [],
      "no task/calendar GET while linked grade POST is held",
    );
  },
);
