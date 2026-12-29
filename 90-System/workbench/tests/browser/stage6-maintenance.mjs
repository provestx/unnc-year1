// One assembly seam: actual public native auth + React + local D1 maintenance.
// Material setup uses existing public-handler fixture helpers, not a UX suite.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { COURSE } from "../fixtures/stage2-dataset.mjs";
import { ALICE } from "../fixtures/stage6-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function provenance() {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "cloud",
      "lib",
      "app",
      "scripts/stage2-preview.mjs",
      "scripts/stage3-schema-plan.mjs",
      "tests/fixtures",
      "tests/browser/stage6-maintenance.mjs",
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
      files.map((file) => [
        file,
        digest(fs.readFileSync(path.join(app, file))),
      ]),
    ),
  };
}
async function browserApi(page, pathname, input) {
  return page.evaluate(
    async ({ pathname, input }) => {
      const response = await fetch(pathname, {
        credentials: "same-origin",
        cache: "no-store",
        ...(input === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": window.__csrf,
              },
              body: JSON.stringify({
                contractVersion: "unnc-stage2-v1",
                ...input,
              }),
            }),
      });
      return { status: response.status, value: await response.json() };
    },
    { pathname, input },
  );
}
function savedAnswer(panel, answer) {
  return panel
    .getByRole("heading", { name: "最近保存的本人作答", exact: true })
    .locator("..")
    .getByText(answer, { exact: true });
}

