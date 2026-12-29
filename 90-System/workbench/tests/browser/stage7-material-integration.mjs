// Actual Workspace/Lifecycle/Learning React + public handlers + synthetic local D1.
// The second course is disposable fixture data; no account/permission changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { ALICE } from "../fixtures/stage4-runtime-fixture.mjs";
import { COURSE, textPdf } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function snapshot() {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "app",
      "lib",
      "cloud",
      "tests/fixtures",
      "scripts/stage2-preview.mjs",
      "scripts/stage3-schema-plan.mjs",
      "tests/browser/stage7-material-integration.mjs",
      "package.json",
      "package-lock.json",
    ],
    { cwd: app, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  return {
    head: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: app,
      encoding: "utf8",
    }).trim(),
    status: execFileSync("git", ["status", "--porcelain"], {
      cwd: app,
      encoding: "utf8",
    }).trim(),
    node: process.version,
    hashes: Object.fromEntries(
      files.map((file) => [file, sha(fs.readFileSync(path.join(app, file)))]),
    ),
    dependencies: Object.fromEntries(
      [
        "playwright",
        "react",
        "react-dom",
        "zod",
        "wrangler/node_modules/esbuild",
      ].map((name) => {
        const bytes = fs.readFileSync(
          path.join(app, "node_modules", name, "package.json"),
        );
        return [
          name,
          { version: JSON.parse(bytes).version, sha256: sha(bytes) },
        ];
      }),
    ),
  };
}
function save(name, value) {
  fs.writeFileSync(
    `/tmp/stage7-material-integration-${name}.json`,
    JSON.stringify(value, null, 2) + "\n",
  );
}
const life = (page) =>
  page.getByRole("region", { name: "本人材料撤回与回收站", exact: true });
const withdraw = (page) =>
  life(page).getByRole("button", {
    name: "删除此资料",
    exact: true,
  });
const library = (page) =>
  page.getByRole("region", { name: "本人已上传课件", exact: true });
const selected = (page) =>
  page.getByRole("region", { name: "当前本人课件", exact: true });
