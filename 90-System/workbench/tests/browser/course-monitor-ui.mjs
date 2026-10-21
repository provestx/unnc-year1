// Actual Workbench React tree and clients, synthetic loopback HTTP responses.
// This verifies UI wiring; configured Worker/R2/model acceptance is separate.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-course-monitor-ui-"));
const version = "unnc-stage2-v1",
  date = "2026-10-16T09:00:00.000Z";
const account = "11111111-1111-4111-8111-111111111111",
  courseId = "22222222-2222-4222-8222-222222222222",
  intake = "33333333-3333-4333-8333-333333333333";
const csrf = "a".repeat(64);
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {createRoot} from "react-dom/client";import Workbench from ${JSON.stringify(path.join(app, "app/page.tsx"))};createRoot(document.getElementById("root")).render(<Workbench/>);`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: { ".css": "css" },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "synthetic-public-metadata",
      setup(api) {
        api.onResolve({ filter: /^virtual:/ }, (args) => ({
          path: args.path,
          namespace: "synthetic",
        }));
        api.onLoad({ filter: /.*/, namespace: "synthetic" }, (args) => ({
          contents: `export default ${JSON.stringify(args.path === "virtual:study-quotes" ? ["Synthetic UI check"] : "1.1.0-synthetic")};`,
          loader: "js",
        }));
      },
    },
  ],
});
const compiledCss = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;
const server = http.createServer((request, response) => {
  if (request.url === "/harness.css") {
    response.setHeader("Content-Type", "text/css");
    response.end(
      compiledCss +
        "\n" +
        fs.readFileSync(path.join(temp, "harness.css"), "utf8"),
    );
    return;
  }
  response.setHeader(
    "Content-Type",
    request.url === "/harness.js"
      ? "text/javascript"
      : request.url === "/harness.css"
        ? "text/css"
        : "text/html; charset=utf-8",
  );
  response.end(
    ["/harness.js", "/harness.css"].includes(request.url)
      ? fs.readFileSync(path.join(temp, request.url.slice(1)))
      : '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

async function open(t, role, display = {}) {
  const context = await browser.newContext(),
    page = await context.newPage();
  page.setDefaultTimeout(8000);
  const requests = [],
    errors = [],
    catalog = display.catalog ?? [],
    tasks = display.tasks ?? [];
  let queueState = "queued",
    impactCount = 2,
    withdrawn = false,
    lifecycleRevision = null;
  const lifecycleView = (count = true) => ({
    materialVersionId: intake,
    revision: lifecycleRevision,
    state: withdrawn ? "withdrawn" : "active",
    receiptIds: [intake],
    withdrawnAt: withdrawn ? date : null,
    retentionUntil: withdrawn
      ? new Date(Date.parse(date) + 30 * 86400000).toISOString()
      : null,
    canRestore: withdrawn,
    sharedMaterial: "retain",
    otherActiveReferences: 0,
    permanentCleanupRequiresConfirmation: true,
    ...(count ? { affectedQuestionCount: impactCount } : {}),
  });
  const principal = {
    contractVersion: version,
    kind: "account",
    accountId: account,
    dataOwner: account,
    username: "Synthetic",
    role,
    grantRevision: "test-1",
    capabilities: [
      "own:uploads:write",
      "own:intake:confirm",
      "own:learning:read",
      "own:learning:write",
      "own:learning:grade",
      "own:tasks:write",
    ],
  };
  const data = () => ({
    today: "2026-10-16",
    end: "2026-10-22",
    week: "未登记",
    readAt: date,
    project: "Synthetic private account",
    storageMode: "cloud",
    userRole: "user",
    account: { id: account, username: "Synthetic" },
    accountPreview: true,
    courses: [],
    tasks,
    questions: [],
    sessions: [],
    feedback: [],
    recordings: null,
    sync: {
      notionReadAt: null,
      notionComplete: true,
      notionTotal: 0,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
    taskSync: { authority: "website", schemaReady: true, readAt: date },
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/auth/me")
      return route.continue();
    requests.push({
      path: url.pathname,
      method: request.method(),
      body: request.postData(),
      headers: request.headers(),
    });
    const json = (value, headers = {}) =>
      route.fulfill({ json: value, headers });
    if (url.pathname === "/auth/me")
      return json({
        account: { id: account, username: "Synthetic", role: "user" },
        accountPreview: true,
        csrfToken: csrf,
      });
    if (url.pathname === "/api/public/maintenance")
      return json({
        enabled: false,
        message: "",
        retryAfter: 60,
        estimatedRestoreAt: "稍后",
      });
    if (["/api/local/data", "/api/local/tasks/data"].includes(url.pathname))
      return json(data());
    if (url.pathname === "/api/local/v2/me")
      return json(principal, { "X-Stage2-Model-Mode": "synthetic" });
    if (url.pathname === "/api/local/v2/learning/monitor")
      return json({
        contractVersion: version,
        monitor: display.monitor ?? {
          materials: [],
          historyLimited: false,
          materialsLimited: false,
          updatedAt: date,
        },
      });
    if (url.pathname === "/api/local/v2/courses") {
      if (request.method() === "GET")
        return json({ contractVersion: version, courses: catalog });
      const input = request.postDataJSON();
      const course = {
        courseId,
        name: input.name,
        code: input.code ?? "",
        academicYear: input.academicYear,
        term: input.term,
        aliases: [],
      };
      catalog.push(course);
      return json({ contractVersion: version, course });
    }
    if (url.pathname === "/api/local/v2/materials/mine") {
      if (display.delay)
        await new Promise((resolve) => setTimeout(resolve, display.delay));
      return json({
        contractVersion: version,
        materials: display.materials ?? [],
      });
    }
    if (url.pathname === "/api/local/v2/materials/trash")
      return json({
        contractVersion: version,
        materials: withdrawn ? [lifecycleView(false)] : [],
      });
    if (url.pathname === "/api/local/v2/materials/lifecycle")
      return json({ contractVersion: version, lifecycle: lifecycleView() });
    if (
      [
        "/api/local/v2/materials/withdraw",
        "/api/local/v2/materials/restore",
      ].includes(url.pathname)
    ) {
      const { contractVersion, ...input } = request.postDataJSON(),
        action = url.pathname.split("/").at(-1);
      assert.equal(contractVersion, version);
      assert.equal(input.materialVersionId, intake);
      assert.equal(input.expectedRevision, lifecycleRevision);
      const canonical = (value) =>
        Array.isArray(value)
          ? value.map(canonical)
          : value && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value)
                  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                  .map(([key, entry]) => [key, canonical(entry)]),
              )
            : value;
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonical({ ownerId: account, action, input })))
        .digest("hex");
      withdrawn = action === "withdraw";
      lifecycleRevision = "44444444-4444-4444-8444-444444444444";
      queueState = withdrawn ? "deleted" : "archived";
      return json({
        contractVersion: version,
        operationId: input.operationId,
        requestHash,
        action,
        material: lifecycleView(false),
      });
    }
    if (url.pathname === "/api/local/v2/learning/history")
      return json({ contractVersion: version, history: [] });
    if (
      ["/api/local/v2/intake/pending", "/api/local/v2/intake/review"].includes(
        url.pathname,
      )
    )
      return json({ contractVersion: version, items: [], nextCursor: null });
    if (url.pathname === "/api/local/v2/intake/queue")
      return json({
        contractVersion: version,
        nextCursor: null,
        items: requests.some(
          (item) => item.path === "/api/local/v2/intake/upload",
        )
          ? [
              {
                intakeId: intake,
                filename: "synthetic.docx",
                courseId,
                courseName: catalog[0].name,
                uploadedAt: date,
                updatedAt: date,
                generateExercises: role === "platform_owner",
                state: queueState,
                stage: queueState === "processing" ? "recognize" : null,
                errorCode: queueState === "unknown" ? "UNAVAILABLE" : null,
                materialVersionId: ["archived", "deleted"].includes(queueState)
                  ? intake
                  : null,
                reviewRequired: queueState === "archived",
              },
            ]
          : [],
      });
    if (url.pathname === "/api/local/v2/intake/status")
      return json({
        contractVersion: version,
        intakeId: intake,
        revision:
          queueState === "cancelled" ? "queue-cancelled-1" : "queue-read-1",
        state: queueState === "cancelled" ? "cancelled" : "staged",
        attempt: 0,
        receipt: null,
        draft: null,
        failure: null,
        retentionUntil: "2026-10-23T09:00:00.000Z",
      });
    if (url.pathname === "/api/local/v2/intake/cancel") {
      assert.equal(request.postDataJSON().expectedRevision, "queue-read-1");
      queueState = "cancelled";
      return route.fulfill({
        status: 503,
        json: {
          contractVersion: version,
          error: {
            code: "UNAVAILABLE",
            retryable: true,
            requestId: "synthetic-cancel-unknown",
          },
        },
      });
    }
    if (url.pathname === "/api/local/v2/intake/upload")
      return json({
        contractVersion: version,
        intakeId: intake,
        revision: "intake-1",
        state: "awaiting_confirmation",
        attempt: 1,
        receipt: {
          receiptId: intake,
          intakeId: intake,
          accountId: account,
          serverSha256: "b".repeat(64),
          byteLength: 32,
          originalId: intake,
          verifiedAt: date,
          materialVersionId: null,
          committedAt: null,
        },
        draft: {
          revision: "draft-1",
          value: {
            schemaVersion: version,
            classification: {
              courseId,
              academicYear: catalog[0].academicYear,
              term: catalog[0].term,
              officialWeek: 1,
              materialType: "lecture",
              title: "Synthetic uploaded notes",
              confidence: "high",
              evidence: [{ page: 1, excerpt: "Synthetic source" }],
            },
            tasks: [],
            warnings: [],
          },
        },
        failure: null,
        retentionUntil: "2026-10-23T09:00:00.000Z",
      });
    if (url.pathname === "/api/local/v2/tasks/save") {
      const input = request.postDataJSON(),
        id = "site_" + input.opId;
      const task = {
        ...input.patch,
        id,
        pageId: id,
        version: "task-1",
        savedAt: date,
        completed: false,
        course: input.patch.courseIds[0],
        courses: input.patch.courseIds,
        courseMapping: "ready",
      };
      tasks.push(task);
      return json({ saved: true, operationId: input.opId, task });
    }
    if (url.pathname === "/api/local/history/capabilities")
      return json({ version: 1, state: "ready", checkedAt: date });
    if (url.pathname === "/api/local/history/meta")
      return json({ courses: [], weeks: [], modes: [], statuses: [] });
    if (url.pathname === "/api/local/history")
      return json({ total: 0, records: [], sessions: [], questions: [] });
    throw Error("Unexpected route: " + url.pathname);
  });
  await page.goto(origin + "/courses");
  await page
    .locator("#workbench-session-validation")
    .waitFor({ state: "detached" });
  await page
    .locator("details.course-create-disclosure .course-creator")
    .waitFor({ state: "attached" });
  t.after(async () => {
    await page.unrouteAll({ behavior: "wait" });
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
    assert.deepEqual(errors, []);
  });
  return {
    page,
    requests,
    setQueueState: (value) => {
      queueState = value;
    },
    setImpact: (value) => {
      impactCount = value;
    },
  };
}

const catalog = [
  {
    courseId,
    academicYear: "2026-2027",
    term: "semester_1",
    name: "微积分",
    code: "CALC",
    aliases: [],
  },
];
for (const width of [320, 390, 1280])
  test(`homepage upload, conditional module navigation and monitoring at ${width}px`, async (t) => {
    const { page, requests } = await open(t, "user", {
      catalog: structuredClone(catalog),
    });
    await page.setViewportSize({ width, height: 900 });
    // Sidebar components use an accessible list rather than a nav element.
    async function go(label) {
      let links = page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true });
      if (!(await links.first().isVisible()))
        await page.locator('[data-slot="sidebar-trigger"]').first().click();
      links = page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true });
      await links.first().click();
    }
    await go("今天");
    await page.getByRole("heading", { name: "今天，从这里开始。" }).waitFor();
    assert.equal(await page.locator(".practice-sub-menu").count(), 0);
    const upload = page.getByRole("button", { name: "上传", exact: true });
    const box = await upload.boundingBox();
    assert.ok(box.y + box.height < 900, "upload must be in first viewport");
    await page.screenshot({
      path: `/tmp/course-home-${width}.png`,
      fullPage: true,
    });
    await upload.click();
    const chooser = page.getByRole("dialog", { name: "选择上传内容" });
    await chooser.waitFor();
    await chooser.getByRole("button", { name: /上传资料/ }).click();
    const materialDialog = page.getByRole("dialog", {
      name: "上传资料",
      exact: true,
    });
    await materialDialog.waitFor();
    const rect = await materialDialog.boundingBox();
    assert.ok(
      rect.width > 0 && rect.height > 0,
      "second dialog is actually visible",
    );
    await materialDialog.getByRole("button", { name: "关闭上传卡片" }).click();
    await upload.click();
    await page
      .getByRole("dialog", { name: "选择上传内容" })
      .getByRole("button", { name: /上传日程/ })
      .click();
    const scheduleDialog = page.getByRole("dialog", {
      name: "上传日程",
      exact: true,
    });
    await scheduleDialog.waitFor();
    assert.equal(
      await scheduleDialog.getByText("同时生成练习题", { exact: true }).count(),
      0,
    );
    await scheduleDialog.getByRole("button", { name: "关闭上传卡片" }).click();
    await go("课程与资料");
    await page
      .getByRole("heading", { name: "课程监测", exact: true })
      .waitFor();
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    const sub = page.locator('[aria-label="主要导航"] .practice-sub-menu');
    assert.deepEqual(await sub.getByRole("link").allTextContents(), [
      "课程监测",
      "课程资料",
      "处理队列",
    ]);
    assert.equal(await page.locator('[aria-current="page"]').count(), 1);
    await go("回忆练习");
    await page
      .getByRole("heading", { name: "回忆练习", exact: true })
      .waitFor();
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    assert.deepEqual(
      await page
        .locator('[aria-label="主要导航"] .practice-sub-menu')
        .getByRole("link")
        .allTextContents(),
      ["掌握检测", "精细追问"],
    );
    await go("任务中心");
    await page
      .getByRole("heading", { name: "任务中心", exact: true, level: 1 })
      .waitFor();
    assert.equal(await page.locator(".practice-sub-menu").count(), 0);
    if (width < 768)
      await page.locator('[data-slot="sidebar-trigger"]').first().click();
    await page.getByRole("button", { name: "我的状态与设置" }).waitFor();
    if (width < 768) await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.equal(
      requests.some((request) => request.method !== "GET"),
      false,
      "navigation and upload choice must not upload or dispatch AI",
    );
    if (width === 1280)
      await page.screenshot({
        path: "/tmp/course-monitor-navigation.png",
        fullPage: true,
      });
  });

test("home selected upload survives modal close and guards navigation to tasks", async (t) => {
  const { page } = await open(t, "user", { catalog: structuredClone(catalog) });
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "今天", exact: true })
    .click();
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page
    .getByRole("dialog", { name: "选择上传内容" })
    .getByRole("button", { name: /上传资料/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog.waitFor();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "private-draft.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from("PK_SYNTHETIC_DRAFT"),
  });
  await dialog.getByRole("button", { name: "关闭上传卡片" }).click();
  let prompts = 0;
  page.once("dialog", async (confirmation) => {
    prompts++;
    await confirmation.dismiss();
  });
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "任务中心", exact: true })
    .click();
  assert.equal(prompts, 1);
  assert.equal(new URL(page.url()).pathname, "/");
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page
    .getByRole("dialog", { name: "选择上传内容" })
    .getByRole("button", { name: /上传资料/ })
    .click();
  await dialog.waitFor();
  assert.equal(
    await dialog
      .locator('input[type="file"]')
      .evaluate((input) => input.files[0]?.name),
    "private-draft.docx",
  );
});

test("upload draft remains protected after moving through course monitoring", async (t) => {
  const { page } = await open(t, "user", { catalog: structuredClone(catalog) });
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  await dialog.waitFor();
  await dialog
    .locator('input[type="file"]')
    .setInputFiles({
      name: "monitor-draft.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("PK_SYNTHETIC_DRAFT"),
    });
  await dialog.getByRole("button", { name: "关闭上传卡片" }).click();
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程与资料", exact: true })
    .click();
  await page.getByRole("heading", { name: "课程监测", exact: true }).waitFor();
  let prompts = 0;
  page.once("dialog", async (confirmation) => {
    prompts++;
    await confirmation.dismiss();
  });
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "任务中心", exact: true })
    .click();
  assert.equal(prompts, 1);
  assert.equal(new URL(page.url()).pathname, "/courses/monitor");
  await page
    .locator('[aria-label="主要导航"]')
    .getByRole("link", { name: "课程资料", exact: true })
    .click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await dialog.waitFor();
  assert.equal(
    await dialog
      .locator('input[type="file"]')
      .evaluate((input) => input.files[0]?.name),
    "monitor-draft.docx",
  );
});