test(
  "maintenance-bound D1: public native login, closed UI save is unwritten, reopened same operation commits once and grades once",
  { timeout: 150000 },
  async (t) => {
    const before = provenance();
    assert.equal(
      before.status,
      "",
      "run only after the coordinator freezes a clean source SHA",
    );
    if (process.env.STAGE6_EXPECTED_SOURCE_SHA)
      assert.equal(before.head, process.env.STAGE6_EXPECTED_SOURCE_SHA);
    fs.writeFileSync(
      "/tmp/stage6-maintenance-browser-before.json",
      JSON.stringify(before, null, 2) + "\n",
    );
    let preview;
    let browser;
    let context;
    t.after(async () => {
      await context?.close();
      await browser?.close();
      await preview?.close();
      const after = provenance();
      fs.writeFileSync(
        "/tmp/stage6-maintenance-browser-after.json",
        JSON.stringify(after, null, 2) + "\n",
      );
      assert.equal(after.head, before.head);
      assert.equal(after.status, "");
      assert.equal(after.node, before.node);
      assert.deepEqual(after.hashes, before.hashes);
    });
    preview = await startStage2Preview({
      maintenance: true,
      runtime: "D1",
      mode: "synthetic",
      expectedSourceRevision: before.head,
    });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    assert.equal(preview.metadata.sourceRevision, before.head);
    assert.equal(preview.metadata.sourceDirty, false);
    assert.equal(preview.metadata.host, "127.0.0.1");
    assert.equal(preview.metadata.runtime, "D1");
    assert.equal(preview.metadata.mode, "synthetic");
    assert.equal(preview.metadata.maintenance, true);
    assert.equal(preview.metadata.maintenanceBoundBeforeRuntime, true);
    assert.equal(preview.fixture.maintenanceBoundBeforeRuntime, true);
    assert.equal(preview.fixture.bootstrapSnapshot.state, "open");
    assert.equal(
      preview.fixture.bootstrapSnapshot.revision,
      preview.fixture.maintenanceReceipt.newRevision,
    );
    assert.deepEqual(
      await preview.fixture.api.maintenanceSnapshot(preview.fixture.DB),
      preview.fixture.bootstrapSnapshot,
    );
    assert.equal(preview.metadata.credentialsOrPaidCalls, false);
    console.log(
      "STAGE6_MAINTENANCE_BROWSER_PROVENANCE " +
        JSON.stringify({
          ...preview.metadata,
          node: process.version,
          chromium: browser.version(),
          viewport: { width: 1280, height: 900 },
          command:
            "node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage6-maintenance.mjs",
        }),
    );

    const external = [];
    const errors = [];
    const answerRequests = [];
    const privateHeaders = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin !== preview.origin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/local/v2/learning/answer" &&
        request.method() === "POST"
      )
        answerRequests.push({ request, body: request.postData() });
    });
    page.on("response", (response) => {
      if (
        new URL(response.url()).pathname.startsWith("/api/local/v2/learning/")
      )
        privateHeaders.push(response.headers());
    });
    await page.goto(preview.origin + "/auth/login");
    await page
      .getByRole("heading", { name: "登录学习工作台", exact: true })
      .waitFor();
    await page.getByLabel("用户名", { exact: true }).fill("Provestx");
    await page
      .getByLabel("密码", { exact: true })
      .fill(preview.fixture.passwords.alice);
    const login = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/auth/login" &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    assert.equal((await login).status(), 303);
    await page
      .getByRole("heading", { name: "隔离预览 · Provestx", exact: true })
      .waitFor();
    const me = await browserApi(page, "/api/local/v2/me");
    assert.equal(me.status, 200);
    assert.equal(me.value.kind, "account");
    assert.equal(me.value.accountId, ALICE);
    assert.equal(me.value.dataOwner, ALICE);
    assert.equal(me.value.role, "user");
    assert.equal(
      me.value.capabilities.includes("platform:admins:assign"),
      false,
    );

    // Setup through the unchanged real public intake handler for this same UUID.
    const status = await preview.fixture.upload(ALICE);
    const confirmation = preview.fixture.confirmation(status);
    const confirmed = await browserApi(
      page,
      "/api/local/v2/intake/confirm",
      confirmation,
    );
    assert.equal(confirmed.status, 200);
    const materialVersionId = confirmed.value.materialVersionId;
    await page.reload();
    await page
      .getByRole("region", { name: "本人已上传课件", exact: true })
      .getByRole("button", { name: "synthetic.pdf", exact: true })
      .click();
    const panel = page.getByRole("region", {
      name: "我的私人练习",
      exact: true,
    });
    await panel
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .click();
    await panel.getByLabel("我的新作答", { exact: false }).waitFor();
    const history = await browserApi(page, "/api/local/v2/learning/history");
    assert.equal(history.status, 200);
    assert.equal(history.value.history.length, 1);
    const sessionId = history.value.history[0].sessionId;
    const previous = await preview.fixture.DB.prepare(
      "SELECT revision,payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
    )
      .bind(ALICE, sessionId)
      .first();
    assert.equal(JSON.parse(previous.payload).answers.length, 0);
    assert.equal(
      JSON.parse(previous.payload).source.selection.materialVersionId,
      materialVersionId,
    );
    const answer = "SYNTHETIC_SOURCE_ONLY MAINTENANCE_SEAM";
    await panel.getByLabel("我的新作答", { exact: false }).fill(answer);
    const closed = await preview.fixture.close();
    assert.equal(closed.state, "closed");
    const deniedSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/learning/answer" &&
        response.request().method() === "POST",
    );
    await panel
      .getByRole("button", { name: "保存本题作答", exact: true })
      .click();
    assert.equal((await deniedSave).status(), 503);
    await panel
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .waitFor();
    assert.equal(
      await panel.getByLabel("我的新作答", { exact: false }).isDisabled(),
      true,
    );
    assert.equal(
      await panel
        .getByRole("button", { name: "模拟批改已保存作答", exact: true })
        .isDisabled(),
      true,
    );
    const unchanged = await preview.fixture.DB.prepare(
      "SELECT revision,payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
    )
      .bind(ALICE, sessionId)
      .first();
    assert.deepEqual(unchanged, previous);
    assert.equal(answerRequests.length, 1);
    const operationId = JSON.parse(answerRequests[0].body).operationId;
    assert.equal(
      (
        await preview.fixture.DB.prepare(
          "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
        )
          .bind(ALICE, operationId)
          .first()
      ).n,
      0,
    );
    assert.equal(preview.fixture.sendCount, 0);

    const opened = await preview.fixture.open();
    assert.equal(opened.state, "open");
    assert.notEqual(opened.newRevision, closed.newRevision);
    const recovered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/learning/answer" &&
        response.request().method() === "POST",
    );
    await panel
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .click();
    assert.equal((await recovered).status(), 200);
    await savedAnswer(panel, answer).waitFor();
    assert.equal(answerRequests.length, 2);
    assert.notEqual(
      answerRequests[0].request,
      answerRequests[1].request,
      "recovery must issue a fresh HTTP request",
    );
    assert.equal(answerRequests[0].body, answerRequests[1].body);
    assert.equal(JSON.parse(answerRequests[1].body).operationId, operationId);
    assert.equal(
      (
        await preview.fixture.DB.prepare(
          "SELECT count(*) n FROM private_learning_operations WHERE owner_id=? AND route='save' AND operation_id=?",
        )
          .bind(ALICE, operationId)
          .first()
      ).n,
      1,
    );
    const persisted = await browserApi(
      page,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.equal(persisted.status, 200);
    assert.equal(persisted.value.session.answers.length, 1);
    assert.equal(persisted.value.session.answers[0].text, answer);
    await panel
      .getByRole("button", { name: "模拟批改已保存作答", exact: true })
      .click();
    await panel.getByText(/评分：正确/).waitFor();
    await panel
      .getByText("模拟评分：与合成标记一致。", { exact: false })
      .waitFor();
    assert.equal(await panel.getByText(/掌握情况：/).count(), 0);
    const graded = await browserApi(
      page,
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.equal(graded.status, 200);
    assert.equal(graded.value.session.answers.length, 1);
    assert.equal(
      graded.value.session.answers[0].answerId,
      persisted.value.session.answers[0].answerId,
    );
    assert.equal(
      graded.value.session.answers[0].questionId,
      persisted.value.session.answers[0].questionId,
    );
    assert.equal(graded.value.session.answers[0].text, answer);
    assert.equal(graded.value.session.answers[0].grade.verdict, "correct");
    assert.equal(
      graded.value.session.answers[0].grade.feedback,
      "模拟评分：与合成标记一致。",
    );
    assert.equal(preview.fixture.sendCount, 1);
    const calls = await preview.fixture.DB.prepare(
      "SELECT state FROM private_learning_model_calls WHERE owner_id=? AND session_id=?",
    )
      .bind(ALICE, sessionId)
      .all();
    assert.deepEqual(
      calls.results.map((row) => row.state),
      ["complete"],
    );
    const budget = await preview.fixture.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
    ).first();
    assert.ok(budget);
    const reservations = JSON.parse(budget.payload).reservations.filter(
      (reservation) =>
        reservation.resource?.kind === "learning_session" &&
        reservation.resource.id === sessionId,
    );
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].ownerId, ALICE);
    assert.equal(reservations[0].state, "consumed");
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(preview.failures, []);
    assert.ok(privateHeaders.length > 0);
    for (const headers of privateHeaders) {
      assert.match(headers["cache-control"], /private.*no-store/);
      assert.match(headers.vary, /Cookie/i);
    }
    const storage = await page.evaluate(async () => ({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      databases: (await indexedDB.databases()).map((database) => database.name),
    }));
    assert.deepEqual(storage.session, []);
    assert.deepEqual(storage.databases, []);
    assert.deepEqual(
      storage.local.map(([, raw]) => JSON.parse(raw).key).sort(),
      ["courses:catalog", "materials:library"],
    );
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
      else
        for (const item of entry.value) {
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
  },
);