const learning = (page) => page.locator(".private-learning-panel");
async function seed(f, courseId, filename) {
  const status = await f.upload(ALICE, textPdf(), filename);
  const input = f.confirmation(status);
  input.classification = { ...input.classification, courseId };
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input,
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
function decide(page, accept) {
  let timer;
  return new Promise((resolve, reject) => {
    const handle = async (dialog) => {
      clearTimeout(timer);
      const message = dialog.message();
      try {
        await (accept ? dialog.accept() : dialog.dismiss());
        resolve(message);
      } catch (error) {
        reject(error);
      }
    };
    page.once("dialog", handle);
    timer = setTimeout(() => {
      page.off("dialog", handle);
      reject(new Error("Expected real leave confirmation within 10000ms"));
    }, 10000);
  });
}
async function dirtyPractice(page, text) {
  await learning(page).locator('input[type="checkbox"]').first().check();
  await learning(page)
    .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
    .click();
  const answer = learning(page).locator("textarea");
  await answer.waitFor();
  await answer.fill(text);
  return answer;
}

test(
  "material scope keeps unknown operation through cancelled switch, guards dirty withdrawal and reconciles owned 409 without a false commit",
  { timeout: 150000 },
  async (t) => {
    const before = snapshot();
    assert.equal(
      before.status,
      "",
      "Coordinator must freeze a clean source before this browser acceptance",
    );
    const expected =
      process.env.STAGE7_EXPECTED_SOURCE_SHA ||
      process.env.STAGE6_EXPECTED_SOURCE_SHA;
    if (expected) assert.equal(before.head, expected);
    save("before", before);
    const errors = [],
      external = [],
      routeErrors = [],
      mutations = [],
      cancelled = [],
      pendingHandlers = new Set();
    let preview, browser, context;
    t.after(async () => {
      while (pendingHandlers.size) await Promise.all([...pendingHandlers]);
      for (const page of context?.pages() ?? [])
        await page.unrouteAll({ behavior: "wait" });
      await context?.unrouteAll({ behavior: "wait" });
      await context?.close();
      await browser?.close();
      await preview?.close();
      const after = snapshot();
      save("after", after);
      save("report", {
        errors,
        external,
        routeErrors,
        cancelled,
        mutations,
        previewFailures: preview?.failures,
      });
      assert.equal(after.head, before.head);
      assert.equal(after.status, "");
      assert.deepEqual(after.hashes, before.hashes);
      assert.deepEqual(after.dependencies, before.dependencies);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      assert.deepEqual(routeErrors, []);
      if (preview) assert.deepEqual(preview.failures, []);
    });
    preview = await startStage2Preview({
      lifecycle: true,
      runtime: "D1",
      mode: "synthetic",
      expectedSourceRevision: before.head,
    });
    const f = preview.fixture;
    const otherCourse = {
      ...COURSE,
      courseId: "77777777-7777-4777-8777-777777777777",
      code: "SYN2",
      name: "Synthetic second course",
    };
    await f.run(
      "INSERT INTO course_catalog VALUES(?,?)",
      otherCourse.courseId,
      JSON.stringify(otherCourse),
    );
    const a = await seed(f, COURSE.courseId, "SYNTHETIC_MATERIAL_A.pdf");
    const b = await seed(f, otherCourse.courseId, "SYNTHETIC_MATERIAL_B.pdf");
    assert.notEqual(a.materialVersionId, b.materialVersionId);
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    console.log(
      "STAGE7_MATERIAL_INTEGRATION_PROVENANCE " +
        JSON.stringify({
          head: before.head,
          node: process.version,
          browser: browser.version(),
          preview: preview.metadata,
          dependencyVersions: before.dependencies,
          command:
            "node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage7-material-integration.mjs",
        }),
    );
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== preview.origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const deleteConfirmations = [];
    page.on("dialog", (dialog) => {
      if (/确认移入回收站/.test(dialog.message())) {
        deleteConfirmations.push(dialog.message());
        // A scenario-specific once handler owns cancellation or explicit consent.
        if (page.listenerCount("dialog") === 1) void dialog.accept();
      }
    });
    page.on("pageerror", (error) => errors.push(error.message));
    let loseFirst = true;
    await page.route("**/api/local/v2/materials/withdraw", (route) => {
      const work = Promise.resolve()
        .then(async () => {
          const input = JSON.parse(route.request().postData());
          mutations.push(input);
          const response = await route.fetch();
          if (loseFirst) {
            assert.equal(response.status(), 200);
            loseFirst = false;
            cancelled.push({
              operationId: input.operationId,
              reason: "synthetic lost committed response",
            });
            await route.abort("failed");
          } else await route.fulfill({ response });
        })
        .catch(async (error) => {
          routeErrors.push(error.message);
          try {
            await route.abort("failed");
          } catch (abortError) {
            routeErrors.push(abortError.message);
          }
        });
      pendingHandlers.add(work);
      void work.then(() => pendingHandlers.delete(work));
      return work;
    });
    await page.goto(preview.origin + "/demo/as?actor=alice");
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
      .click();
    await withdraw(page).waitFor();
    await selected(page).locator(".material-preview").waitFor();
    const firstDraft = "SYNTHETIC_DIRTY_MATERIAL_LEAVE_ONLY";
    const answer = await dirtyPractice(page, firstDraft);
    const cancelledWithdraw = decide(page, false);
    await withdraw(page).click();
    assert.match(await cancelledWithdraw, /当前.*未保存/);
    assert.match(deleteConfirmations[0], /隐藏 1 道关联练习题/);
    assert.equal(
      deleteConfirmations.length,
      1,
      "Dirty warning and delete scope share one confirmation",
    );
    assert.equal(await answer.inputValue(), firstDraft);
    assert.equal(
      mutations.length,
      0,
      "Cancelling dirty-learning leave sends no withdrawal",
    );
    await answer.fill("");
    await withdraw(page).click();
    const retry = life(page).getByRole("button", {
      name: "继续核对原材料操作",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(mutations.length, 1);
    const originalOperation = structuredClone(mutations[0]);
    const cancelledSwitch = decide(page, false);
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_B.pdf", exact: true })
      .click();
    assert.match(await cancelledSwitch, /当前课件.*待核对操作/);
    assert.ok(
      await selected(page)
        .getByRole("heading", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
        .isVisible(),
    );
    assert.ok(await retry.isVisible());
    await retry.click();
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
      .waitFor({ state: "detached" });
    assert.equal(await page.locator(".material-preview").count(), 0);
    assert.equal(mutations.length, 2);
    assert.deepEqual(
      mutations[1],
      originalOperation,
      "Retained scope retries the exact same operation and request",
    );
    const committed = await f.DB.prepare(
      "SELECT count(*) n FROM material_lifecycle_operations WHERE owner_id=? AND operation_id=?",
    )
      .bind(ALICE, originalOperation.operationId)
      .first();
    assert.equal(committed.n, 1);

    await life(page)
      .getByRole("button", { name: "恢复到本人资料", exact: true })
      .click();
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
      .waitFor();
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
      .click();
    await withdraw(page).waitFor();
    await selected(page).locator(".material-preview").waitFor();
    const secondDraft = "SYNTHETIC_RECONCILED_WITHDRAW_KEEP_ANSWER_ONLY";
    const keptAnswer = await dirtyPractice(page, secondDraft);
    const stateResponse = await f.call(
      ALICE,
      "/materials/lifecycle?materialVersionId=" + a.materialVersionId,
    );
    assert.equal(stateResponse.status, 200);
    const state = (await stateResponse.json()).lifecycle;
    const externalWithdrawal = await f.call(ALICE, "/materials/withdraw", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: randomUUID(),
        materialVersionId: a.materialVersionId,
        expectedRevision: state.revision,
      },
    });
    assert.equal(externalWithdrawal.status, 200);
    const allowStaleAttempt = decide(page, true);
    const rejectedResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/local/v2/materials/withdraw" && response.status() === 409,
    );
    await withdraw(page).click();
    assert.match(await allowStaleAttempt, /当前.*未保存/);
    await rejectedResponse;
    assert.equal(await keptAnswer.inputValue(), secondDraft);
    const beforeReconcile = mutations.length;
    await life(page)
      .getByRole("button", { name: "核对冲突材料最新状态", exact: true })
      .click();
    await selected(page)
      .locator(".material-preview")
      .waitFor({ state: "detached" });
    await library(page)
      .getByRole("button", { name: "SYNTHETIC_MATERIAL_A.pdf", exact: true })
      .waitFor({ state: "detached" });
    assert.equal(
      await keptAnswer.inputValue(),
      secondDraft,
      "Owned withdrawn read hides stale preview while retaining the dirty practice",
    );
    assert.equal(
      mutations.length,
      beforeReconcile,
      "Reconciliation is a read, never a replacement mutation",
    );
    assert.equal(
      await page
        .getByText("撤回已确认。本人原件仍保留，其他上传者已有引用不受影响。", {
          exact: true,
        })
        .count(),
      0,
      "A rejection readback is never presented as a successful mutation receipt",
    );
    const storage = await page.evaluate(async () => ({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      databases: (await indexedDB.databases()).map((db) => db.name),
    }));
    assert.deepEqual(storage.session, []);
    assert.deepEqual(storage.databases, []);
    // Confirmed account-scoped catalog/list metadata is intentionally cached.
    // Drafts, credentials and unconfirmed operations must remain in memory.
    assert.equal(storage.local.length, 2);
    for (const [key, raw] of storage.local) {
      const entry = JSON.parse(raw);
      assert.equal(entry.accountId, ALICE);
      assert.ok(["materials:library", "courses:catalog"].includes(entry.key));
      assert.equal(key, `unnc:device-result:v2:${ALICE}:${entry.key}`);
      assert.equal(typeof entry.savedAt, "number");
      assert.doesNotMatch(
        raw,
        /"(?:answer|operationId|csrfToken|password)"\s*:/,
      );
      assert.ok(!raw.includes(firstDraft) && !raw.includes(secondDraft));
      if (entry.key === "materials:library")
        assert.deepEqual(
          entry.value.map((row) => row.materialVersionId),
          [b.materialVersionId],
        );
      else assert.deepEqual(entry.value, [COURSE, otherCourse]);
    }
    assert.equal(f.sendCount, 0);
    console.log(
      "STAGE7_MATERIAL_INTEGRATION_RESULT " +
        JSON.stringify({
          scenarios: 3,
          guardedDirtyWithdrawal: true,
          retainedUnknownOperation: originalOperation.operationId,
          sameRetry: true,
          owned409ReadHidesPreviewKeepsDraft: true,
          browserStorage: storage,
          externalRequests: external.length,
          pageErrors: errors.length,
        }),
    );
  },
);
