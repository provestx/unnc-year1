// Actual React and disposable local D1. One synthetic account; AI disabled.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE } from "../fixtures/stage3-runtime-fixture.mjs";
import { COURSE } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const executablePath = process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium";
const version = "unnc-stage2-v1";
const refreshLabel = "刷新当前练习并保留作答";
const saveLabel = "保存本题作答";
let browser;
before(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const sources = [
    "lib/learning/client.ts",
    "app/learning/PrivateLearningPanel.tsx",
    "scripts/stage2-preview.mjs",
    "tests/fixtures/stage3-runtime-fixture.mjs",
    "tests/browser/stage6-private-recovery.mjs",
  ];
  console.log(
    "STAGE6_PRIVATE_RECOVERY_BROWSER_PROVENANCE " +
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
        model: "disabled; synthetic source; same account only",
        sources: Object.fromEntries(
          sources.map((file) => [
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

async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Timed out: " + label)),
          10000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function open(t) {
  const preview = await startStage2Preview({
    learning: true,
    runtime: "D1",
    mode: "disabled",
  });
  const context = await browser.newContext();
  const external = [];
  const errors = [];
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
  t.after(async () => {
    await context.close();
    await preview.close();
  });
  // Prepare verified material before mounting React. Selecting it below must
  // create only one live learning scope, including the delayed-history test.
  const fixture = preview.fixture;
  const status = await fixture.upload(ALICE);
  const input = fixture.confirmation(status);
  input.tasks[0].title = "SYNTHETIC_RECOVERY_TASK";
  const response = await fixture.call(ALICE, "/intake/confirm", {
    method: "POST",
    input,
  });
  assert.equal(response.status, 200);
  await fixture.flush();
  const initialHistory = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/learning/history",
  );
  await page.goto(preview.origin + "/demo/as?actor=alice");
  const panel = page.getByRole("region", { name: "我的私人练习", exact: true });
  await panel.waitFor();
  await panel.getByText("暂无练习记录。", { exact: true }).waitFor();
  await panel
    .getByText("AI 评分尚未启用，可以保存并恢复本人的作答。", { exact: true })
    .waitFor();
  assert.equal((await initialHistory).status(), 200);
  await page.waitForFunction(() =>
    performance
      .getEntriesByType("resource")
      .some(
        (entry) =>
          new URL(entry.name).pathname === "/api/local/v2/learning/history" &&
          entry.responseEnd > 0,
      ),
  );
  return { preview, context, page, panel, external, errors };
}
async function api(view, pathname, body) {
  return view.page.evaluate(
    async ({ pathname, body, version }) => {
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
              body: JSON.stringify({ contractVersion: version, ...body }),
            }),
      });
      return { status: response.status, value: await response.json() };
    },
    { pathname, body, version },
  );
}
async function selectMaterial(view) {
  // Upload UI has separate coverage. Choose the material seeded through the
  // real authenticated intake API, retaining normal preview/source checks.
  await view.page
    .getByRole("region", { name: "本人已上传课件", exact: true })
    .getByRole("button", { name: "synthetic.pdf", exact: true })
    .click();
  await view.panel
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .waitFor({ timeout: 40000 });
}
async function begin(view) {
  await view.panel
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .click();
  await view.panel
    .getByRole("status")
    .getByText("本人的练习记录已保存并核对。")
    .waitFor();
  const history = await api(view, "/api/local/v2/learning/history");
  assert.equal(history.status, 200);
  assert.equal(history.value.history.length, 1);
  return readSession(view, history.value.history[0].sessionId);
}
async function readSession(view, sessionId) {
  const result = await api(
    view,
    "/api/local/v2/learning/session?sessionId=" + sessionId,
  );
  assert.equal(result.status, 200);
  return result.value.session;
}
const draft = (view) => view.panel.getByLabel("我的新作答", { exact: false });
const save = (view) =>
  view.panel.getByRole("button", { name: saveLabel, exact: true });
const refresh = (view) =>
  view.panel.getByRole("button", { name: refreshLabel, exact: true });
