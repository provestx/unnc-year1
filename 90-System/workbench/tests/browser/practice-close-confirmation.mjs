// Synthetic local Worker/D1 and independent headless Chromium only.
// These renderer tests cover retained mode slots and legacy close decisions.
// Drill read fixtures consistently map our own seeded mastery records to drill;
// server-side drill canonicalization and model grading belong to other suites.
import assert from "node:assert/strict";
import { testWorker } from "./fixture.mjs";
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
  externalRequests = [];
async function check(name, run) {
  const ctx = await browser.newContext(),
    page = await ctx.newPage(),
    records = new Map(),
    reads = [],
    dialogs = [];
  let accept = false;
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  await ctx.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === new URL(worker.url).origin)
      return route.continue();
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  const mapped = (session) => {
    if (!session || records.get(session.id)?.mode !== "drill") return session;
    return {
      ...session,
      mode: "drill",
      drillFlow: "guided-v1",
      items: session.items.map((item) => ({
        ...item,
        question: "Synthetic retained drill prompt",
        originalQuestion: item.originalQuestion || item.question,
        subIndex: 1,
        subTotal: 1,
      })),
    };
  };
  await page.route("**/api/local/data", async (route) => {
    const response = await route.fetch(),
      data = await response.json();
    data.questions = data.questions.map((question, index) => ({
      ...question,
      ...(index === 0
        ? {
            mastery: "模糊",
            revisedQuestion: "Synthetic retained drill prompt",
            drillQuestions: ["Synthetic retained drill prompt"],
          }
        : {}),
    }));
    data.sessions = data.sessions
      .filter((session) => records.has(session.id))
      .map(mapped);
    await route.fulfill({ response, json: data });
  });
  await page.route("**/api/local/history/session?*", async (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("id"));
    const response = await route.fetch(),
      data = await response.json();
    if (data.session) data.session = mapped(data.session);
    await route.fulfill({ response, json: data });
  });
  const answer = () => page.getByLabel("我的回答"),
    close = () =>
      page.getByRole("button", { name: "返回当前模式", exact: true }),
    record = (label) =>
      page.locator(".practice-aside .saved-session").filter({ hasText: label }),
    value = async (expected) => {
      await page.waitForFunction(
        (expected) =>
          document.querySelector('textarea[id^="recall-answer-"]')?.value ===
          expected,
        expected,
      );
    };
  async function seed(label, mode, savedAnswer) {
    const session = await page.evaluate(
      async ({ label, mode, savedAnswer }) => {
        const data = await (await fetch("/api/local/data")).json(),
          question = data.questions[0],
          response = await fetch("/api/local/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(mode ? { mode: "recall" } : {}),
              label,
              items: [
                { id: question.id, answer: savedAnswer, state: "pending" },
              ],
              index: 0,
            }),
          });
        if (!response.ok) throw new Error("Synthetic practice seed failed");
        return response.json();
      },
      { label, mode, savedAnswer },
    );
    records.set(session.id, { mode });
    return session;
  }
  async function refresh() {
    await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/local/data",
      ),
      page.getByRole("button", { name: "重新读取网站资料" }).click(),
    ]);
    await page.waitForFunction(
      () =>
        !document.querySelector('button[aria-label="重新读取网站资料"]')
          .disabled,
    );
  }
  async function open(label, expected, legacy = false) {
    await record(label).click();
    await value(expected);
    assert.equal(await close().count(), legacy ? 1 : 0);
  }
  async function failWrites() {
    await page.route("**/api/local/sessions", (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Synthetic close test save failure" },
      }),
    );
  }
  async function dirty(expected) {
    await answer().fill(expected);
    await page
      .getByText("保存失败：Synthetic close test save failure")
      .waitFor();
    await page.waitForFunction(
      () => !document.querySelector('textarea[id^="recall-answer-"]')?.disabled,
    );
    assert.equal(await answer().inputValue(), expected);
  }
  try {
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名").fill("admin");
    await page.getByLabel("密码").fill("synthetic-admin-only");
    await page.getByRole("button", { name: "进入工作台" }).click();
    await page.waitForSelector(".page-heading");
    await run({
      page,
      seed,
      refresh,
      open,
      dirty,
      failWrites,
      answer,
      close,
      record,
      value,
      reads,
      dialogs,
      decide: (value) => (accept = value),
    });
    results.push({ name, passed: true });
    console.log("PASS " + name);
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
    console.log("FAIL " + name + " " + error.message);
  } finally {
    await ctx.close();
  }
}
const practice = (page) =>
  page.getByRole("link", { name: "回忆练习", exact: true }).first().click();
