import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
import { navigateWorkbench } from "./navigation-helpers.mjs";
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-native-course-ui-"));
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
  loader: {
    ".css": "css",
    ".svg": "dataurl",
    ".woff": "dataurl",
    ".woff2": "dataurl",
  },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "pdfjs-cmaps",
      setup(build) {
        const plugin = pdfjsCmapsPlugin();
        build.onResolve({ filter: /pdfjs-cmaps$/ }, () => ({
          path: "pdfjs-cmaps",
          namespace: "cmaps",
        }));
        build.onLoad({ filter: /.*/, namespace: "cmaps" }, () => ({
          contents: plugin.load(plugin.resolveId("./pdfjs-cmaps")),
        }));
      },
    },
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
const cssDirectory = path.join(app, "dist/client/_next/static/css");
const compiledCss = fs.existsSync(cssDirectory)
  ? fs
      .readdirSync(cssDirectory)
      .filter((name) => name.endsWith(".css"))
      .map((name) => fs.readFileSync(path.join(cssDirectory, name), "utf8"))
      .join("\n")
  : "[hidden]{display:none!important}";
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
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? chromium.executablePath(),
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
    tasks = [];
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
      route.fulfill({
        json: value,
        headers: {
          ...(request.method() === "GET" &&
          request.headers()["x-workbench-read-scope"] === "1"
            ? {
                "X-Workbench-Read-Owner": principal.accountId,
                "X-Workbench-Read-Grant": encodeURIComponent(
                  principal.grantRevision,
                ),
              }
            : {}),
          ...headers,
        },
      });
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
    if (url.pathname === "/api/local/v2/model-status")
      return json(
        {
          contractVersion: version,
          accountId: account,
          grantRevision: principal.grantRevision,
        },
        { "X-Stage2-Model-Mode": "synthetic" },
      );
    if (url.pathname === "/api/local/v2/learning/tutorial-completion")
      return json({ contractVersion: version, complete: true });
    if (url.pathname === "/api/local/v2/materials/initial-questions")
      return json(null);
    if (url.pathname === "/api/local/v2/course-preferences")
      return json({
        contractVersion: version,
        preferences: [],
        courses: catalog,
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
    if (url.pathname === "/api/local/v2/materials/lifecycle") {
      const materialVersionId = url.searchParams.get("materialVersionId");
      assert.ok(
        materialVersionId === intake ||
          display.materials?.some(
            (material) => material.materialVersionId === materialVersionId,
          ),
      );
      return json({
        contractVersion: version,
        lifecycle: { ...lifecycleView(), materialVersionId },
      });
    }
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
    if (url.pathname === "/api/local/v2/learning/monitor")
      return json({
        contractVersion: version,
        monitor: {
          materials: [],
          historyLimited: false,
          materialsLimited: false,
          updatedAt: date,
        },
      });
    if (url.pathname === "/api/local/v2/learning/dashboard")
      return json({
        contractVersion: version,
        dashboard: {
          overview: {
            overdueTaskCount: 0,
            overallAccuracy: null,
            notStartedMaterialCount: 0,
            materialCount: 0,
            dueTodayCount: 0,
          },
          materials: [],
          factsLimited: false,
          materialsLimited: false,
          updatedAt: date,
          today: "2026-10-16",
        },
      });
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
    .locator("div.course-create-disclosure")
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
for (const role of ["user", "platform_owner"]) {
  test(`native ${role} top-level creation refreshes private grid/upload choices; task and practice links remain usable`, async (t) => {
    const { page, requests, setQueueState, setImpact } = await open(t, role);
    const openCreator = page.getByRole("button", {
      name: "新建课程",
      exact: true,
    });
    await openCreator.click();
    const creator = page.getByRole("region", { name: "新建课程", exact: true });
    const name = creator.getByLabel("课程名称", { exact: true });
    await name.fill("Fresh Native Course");
    // A declined close must preserve the draft and avoid creating a course.
    page.once("dialog", (dialog) => dialog.dismiss());
    await page
      .getByRole("button", { name: "关闭新建课程", exact: true })
      .click();
    assert.equal(await name.inputValue(), "Fresh Native Course");
    assert.equal(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "POST",
      ).length,
      0,
    );
    await creator
      .getByRole("button", { name: "创建课程", exact: true })
      .click();
    await page.waitForURL((url) => url.searchParams.get("course") === courseId);
    assert.ok(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "GET",
      ).length >= 1,
    );
    assert.equal(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "POST",
      ).length,
      1,
    );
    await page
      .getByRole("button", { name: "全部练习记录", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/history");
    await navigateWorkbench(page, "课程与资料");
    await page
      .locator(".course-card")
      .filter({ hasText: "Fresh Native Course" })
      .click();
    assert.equal(
      await page.getByText(/练习提交暂未开放|新增、修改与同步暂未开放/).count(),
      0,
    );
    await page
      .locator(".course-tabs")
      .getByRole("button", { name: "任务", exact: true })
      .click();
    await page.getByRole("button", { name: "新增任务", exact: true }).click();
    await page
      .getByLabel("任务名称", { exact: true })
      .fill("Native course task");
    await page.getByLabel("任务截止", { exact: true }).fill("2026-10-20");
    await page.getByRole("button", { name: "保存任务", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const write = requests.find(
      (item) => item.path === "/api/local/v2/tasks/save",
    );
    assert.equal(write.headers["x-workbench-csrf"], csrf);
    assert.deepEqual(JSON.parse(write.body).patch.courseIds, [courseId]);
    assert.equal(
      requests.some((item) => item.path === "/api/local/tasks/save"),
      false,
    );
    await page
      .locator(".course-tabs")
      .getByRole("button", { name: "资料", exact: true })
      .click();
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog", { name: "上传资料", exact: true });
    await upload.waitFor();
    await upload.locator(".intake-panel input[type=file]").setInputFiles({
      name: "synthetic.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("Synthetic source only"),
    });
    await upload.locator("input[type=file]").evaluate((element) => {
      window.__queuedFileInput = element;
      window.__queuedFile = element.files[0];
    });
    await upload
      .locator(".intake-course-current")
      .getByText("Fresh Native Course", { exact: false })
      .waitFor();
    await upload
      .getByRole("button", { name: "关闭上传卡片", exact: true })
      .click();
    await upload.waitFor({ state: "hidden" });
    await page
      .getByRole("link", { name: "回忆练习", exact: true })
      .first()
      .click();
    await page.waitForURL((url) => url.pathname.startsWith("/practice"));
    await page.locator('.workbench-page[data-page^="practice:"]').waitFor();
    assert.equal(
      await page.getByRole("button", { name: "上传资料", exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByRole("dialog", { name: "上传资料", exact: true }).count(),
      0,
    );
    await navigateWorkbench(page, "处理队列");
    await page.waitForURL((url) => url.pathname === "/processing");
    await page.getByText("队列里还没有资料", { exact: true }).waitFor();
    await navigateWorkbench(page, "课程与资料");
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .locator(".course-card")
      .filter({ hasText: "Fresh Native Course" })
      .click();
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    await upload.waitFor();
    assert.equal(
      await upload
        .locator("input[type=file]")
        .evaluate(
          (element) =>
            element === window.__queuedFileInput &&
            element.files[0] === window.__queuedFile,
        ),
      true,
    );
    const generation = upload.getByRole("checkbox", {
      name: /识别扫描页文字与整理资料/,
    });
    assert.equal(await generation.isChecked(), false);
    if (role === "platform_owner") await generation.check();
    await page
      .getByRole("button", {
        name: /^(直接保存到课程|上传并识别|上传并加入队列)$/,
        exact: true,
      })
      .click();
    await upload
      .getByText("上传已接收，可在处理队列查看当前结果。", { exact: true })
      .waitFor();
    await upload
      .getByRole("button", { name: "进入处理队列页面", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === "/processing");
    await page.getByText("排队中", { exact: true }).waitFor();
    const queuedUpload = requests.find(
      (item) => item.path === "/api/local/v2/intake/upload",
    );
    assert.match(queuedUpload.body, /name="processingMode"\r\n\r\nautomatic/);
    assert.match(
      queuedUpload.body,
      new RegExp('name="courseId"\\r\\n\\r\\n' + courseId),
    );
    assert.match(
      queuedUpload.body,
      new RegExp(
        'name="generateExercises"\\r\\n\\r\\n' +
          String(role === "platform_owner"),
      ),
    );
    for (const state of ["processing", "archived", "unknown"]) {
      setQueueState(state);
      await page.getByRole("button", { name: "刷新进度", exact: true }).click();
      await page
        .getByText(
          state === "processing"
            ? "处理中"
            : state === "archived"
              ? "AI 整理内容尚待人工核对"
              : "结果待确认",
          { exact: state !== "archived" },
        )
        .first()
        .waitFor();
      if (state === "archived") {
        setImpact(null);
        await page.getByText("归档详情与管理", { exact: true }).click();
        await page
          .getByRole("button", { name: "管理与删除资料", exact: true })
          .click();
        const manage = page.getByRole("region", {
          name: "归档资料管理",
          exact: true,
        });
        await manage
          .getByText("关联练习题数量暂时无法核对，请刷新状态后再删除。", {
            exact: true,
          })
          .waitFor();
        assert.equal(
          await manage
            .getByRole("button", { name: "删除此资料", exact: true })
            .isDisabled(),
          true,
        );
        assert.equal(
          requests.filter((item) => item.path.endsWith("/withdraw")).length,
          0,
        );
        setImpact(2);
        await manage.getByRole("button", { name: "重试", exact: true }).click();
        await manage.getByText(/此资料关联 2 道练习题/).waitFor();
        let withdrawalConfirmation = "";
        page.once("dialog", async (dialog) => {
          withdrawalConfirmation = dialog.message();
          await dialog.accept();
        });
        await manage
          .getByRole("button", { name: "删除此资料", exact: true })
          .click();
        assert.match(withdrawalConfirmation, /2 道关联练习题/);
        assert.match(
          withdrawalConfirmation,
          /已保存的作答与评分历史、本人原件仍保留/,
        );
        await page
          .locator(".processing-state")
          .filter({ hasText: /^已移入回收站$/ })
          .waitFor();
        await manage
          .getByRole("button", { name: "恢复此资料", exact: true })
          .click();
        await page
          .locator(".processing-state")
          .filter({ hasText: /^已归档$/ })
          .waitFor();
        assert.equal(
          requests.filter((item) => item.path.endsWith("/withdraw")).length,
          1,
        );
        assert.equal(
          requests.filter((item) => item.path.endsWith("/restore")).length,
          1,
        );
        const closeManage = page.getByRole("button", {
          name: "关闭管理",
          exact: true,
        });
        if (!(await closeManage.isVisible()))
          await page.getByText("归档详情与管理", { exact: true }).click();
        await closeManage.click();
      }
    }
    assert.equal(
      await page.getByRole("button", { name: "取消处理", exact: true }).count(),
      0,
      "an UNKNOWN recognition must preserve the opportunity to receive its result",
    );
    setQueueState("queued");
    await page.getByRole("button", { name: "刷新进度", exact: true }).click();
    await page.getByText("排队中", { exact: true }).waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "取消处理", exact: true }).click();
    // The queue now reconciles an uncertain response with a read-only status
    // request and does not resend the cancellation when the result is known.
    await page
      .getByText("此条待处理记录已移除，原件按原暂存期限保留。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      requests.filter((item) => item.path.endsWith("/cancel")).length,
      1,
    );
    assert.equal(
      requests.filter((item) =>
        /\/intake\/(draft|confirm|resume)$/.test(item.path),
      ).length,
      0,
    );
    assert.equal(
      requests.filter((item) => item.path === "/api/local/v2/intake/upload")
        .length,
      1,
    );
    await navigateWorkbench(page, "课程与资料");
    await page
      .locator(".course-card")
      .filter({ hasText: "Fresh Native Course" })
      .click();
    const courseReads = requests.filter(
      (item) => item.path === "/api/local/v2/courses" && item.method === "GET",
    ).length;
    const recheck = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/local/v2/me",
    );
    await page.evaluate(() => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + 60_001;
      window.dispatchEvent(new Event("focus"));
    });
    await (await recheck).finished();
    await page.waitForFunction(
      () =>
        !document.documentElement.hasAttribute("data-workbench-revalidating"),
    );
    assert.equal(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "GET",
      ).length,
      courseReads,
    );
    page.once("dialog", (dialog) => dialog.accept());
    await navigateWorkbench(page, "练习记录");
    await page
      .getByRole("region", { name: "我的私人练习", exact: true })
      .waitFor();
    assert.equal(
      await page.getByText("练习暂未开放", { exact: true }).count(),
      0,
    );
    assert.equal(
      requests.some((item) => item.path.startsWith("/api/local/history")),
      false,
    );
    await page.getByText("较早的作答记录（只读）", { exact: true }).click();
    await page.locator(".history-view").waitFor();
    assert.ok(
      requests.some((item) => item.path === "/api/local/history/capabilities"),
    );
    assert.equal(
      await page
        .getByRole("button", { name: "前往当前练习", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      requests.some((item) => item.path === "/api/local/history/recent"),
      false,
    );
  });
}

test("course materials live in the tab and moving tabs preserves the mounted workspace", async (t) => {
  const material = {
    materialVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    filename: "Synthetic lecture with a longer original filename.pdf",
    courseId,
    committedAt: date,
    uploadedAt: date,
    originalId: intake,
  };
  const f = await open(t, "user", {
    delay: 1200,
    catalog: [
      {
        courseId,
        name: "CCRT",
        code: "CCRT",
        academicYear: "2026-2027",
        term: "semester_1",
        aliases: [],
      },
    ],
    materials: [
      material,
      {
        ...material,
        materialVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        filename: "Synthetic notes.pdf",
      },
      {
        ...material,
        materialVersionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        filename: "Synthetic photo 3.png",
      },
      {
        ...material,
        materialVersionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        filename: "Synthetic-photo-with-a-longer-name-4.jpeg",
      },
    ],
  });
  const { page, requests } = f;
  await page.locator(".course-card").filter({ hasText: "CCRT" }).click();
  assert.equal(
    await page
      .locator(".course-card")
      .getByText("CCRT", { exact: true })
      .count(),
    1,
  );
  const panel = page.locator(".files-panel");
  const library = panel.getByRole("region", {
    name: "本人已上传课件",
    exact: true,
  });
  await library
    .getByRole("button", { name: material.filename, exact: true })
    .waitFor();
  assert.equal(await panel.locator(".eyebrow").count(), 0);
  assert.equal(
    await panel.getByText("前往本人资料列表 →", { exact: true }).count(),
    0,
  );
  assert.equal(await library.locator(".material-library-list > li").count(), 4);
  await library
    .getByRole("button", { name: material.filename, exact: true })
    .evaluate((element) => {
      window.__originalMaterialEntry = element;
    });
  const before = requests.filter((request) =>
    request.path.endsWith("/materials/mine"),
  ).length;
  await panel
    .locator(".course-tabs")
    .getByRole("button", { name: "任务", exact: true })
    .click();
  await panel
    .locator(".course-tabs")
    .getByRole("button", { name: "资料", exact: true })
    .click();
  assert.equal(
    await library
      .getByRole("button", { name: material.filename, exact: true })
      .evaluate((element) => element === window.__originalMaterialEntry),
    true,
  );
  assert.equal(
    requests.filter((request) => request.path.endsWith("/materials/mine"))
      .length,
    before,
  );
  const evidence =
    process.env.BROWSER_EVIDENCE_DIR ?? "/tmp/course-ui-native-layout";
  fs.mkdirSync(evidence, { recursive: true });
  for (const width of [1920, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await library
      .locator(".material-library-list")
      .evaluate((list) => {
        const bounds = list.getBoundingClientRect();
        return {
          width: bounds.width,
          columns: getComputedStyle(list).gridTemplateColumns,
          rows: [...list.children].map((item) => {
            const r = item.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, bottom: r.bottom };
          }),
        };
      });
    assert.equal(layout.rows.length, 4);
    assert.equal(
      layout.columns.split(" ").length,
      1,
      `one column at ${width}px: ${JSON.stringify(layout)}`,
    );
    for (let index = 0; index < layout.rows.length; index++) {
      const row = layout.rows[index];
      assert.ok(
        Math.abs(row.width - layout.width) < 1,
        `full-width material row at ${width}px`,
      );
      assert.ok(Math.abs(row.x - layout.rows[0].x) < 1);
      if (index)
        assert.ok(
          row.y >= layout.rows[index - 1].bottom - 0.5,
          `four separate vertical rows at ${width}px`,
        );
    }
    const pagination = library.locator('nav[aria-label="资料分页"]');
    assert.equal(await pagination.isHidden(), true);
    assert.match(await pagination.textContent(), /共 4 份.*第 1 \/ 1 页/);
    await page.screenshot({
      path: path.join(evidence, `course-materials-${width}.png`),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(
      await library
        .getByRole("button", { name: "上传资料", exact: true })
        .isVisible(),
      true,
    );
    const beforeCard = requests.length;
    await library
      .getByRole("button", { name: material.filename, exact: true })
      .click();
    const card = page.getByRole("dialog", {
      name: material.filename,
      exact: true,
    });
    await card.waitFor();
    await card
      .getByText("确认后移入回收站，30 天内可恢复", { exact: true })
      .waitFor();
    const cardReads = requests.slice(beforeCard);
    assert.ok(cardReads.every((request) => request.method === "GET"));
    assert.deepEqual(
      cardReads
        .filter(
          (request) =>
            ![
              "/auth/me",
              "/api/local/v2/me",
              "/api/public/maintenance",
            ].includes(request.path),
        )
        .map((request) => request.path),
      ["/api/local/v2/materials/lifecycle"],
      "loaded card only reads deletion safety metadata, not the list or original",
    );
    assert.deepEqual(
      await card
        .locator(".material-fixed-actions button,.material-fixed-actions a")
        .allTextContents(),
      [
        "打开资料",
        "删除资料",
        "练习本资料",
        "去精细追问",
        "查看相关练习记录",
        "帮我理解",
        "查看掌握情况",
      ],
    );
    assert.ok(
      (
        await card
          .getByRole("link", { name: "打开资料", exact: true })
          .getAttribute("href")
      ).includes("originalId=" + intake),
    );
    const bounds = await card.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 901);
    await page.keyboard.press("Tab");
    assert.ok(
      await card.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    );
    await page.screenshot({
      path: path.join(evidence, `course-material-card-${width}.png`),
      fullPage: true,
    });
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
  }
});

test("course materials numeric pagination shows search-style pages without mobile overflow", async (t) => {
  const f = await open(t, "user", {
    catalog: [
      {
        courseId,
        name: "CCRT",
        code: "CCRT",
        academicYear: "2026-2027",
        term: "semester_1",
        aliases: [],
      },
    ],
    materials: Array.from({ length: 1000 }, (_, index) => ({
      materialVersionId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, "0")}`,
      filename: `Lecture ${index + 1}.pdf`,
      courseId,
      committedAt: date,
      uploadedAt: date,
      originalId: intake,
    })),
  });
  const { page } = f;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator(".course-card").filter({ hasText: "CCRT" }).click();
  await page
    .getByRole("button", { name: "Lecture 1.pdf", exact: true })
    .waitFor();
  const nav = page.getByRole("navigation", { name: "资料分页", exact: true });
  await nav.getByRole("button", { name: "第 100 页", exact: true }).click();
  await nav.getByRole("button", { name: "第 98 页", exact: true }).click();
  const evidence =
    process.env.BROWSER_EVIDENCE_DIR ?? "/tmp/course-ui-native-layout";
  fs.mkdirSync(evidence, { recursive: true });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const numeric = nav.getByRole("button", { name: /^第 / });
    assert.equal(await numeric.count(), width === 1280 ? 6 : 3);
    assert.equal(
      await nav.locator('button[aria-current="page"]:visible').innerText(),
      "98",
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const positions = await nav
      .getByRole("button")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().top),
      );
    assert.ok(Math.max(...positions) - Math.min(...positions) < 2);
    await nav.screenshot({
      path: path.join(evidence, `numeric-pagination-workbench-${width}.png`),
    });
  }
});