function savedAnswer(view, answer) {
  return view.panel
    .getByRole("heading", { name: "最近保存的本人作答", exact: true })
    .locator("..")
    .getByText(answer, { exact: true });
}
async function operationCount(view, operationId) {
  const row = await view.preview.fixture.DB.prepare(
    "SELECT count(*) n FROM private_learning_operations WHERE route='save' AND operation_id=?",
  )
    .bind(operationId)
    .first();
  return row.n;
}
async function invariant(view) {
  assert.deepEqual(view.external, [], "attempted external browser request");
  assert.deepEqual(view.errors, [], "unexpected React/browser exception");
  assert.deepEqual(view.preview.failures, [], "preview/background failure");
  assert.equal(
    view.preview.fixture.sendCount,
    0,
    "learning model must remain disabled",
  );
  assert.equal(view.preview.metadata.mode, "disabled");
  const storage = await view.page.evaluate(async () => ({
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    databases: (await indexedDB.databases()).map((database) => database.name),
  }));
  assert.deepEqual(storage.session, []);
  assert.deepEqual(storage.databases, []);
  assert.deepEqual(storage.local.map(([, raw]) => JSON.parse(raw).key).sort(), [
    "courses:catalog",
    "materials:library",
  ]);
  for (const [key, raw] of storage.local) {
    const entry = JSON.parse(raw);
    assert.equal(entry.accountId, ALICE);
    assert.equal(key, `unnc:device-result:v2:${ALICE}:${entry.key}`);
    assert.equal(typeof entry.savedAt, "number");
    assert.doesNotMatch(
      raw,
      /"(?:answer|operationId|csrfToken|password|accessToken|refreshToken|authorization|cookie)"\s*:/i,
    );
    if (entry.key === "courses:catalog")
      assert.deepEqual(entry.value, [COURSE]);
    else {
      assert.equal(entry.value.length, 1);
      const item = entry.value[0];
      assert.deepEqual(Object.keys(item).sort(), [
        "committedAt",
        "courseId",
        "displayName",
        "filename",
        "materialVersionId",
        "nameRevision",
        "originalId",
        "uploadedAt",
      ]);
      assert.equal(item.filename, "synthetic.pdf");
      assert.equal(item.displayName, "synthetic.pdf");
      assert.equal(item.courseId, COURSE.courseId);
      assert.equal(item.nameRevision, null);
    }
  }
}

test(
  "D1 UI: stale answer 409 preserves draft, recovery retries GET only, and double save commits once",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    await selectMaterial(view);
    const original = await begin(view);
    const competitor = await api(view, "/api/local/v2/learning/answer", {
      sessionId: original.sessionId,
      expectedRevision: original.revision,
      questionId: original.source.questions[0].questionId,
      operationId: randomUUID(),
      answer: "SYNTHETIC_SAME_ACCOUNT_COMPETING_ANSWER",
    });
    assert.equal(competitor.status, 200);
    const posts = [];
    await view.context.route(
      "**/api/local/v2/learning/answer",
      async (route) => {
        posts.push(JSON.parse(route.request().postData()));
        await route.continue();
      },
    );
    const text = "SYNTHETIC_PRESERVED_CONFLICT_DRAFT";
    await draft(view).fill(text);
    await save(view).click();
    await refresh(view).waitFor();
    await view.panel
      .getByRole("alert")
      .getByText(/本题保存因练习状态变化被拒绝/)
      .waitFor();
    assert.equal(await draft(view).inputValue(), text);
    assert.equal(await save(view).isDisabled(), true);
    assert.equal(posts.length, 1);
    assert.equal(await operationCount(view, posts[0].operationId), 0);
    let reads = 0;
    await view.context.route(
      "**/api/local/v2/learning/session**",
      async (route) => {
        reads++;
        if (reads === 1) return route.abort("failed");
        return route.continue();
      },
    );
    await refresh(view).click();
    await view.panel
      .getByRole("alert")
      .getByText(/当前练习尚未核对，作答已保留/)
      .waitFor();
    assert.equal(await draft(view).inputValue(), text);
    assert.equal(await save(view).isDisabled(), true);
    assert.equal(reads, 1);
    assert.equal(posts.length, 1);
    await refresh(view).click();
    await view.panel
      .getByRole("status")
      .getByText(/当前本人练习已刷新/)
      .waitFor();
    await savedAnswer(
      view,
      "SYNTHETIC_SAME_ACCOUNT_COMPETING_ANSWER",
    ).waitFor();
    assert.equal(await draft(view).inputValue(), text);
    assert.equal(await save(view).isEnabled(), true);
    assert.equal(reads, 2);
    assert.equal(
      posts.length,
      1,
      "recovery must never resend the rejected POST",
    );
    await save(view).evaluate((button) => {
      button.click();
      button.click();
    });
    await savedAnswer(view, text).waitFor();
    await view.panel
      .getByRole("status")
      .getByText("本人的练习记录已保存并核对。")
      .waitFor();
    assert.equal(posts.length, 2, "two clicks must produce one fresh save");
    assert.notEqual(posts[1].operationId, posts[0].operationId);
    assert.equal(posts[1].expectedRevision, competitor.value.receipt.revision);
    assert.equal(await operationCount(view, posts[0].operationId), 0);
    assert.equal(await operationCount(view, posts[1].operationId), 1);
    const current = await readSession(view, original.sessionId);
    assert.equal(current.answers.length, 2);
    assert.equal(current.answers.at(-1).text, text);
    await invariant(view);
  },
);