try {
  await check(
    "legacy 未存答案关闭仅一次确认；取消保留，接受返回原模式",
    async ({
      page,
      seed,
      refresh,
      open,
      failWrites,
      dirty,
      answer,
      close,
      dialogs,
      reads,
      decide,
    }) => {
      await seed("Synthetic close legacy", undefined, "Synthetic legacy saved");
      await refresh();
      await practice(page);
      await open("Synthetic close legacy", "Synthetic legacy saved", true);
      await failWrites();
      await dirty("Synthetic legacy unsaved");
      const beforeReads = reads.length,
        beforeUrl = page.url();
      await close().click();
      assert.equal(dialogs.length, 1);
      assert.match(dialogs[0].message, /旧版练习有未保存的回答/);
      assert.equal(await close().count(), 1);
      assert.equal(await answer().inputValue(), "Synthetic legacy unsaved");
      assert.equal(page.url(), beforeUrl);
      assert.equal(reads.length, beforeReads);
      decide(true);
      await close().click();
      assert.equal(dialogs.length, 1, "A shown warning is not discard consent");
      assert.equal(await answer().inputValue(), "Synthetic legacy unsaved");
      await dirty("Synthetic legacy genuinely edited again");
      await close().click();
      assert.equal(dialogs.length, 2);
      assert.equal(await close().count(), 0);
      assert.equal(await answer().count(), 0);
      await page
        .getByRole("button", { name: "开始回忆练习", exact: true })
        .waitFor();
      assert.equal(reads.length, beforeReads);
    },
  );
  await check(
    "legacy 保存处理中拒绝关闭，无丢弃确认且保留答案",
    async ({ page, seed, refresh, open, answer, close, dialogs }) => {
      await seed("Synthetic busy legacy", undefined, "Synthetic legacy saved");
      await refresh();
      await practice(page);
      await open("Synthetic busy legacy", "Synthetic legacy saved", true);
      let release, notify;
      const gate = new Promise((resolve) => (release = resolve)),
        started = new Promise((resolve) => (notify = resolve));
      await page.route("**/api/local/sessions", async (route) => {
        notify();
        await gate;
        await route.fulfill({
          status: 503,
          json: { error: "Synthetic held legacy save" },
        });
      });
      try {
        await answer().fill("Synthetic busy legacy unsaved");
        await page
          .getByRole("button", { name: "保存草稿", exact: true })
          .click();
        await Promise.race([
          started,
          page.waitForTimeout(8000).then(() => {
            throw new Error("Synthetic legacy save did not start");
          }),
        ]);
        assert.equal(await close().isEnabled(), true);
        await close().click();
        await page
          .getByText("旧版练习正在保存或处理，请完成后再返回当前模式。")
          .waitFor();
        assert.equal(dialogs.length, 0);
        assert.equal(await close().count(), 1);
        assert.equal(
          await answer().inputValue(),
          "Synthetic busy legacy unsaved",
        );
      } finally {
        release();
      }
      await page
        .getByText("Synthetic held legacy save", { exact: true })
        .waitFor();
    },
  );
  for (const mode of ["recall", "drill"]) {
    await check(
      `${mode} 与 legacy 双脏槽替换合并一次确认，取消无 GET 且保留两槽答案`,
      async ({
        page,
        seed,
        refresh,
        open,
        failWrites,
        dirty,
        answer,
        close,
        value,
        reads,
        dialogs,
        decide,
      }) => {
        const currentLabel = `Synthetic ${mode} current`,
          nextLabel = `Synthetic ${mode} replacement`,
          legacyLabel = `Synthetic ${mode} legacy`,
          targetDirty = `Synthetic ${mode} retained target`,
          legacyDirty = `Synthetic ${mode} retained legacy`;
        await seed(currentLabel, mode, "Synthetic target saved");
        const next = await seed(nextLabel, mode, "Synthetic replacement saved");
        await seed(legacyLabel, undefined, "Synthetic legacy saved");
        await refresh();
        await practice(page);
        await open(currentLabel, "Synthetic target saved");
        await failWrites();
        await dirty(targetDirty);
        await open(legacyLabel, "Synthetic legacy saved", true);
        await dirty(legacyDirty);
        assert.equal(
          dialogs.length,
          0,
          "Loading legacy retains the other mode slot",
        );
        const beforeReads = reads.length,
          beforeUrl = page.url();
        await page
          .locator(".practice-aside .saved-session")
          .filter({ hasText: nextLabel })
          .click();
        assert.equal(dialogs.length, 1);
        assert.match(
          dialogs[0].message,
          /当前要关闭或替换的练习有未保存的回答/,
        );
        assert.equal(reads.length, beforeReads);
        assert.equal(page.url(), beforeUrl);
        assert.equal(await close().count(), 1);
        assert.equal(await answer().inputValue(), legacyDirty);
        // Explicitly discard legacy only after checking the cancelled replacement;
        // the revealed target demonstrates that cancellation retained its dirty slot.
        decide(true);
        await close().click();
        assert.equal(
          dialogs.length,
          1,
          "One merged prompt covers both dirty slots",
        );
        assert.equal(await answer().inputValue(), legacyDirty);
        await dirty(legacyDirty + " genuinely edited again");
        await close().click();
        await value(targetDirty);
        assert.equal(reads.length, beforeReads);
        assert.equal(dialogs.length, 2);
        await open(legacyLabel, "Synthetic legacy saved", true);
        await dirty(legacyDirty);
        const beforeAccept = dialogs.length,
          readsBeforeAccept = reads.length;
        await page
          .locator(".practice-aside .saved-session")
          .filter({ hasText: nextLabel })
          .click();
        await value("Synthetic replacement saved");
        assert.equal(dialogs.length, beforeAccept + 1);
        assert.equal(await close().count(), 0);
        assert.deepEqual(reads.slice(readsBeforeAccept), [next.id]);
        assert.match(
          new URL(page.url()).pathname,
          new RegExp(`/practice/${mode}$`),
        );
      },
    );
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        passed: results.filter((result) => result.passed).length,
        pageErrors: errors.length,
        externalRequests: externalRequests.length,
        syntheticReadFixtures: true,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((result) => !result.passed)) process.exitCode = 1;
} finally {
  await browser.close();
  await worker.close({ failed: process.exitCode === 1 });
}
