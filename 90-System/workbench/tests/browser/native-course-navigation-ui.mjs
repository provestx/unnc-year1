// Actual Workbench React tree and clients, synthetic loopback HTTP responses.
// This verifies UI wiring; configured Worker/R2/model acceptance is separate.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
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
  loader: { ".css": "empty" },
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
const server = http.createServer((request, response) => {
  response.setHeader(
    "Content-Type",
    request.url === "/harness.js"
      ? "text/javascript"
      : "text/html; charset=utf-8",
  );
  response.end(
    request.url === "/harness.js"
      ? fs.readFileSync(path.join(temp, "harness.js"))
      : '<!doctype html><meta charset="utf-8"><style>[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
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

async function open(t, role) {
  const context = await browser.newContext(),
    page = await context.newPage();
  page.setDefaultTimeout(8000);
  const requests = [],
    errors = [],
    catalog = [],
    tasks = [];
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
    if (url.pathname === "/api/local/v2/materials/mine")
      return json({ contractVersion: version, materials: [] });
    if (url.pathname === "/api/local/v2/learning/history")
      return json({ contractVersion: version, history: [] });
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
  return { page, requests };
}
for (const role of ["user", "platform_owner"]) {
  test(`native ${role} top-level creation refreshes private grid/upload choices; task and practice links remain usable`, async (t) => {
    const { page, requests } = await open(t, role);
    const disclosure = page.locator("details.course-create-disclosure");
    await disclosure.waitFor({ state: "attached" });
    const summary = disclosure.locator(":scope > summary");
    if (!(await disclosure.evaluate((element) => element.open)))
      await summary.click();
    const creator = page.getByRole("region", { name: "新建课程", exact: true });
    const name = creator.getByLabel("课程名称", { exact: true });
    await name.fill("Fresh Native Course");
    await name.evaluate((element) => {
      window.__courseCreationDraft = element;
    });
    await summary.click();
    assert.equal(await disclosure.evaluate((element) => element.open), false);
    await summary.click();
    assert.equal(await name.inputValue(), "Fresh Native Course");
    assert.equal(
      await name.evaluate(
        (element) => element === window.__courseCreationDraft,
      ),
      true,
    );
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
    await page
      .locator(".course-card")
      .filter({ hasText: "Fresh Native Course" })
      .waitFor();
    assert.ok(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "GET",
      ).length >= 2,
    );
    assert.equal(
      requests.filter(
        (item) =>
          item.path === "/api/local/v2/courses" && item.method === "POST",
      ).length,
      1,
    );
    await page
      .locator(".course-card")
      .filter({ hasText: "Fresh Native Course" })
      .click();
    const practice = page
      .locator(".course-tabs")
      .getByRole("button", { name: "练习", exact: true });
    assert.equal(await practice.isEnabled(), true);
    await practice.click();
    await page
      .getByRole("button", { name: "打开本人的回忆练习 →", exact: true })
      .click();
    await page.waitForURL((url) => url.pathname.startsWith("/practice"));
    await page
      .getByRole("region", { name: "我的私人练习", exact: true })
      .waitFor();
    await page
      .getByRole("link", { name: "课程与资料", exact: true })
      .first()
      .click();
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
    await page.getByRole("button", { name: "上传资料", exact: true }).click();
    const upload = page.getByRole("dialog", { name: "上传资料", exact: true });
    await upload.waitFor();
    await upload.locator(".intake-panel input[type=file]").setInputFiles({
      name: "synthetic.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("Synthetic source only"),
    });
    await page.getByRole("button", { name: "上传并读取", exact: true }).click();
    await upload
      .getByRole("combobox", { name: "课程", exact: true })
      .getByRole("option", { name: /Fresh Native Course/ })
      .waitFor({ state: "attached" })
      .catch(async (error) => {
        throw new Error(
          error.message +
            "\nSynthetic intake UI: " +
            (await upload.innerText()) +
            "\nRequests: " +
            JSON.stringify(
              requests.map(({ path, method }) => ({ path, method })),
            ),
        );
      });
    assert.equal(
      await upload
        .getByRole("combobox", { name: "课程", exact: true })
        .inputValue(),
      courseId,
    );
    await upload
      .getByRole("button", { name: "关闭上传卡片", exact: true })
      .click();
    await upload.waitFor({ state: "hidden" });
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
    await page
      .getByRole("link", { name: "练习记录", exact: true })
      .first()
      .click();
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
    await page.getByText("旧版练习记录（只读）", { exact: true }).click();
    await page.locator(".history-view").waitFor();
    assert.ok(
      requests.some((item) => item.path === "/api/local/history/capabilities"),
    );
    assert.equal(
      await page
        .getByRole("button", { name: "去练习", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      requests.some((item) => item.path === "/api/local/history/recent"),
      false,
    );
  });
}