test(
  "D1 UI: recovery explains archived state, retains draft through restore, and saves against latest revision",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    await selectMaterial(view);
    const original = await begin(view);
    const archived = await api(view, "/api/local/v2/learning/archive", {
      sessionId: original.sessionId,
      expectedRevision: original.revision,
      operationId: randomUUID(),
    });
    assert.equal(archived.status, 200);
    const posts = [];
    await view.context.route(
      "**/api/local/v2/learning/answer",
      async (route) => {
        posts.push(JSON.parse(route.request().postData()));
        await route.continue();
      },
    );
    const text = "SYNTHETIC_ARCHIVED_CONFLICT_DRAFT";
    await draft(view).fill(text);
    await save(view).click();
    await refresh(view).waitFor();
    await refresh(view).click();
    await view.panel
      .getByRole("status")
      .getByText(/未保存的作答已保留。此练习已归档/)
      .waitFor();
    assert.equal(await draft(view).inputValue(), text);
    assert.equal(await save(view).isDisabled(), true);
    assert.equal(await draft(view).isDisabled(), true);
    assert.equal(await operationCount(view, posts[0].operationId), 0);
    await view.panel
      .getByRole("button", { name: "恢复练习", exact: true })
      .click();
    await view.panel
      .getByText("回忆练习 · 逐题作答并保存。", { exact: true })
      .waitFor();
    await view.panel
      .getByRole("status")
      .getByText("本人的练习记录已保存并核对。")
      .waitFor();
    assert.equal(await draft(view).inputValue(), text);
    // Saved feedback precedes the history refresh that releases the busy lock.
    // Trial actionability waits for that existing lock without submitting again.
    await save(view).click({ trial: true });
    assert.equal(await save(view).isEnabled(), true);
    const restored = await readSession(view, original.sessionId);
    assert.notEqual(restored.revision, archived.value.receipt.revision);
    await save(view).click();
    await savedAnswer(view, text).waitFor();
    assert.equal(posts.length, 2);
    assert.equal(posts[1].expectedRevision, restored.revision);
    assert.equal(await operationCount(view, posts[0].operationId), 0);
    assert.equal(await operationCount(view, posts[1].operationId), 1);
    assert.equal(
      (await readSession(view, original.sessionId)).answers.length,
      1,
    );
    await invariant(view);
  },
);

test(
  "D1 UI: receipt then failed legacy readback retries only GET; failed history keeps saved result",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    await selectMaterial(view);
    const original = await begin(view);
    const bodies = [];
    const receipts = [];
    await view.context.route(
      "**/api/local/v2/learning/answer",
      async (route) => {
        bodies.push(route.request().postData());
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const payload = await response.json();
        assert.ok(
          payload.session,
          "upgraded server provides the verified snapshot",
        );
        receipts.push(payload.receipt);
        // Force the supported old-server fallback, then lose its first GET.
        delete payload.session;
        await route.fulfill({ response, json: payload });
      },
    );
    let reads = 0;
    await view.context.route(
      "**/api/local/v2/learning/session**",
      async (route) => {
        reads++;
        if (reads === 1) return route.abort("failed");
        return route.continue();
      },
    );
    let histories = 0;
    await view.context.route(
      "**/api/local/v2/learning/history",
      async (route) => {
        histories++;
        if (histories === 1) return route.abort("failed");
        return route.continue();
      },
    );
    const text = "SYNTHETIC_RECEIPT_READBACK_DRAFT";
    await draft(view).fill(text);
    await save(view).click();
    const retry = view.panel.getByRole("button", {
      name: "确认上次保存结果",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].status, "saved");
    assert.equal(await operationCount(view, receipts[0].operationId), 1);
    assert.equal(await draft(view).inputValue(), text);
    assert.equal(await draft(view).isDisabled(), true);
    assert.equal(
      await refresh(view).count(),
      0,
      "a readback failure is not a rejected mutation",
    );
    await retry.click();
    await savedAnswer(view, text).waitFor();
    await view.panel
      .getByRole("alert")
      .getByText(/作答记录已保存并核对，练习列表暂未刷新/)
      .waitFor();
    await view.panel
      .getByRole("status")
      .getByText("本人的练习记录已保存并核对。")
      .waitFor();
    assert.equal(
      bodies.length,
      1,
      "a confirmed receipt never repeats its POST",
    );
    assert.equal(receipts.length, 1);
    assert.equal(reads, 2, "only the failed readback is retried");
    assert.equal(await retry.count(), 0);
    assert.equal(await draft(view).inputValue(), "");
    assert.equal(await operationCount(view, receipts[0].operationId), 1);
    assert.equal(
      (await readSession(view, original.sessionId)).answers.length,
      1,
    );
    await invariant(view);
  },
);

test(
  "D1 UI: delayed initial history cannot overwrite the latest saved practice list",
  { timeout: 120000 },
  async (t) => {
    const view = await open(t);
    let heldRequest;
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    let captured;
    const snapshotReady = new Promise((resolve) => {
      captured = resolve;
    });
    let first = true;
    await view.context.route(
      "**/api/local/v2/learning/history",
      async (route) => {
        if (!first) return route.continue();
        first = false;
        heldRequest = route.request();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        assert.deepEqual((await response.json()).history, []);
        captured();
        await held;
        await route.fulfill({ response });
      },
    );
    t.after(() => release());
    await selectMaterial(view);
    await bounded(snapshotReady, "held initial history snapshot");
    await begin(view);
    const text = "SYNTHETIC_NEWER_HISTORY_ANSWER";
    await draft(view).fill(text);
    await save(view).click();
    await savedAnswer(view, text).waitFor();
    await view.panel
      .getByRole("status")
      .getByText("本人的练习记录已保存并核对。")
      .waitFor();
    const historyButton = view.panel.locator(
      ".learning-history-card .learning-history-open",
    );
    await historyButton.waitFor();
    // All newer component reads must settle before releasing the old snapshot.
    await view.page.waitForFunction(
      () =>
        !document.querySelector(".private-learning-panel textarea")?.disabled,
    );
    release();
    const lateResponse = await bounded(
      heldRequest.response(),
      "held history response",
    );
    assert.ok(
      lateResponse,
      "the held initial history must reach the live scope",
    );
    await view.page.waitForFunction(
      ({ url, startedAt }) =>
        performance
          .getEntriesByName(url)
          .some(
            (entry) =>
              Math.abs(performance.timeOrigin + entry.startTime - startedAt) <
                20 && entry.responseEnd > 0,
          ),
      { url: heldRequest.url(), startedAt: heldRequest.timing().startTime },
    );
    // Protocol round trips let the completed fetch/read/render tasks settle;
    // animation frames can pause indefinitely when Chromium backgrounds a page.
    await bounded(
      view.page.evaluate(() => Promise.resolve()),
      "history read task",
    );
    await bounded(
      view.page.evaluate(() => Promise.resolve()),
      "history render task",
    );
    assert.equal(
      await historyButton.count(),
      1,
      "late empty history must not replace the new list",
    );
    assert.equal(
      await view.panel.getByText("暂无练习记录。", { exact: true }).count(),
      0,
    );
    await savedAnswer(view, text).waitFor();
    await invariant(view);
  },
);
